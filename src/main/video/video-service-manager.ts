import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type {
  VideoServicePhase,
  VideoServiceSettings,
  VideoServiceStatus
} from '@shared/contracts'
import type { HuiDatabase } from '../db/database'
import type { SecretStore } from '../security/secret-store'
import type { CutHealth } from './cut-types'

const SETTINGS_KEY = 'videoSettings'
const TOKEN_KEY = 'videoBridgeTokenEncrypted'
const PID_KEY = 'videoServicePid'
const DEFAULT_PROJECT_ROOT = 'D:\\Projects\\Autovideo'
const DEFAULT_REMOTION_PROJECT_ROOT = 'D:\\Projects\\MyAgent\\remotion-video'
const START_TIMEOUT_MS = 45_000
const IDLE_TICK_MS = 30_000

export interface VideoServiceManagerOptions {
  dataDir: string
  defaultProjectRoot?: string
  countActiveJobs?: () => number
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export class VideoServiceManager {
  private phase: VideoServicePhase = 'stopped'
  private ready = false
  private lastError: string | null = null
  private child: ChildProcess | null = null
  private persistedPid: number | null = null
  private logStream: WriteStream | null = null
  private lastActivityAt = Date.now()
  private startPromise: Promise<VideoServiceStatus> | null = null
  private refreshPromise: Promise<VideoServiceStatus> | null = null
  private stopping = false
  private idleTimer: NodeJS.Timeout | null = null
  private readonly listeners = new Set<(status: VideoServiceStatus) => void>()
  private readonly defaultProjectRoot: string
  private readonly logPath: string

  constructor(
    private readonly db: HuiDatabase,
    private readonly secrets: SecretStore,
    private readonly options: VideoServiceManagerOptions
  ) {
    this.defaultProjectRoot =
      options.defaultProjectRoot?.trim() || DEFAULT_PROJECT_ROOT
    this.logPath = join(options.dataDir, 'Logs', 'autovideo.log')
    this.idleTimer = setInterval(() => {
      void this.stopIfIdle()
    }, IDLE_TICK_MS)
    this.idleTimer.unref()
  }

  subscribe(listener: (status: VideoServiceStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSettings(): VideoServiceSettings {
    const fallback: VideoServiceSettings = {
      projectRoot: this.defaultProjectRoot,
      remotionProjectRoot: DEFAULT_REMOTION_PROJECT_ROOT,
      baseUrl: 'http://127.0.0.1:3000',
      autoStart: true,
      idleStopMinutes: 10,
      startMode: 'electron-node'
    }
    const raw = this.db.getSetting(SETTINGS_KEY)
    if (!raw) return fallback
    try {
      const parsed = JSON.parse(raw) as Partial<VideoServiceSettings>
      return this.normalizeSettings({ ...fallback, ...parsed })
    } catch {
      return fallback
    }
  }

  async saveSettings(input: VideoServiceSettings): Promise<VideoServiceSettings> {
    const settings = this.normalizeSettings(input)
    await this.validateProject(settings.projectRoot)
    if (this.hasActiveJobs()) {
      throw new Error('仍有视频任务在运行，请等待任务结束或取消后再修改视频服务设置')
    }
    if (this.phase === 'running' || this.phase === 'starting') {
      await this.stop()
    }
    this.db.setSetting(SETTINGS_KEY, JSON.stringify(settings))
    this.lastError = null
    this.emitStatus()
    return settings
  }

  get bridgeBaseUrl(): string {
    return this.getSettings().baseUrl.replace(/\/+$/, '')
  }

  get projectRoot(): string {
    return this.getSettings().projectRoot
  }

  get logFilePath(): string {
    return this.logPath
  }

  getBridgeToken(): string {
    const encrypted = this.db.getSetting(TOKEN_KEY)
    if (encrypted) return this.secrets.decrypt(encrypted)
    const token = randomBytes(32).toString('hex')
    this.db.setSetting(TOKEN_KEY, this.secrets.encrypt(token))
    return token
  }

  status(): VideoServiceStatus {
    return {
      phase: this.phase,
      managed: this.child !== null || this.persistedPid !== null,
      running: this.phase === 'running',
      ready: this.ready,
      baseUrl: this.bridgeBaseUrl,
      projectRoot: this.projectRoot,
      pid: this.child?.pid ?? this.persistedPid,
      activeJobs: this.options.countActiveJobs?.() ?? 0,
      lastError: this.lastError,
      logPath: this.logPath
    }
  }

  /**
   * Re-probe a running service so long-lived sessions do not keep reporting
   * the readiness snapshot taken at process startup.
   */
  async refreshStatus(): Promise<VideoServiceStatus> {
    if (this.phase !== 'running') return this.status()
    if (this.refreshPromise) return this.refreshPromise
    this.refreshPromise = (async () => {
      try {
        await this.probeCutHealth()
        const ready = await this.probeReady()
        const nextError = ready
          ? null
          : 'Autovideo 已启动，但 /ready 未通过。请检查 Redis、ComfyUI 或媒体依赖。'
        if (this.ready !== ready || this.lastError !== nextError) {
          this.ready = ready
          this.lastError = nextError
          this.emitStatus()
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error)
        if (this.ready || this.lastError !== message) {
          this.ready = false
          this.lastError = message
          this.emitStatus()
        }
      }
      return this.status()
    })().finally(() => {
      this.refreshPromise = null
    })
    return this.refreshPromise
  }

  hasActiveJobs(): boolean {
    return (this.options.countActiveJobs?.() ?? 0) > 0
  }

  touch(): void {
    this.lastActivityAt = Date.now()
  }

  async ensureStarted(): Promise<VideoServiceStatus> {
    if (this.phase === 'running' && this.child !== null) return this.status()
    const settings = this.getSettings()
    const existing = await this.tryAdoptExisting().catch(() => false)
    if (existing) return this.status()
    if (!settings.autoStart) {
      throw new Error('视频服务未运行，且已关闭自动启动。请在设置中启动视频服务。')
    }
    return this.start()
  }

  async adoptExisting(): Promise<boolean> {
    if (this.phase === 'running' || this.startPromise) return this.phase === 'running'
    return this.tryAdoptExisting().catch(() => false)
  }

  async start(): Promise<VideoServiceStatus> {
    if (this.startPromise) return this.startPromise
    this.startPromise = this.doStart().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  async stop(force = false): Promise<VideoServiceStatus> {
    if (this.hasActiveJobs() && !force) {
      throw new Error(
        `仍有 ${this.options.countActiveJobs?.() ?? 1} 个视频任务在运行，暂时不能停止视频服务`
      )
    }
    if (!this.child && this.persistedPid === null) {
      if (this.phase === 'running') {
        throw new Error('当前 Autovideo 由外部进程启动，HuiAgent 无法停止该实例')
      }
      return this.status()
    }
    this.stopping = true
    this.phase = 'stopping'
    this.ready = false
    this.emitStatus()
    await this.killProcessTree()
    this.child = null
    this.persistedPid = null
    this.db.setSetting(PID_KEY, '')
    this.closeLogStream()
    this.phase = 'stopped'
    this.lastError = null
    this.emitStatus()
    this.stopping = false
    return this.status()
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      await this.start()
      const health = await this.probeCutHealth()
      const ready = await this.probeReady()
      return {
        ok: true,
        message: ready
          ? `视频服务已就绪（Autovideo Cut API v${health.cutApiVersion}，${health.queueDriver} 队列）`
          : `视频服务已启动，但 /ready 未通过。请检查 Redis、ComfyUI 或媒体依赖。日志：${this.logPath}`
      }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async prepareQuit(): Promise<'kept-running' | 'stopped'> {
    if (this.hasActiveJobs()) {
      this.closeLogStream()
      return 'kept-running'
    }
    await this.stop(true).catch(() => undefined)
    return 'stopped'
  }

  dispose(): void {
    if (this.idleTimer) clearInterval(this.idleTimer)
    this.idleTimer = null
    this.closeLogStream()
  }

  private async doStart(): Promise<VideoServiceStatus> {
    const settings = this.getSettings()
    await this.validateProject(settings.projectRoot)
    await mkdir(join(settings.projectRoot, 'data'), { recursive: true }).catch(() => undefined)
    await mkdir(join(this.options.dataDir, 'Logs'), { recursive: true })
    const token = this.getBridgeToken()
    this.lastError = null
    if (await this.tryAdoptExisting(token)) return this.status()

    const occupied = await this.probeAutovideoInfo()
    if (occupied) {
      throw new Error(
        `端口 ${this.port().toString()} 已有 Autovideo 运行，但 Cut Bridge Token 不匹配或桥接未启用。` +
          '请停止现有实例后重试。'
      )
    }

    this.phase = 'starting'
    this.ready = false
    this.emitStatus()
    const modes: Array<'electron-node' | 'system-node'> =
      settings.startMode === 'electron-node'
        ? ['electron-node', 'system-node']
        : ['system-node']
    const failures: string[] = []
    for (const mode of modes) {
      try {
        const child = this.launch(mode, settings, token)
        await this.waitForHealth(child)
        return this.status()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        failures.push(`${mode}: ${message}`)
        await this.killProcessTree()
        this.closeLogStream()
        this.child = null
        this.persistedPid = null
      }
    }
    this.phase = 'error'
    this.lastError = `视频服务启动失败。\n${failures.join('\n')}`
    this.emitStatus()
    throw new Error(this.lastError)
  }

  private launch(
    mode: 'electron-node' | 'system-node',
    settings: VideoServiceSettings,
    token: string
  ): ChildProcess {
    const mainPath = join(settings.projectRoot, 'dist', 'main.js')
    if (!existsSync(mainPath)) {
      throw new Error(`找不到 ${mainPath}，请先在 Autovideo 中运行 npm run build`)
    }
    const command = mode === 'electron-node' ? process.execPath : 'node'
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(this.port(settings.baseUrl)),
      CUT_BRIDGE_ENABLED: 'true',
      CUT_BRIDGE_TOKEN: token
    }
    if (mode === 'electron-node') {
      env.ELECTRON_RUN_AS_NODE = '1'
    } else {
      delete env.ELECTRON_RUN_AS_NODE
    }
    const child = spawn(command, [mainPath], {
      cwd: settings.projectRoot,
      env,
      windowsHide: true,
      detached: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    this.child = child
    this.persistedPid = child.pid ?? null
    if (child.pid) this.db.setSetting(PID_KEY, String(child.pid))
    this.logStream = createWriteStream(this.logPath, { flags: 'a' })
    this.logStream.write(
      `\n[${new Date().toISOString()}] starting ${mode}: ${command} ${mainPath}\n`
    )
    child.stdout?.pipe(this.logStream, { end: false })
    child.stderr?.pipe(this.logStream, { end: false })
    child.on('error', (error) => {
      this.lastError = `无法启动 Autovideo：${error.message}`
    })
    child.on('exit', (code, signal) => {
      if (this.stopping) return
      if (this.child === child) this.child = null
      this.persistedPid = null
      this.db.setSetting(PID_KEY, '')
      this.ready = false
      this.phase = 'error'
      this.lastError = `Autovideo 进程已退出（code=${code ?? 'null'}, signal=${signal ?? 'none'}）。日志：${this.logPath}`
      this.emitStatus()
    })
    return child
  }

  private async waitForHealth(child: ChildProcess): Promise<void> {
    const deadline = Date.now() + START_TIMEOUT_MS
    let lastFailure = ''
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `Autovideo 启动后立即退出（code=${child.exitCode}）。${await this.logTail()}`
        )
      }
      try {
        const health = await this.probeCutHealth()
        await this.markRunning(health)
        return
      } catch (error) {
        lastFailure = error instanceof Error ? error.message : String(error)
      }
      await delay(600)
    }
    throw new Error(`等待 Autovideo 就绪超时。${lastFailure}\n${await this.logTail()}`)
  }

  private async tryAdoptExisting(token?: string): Promise<boolean> {
    try {
      const health = await this.probeCutHealth(token)
      await this.markRunning(health, false)
      return true
    } catch {
      return false
    }
  }

  private async markRunning(health: CutHealth, managed = this.child !== null): Promise<void> {
    if (health.cutApiVersion !== 1) {
      throw new Error(
        `Autovideo Cut Bridge 版本 ${health.cutApiVersion} 与 HuiAgent 所需的 v1 不兼容，请升级 Autovideo`
      )
    }
    if (!health.enabled) throw new Error('Autovideo Cut Bridge 未启用')
    if (!health.configured) throw new Error('Autovideo 未配置 CUT_BRIDGE_TOKEN')
    this.phase = 'running'
    this.ready = await this.probeReady()
    this.lastError = this.ready
      ? null
      : 'Autovideo 已启动，但 /ready 未通过。请检查 Redis、ComfyUI 或媒体依赖。'
    this.lastActivityAt = Date.now()
    if (health.pid) {
      this.persistedPid = health.pid
      this.db.setSetting(PID_KEY, String(health.pid))
    } else if (!managed && !this.child) {
      const raw = this.db.getSetting(PID_KEY)
      const parsed = raw ? Number(raw) : NaN
      this.persistedPid =
        Number.isInteger(parsed) && parsed > 0 && isProcessAlive(parsed)
          ? parsed
          : null
      if (this.persistedPid === null) this.db.setSetting(PID_KEY, '')
    }
    this.emitStatus()
  }

  private async stopIfIdle(): Promise<void> {
    if (this.phase !== 'running' || this.startPromise || this.hasActiveJobs()) return
    const settings = this.getSettings()
    if (settings.idleStopMinutes <= 0) return
    if (Date.now() - this.lastActivityAt < settings.idleStopMinutes * 60_000) return
    await this.stop(true).catch(() => undefined)
  }

  private async killProcessTree(): Promise<void> {
    const pid = this.child?.pid ?? this.persistedPid
    if (!pid) return
    if (process.platform === 'win32') {
      await new Promise<void>((resolveKill) => {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        })
        const timer = setTimeout(() => {
          killer.kill()
          resolveKill()
        }, 5_000)
        killer.once('exit', () => {
          clearTimeout(timer)
          resolveKill()
        })
        killer.once('error', () => {
          clearTimeout(timer)
          resolveKill()
        })
      })
    } else {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        // Process already exited.
      }
    }
  }

  private async probeCutHealth(token = this.getBridgeToken()): Promise<CutHealth> {
    const response = await fetch(`${this.bridgeBaseUrl}/api/v1/cut/health`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3_000)
    })
    const body = (await response.json().catch(() => ({}))) as
      | CutHealth
      | { error?: { message?: string } }
    if (!response.ok) {
      const message =
        'error' in body && body.error?.message
          ? body.error.message
          : `Cut Bridge 健康检查失败（HTTP ${response.status}）`
      throw new Error(message)
    }
    return body as CutHealth
  }

  private async probeReady(): Promise<boolean> {
    try {
      const response = await fetch(`${this.bridgeBaseUrl}/ready`, {
        signal: AbortSignal.timeout(5_000)
      })
      return response.ok
    } catch {
      return false
    }
  }

  private async probeAutovideoInfo(): Promise<boolean> {
    try {
      const response = await fetch(`${this.bridgeBaseUrl}/api/v1/system/info`, {
        signal: AbortSignal.timeout(2_000)
      })
      if (!response.ok) return false
      const body = (await response.json()) as { service?: string }
      return body.service === 'autovideo'
    } catch {
      return false
    }
  }

  private async validateProject(projectRoot: string): Promise<void> {
    const root = resolve(projectRoot)
    const info = await stat(root).catch(() => null)
    if (!info?.isDirectory()) throw new Error(`Autovideo 项目目录不存在：${root}`)
    const packagePath = join(root, 'package.json')
    if (!existsSync(packagePath)) throw new Error(`不是有效的 Autovideo 项目：缺少 ${packagePath}`)
    try {
      const pkg = JSON.parse(await readFile(packagePath, 'utf8')) as { name?: string }
      if (pkg.name !== 'autovideo') {
        throw new Error('package.json 的 name 不是 autovideo，可能选错了目录')
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('不是 autovideo')) throw error
      throw new Error('Autovideo package.json 无法解析', { cause: error })
    }
    if (!existsSync(join(root, 'dist', 'main.js'))) {
      throw new Error('Autovideo 尚未构建，请先运行 npm run build 生成 dist/main.js')
    }
  }

  private normalizeSettings(input: VideoServiceSettings): VideoServiceSettings {
    const projectRoot = input.projectRoot?.trim() || this.defaultProjectRoot
    const baseUrl = input.baseUrl?.trim() || 'http://127.0.0.1:3000'
    if (!isHttpUrl(baseUrl)) throw new Error('视频服务地址必须是 http(s) URL')
    const url = new URL(baseUrl)
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      throw new Error('出于安全考虑，视频服务只允许连接 127.0.0.1 或 localhost')
    }
    const idleStopMinutes = Number(input.idleStopMinutes)
    return {
      projectRoot: resolve(projectRoot),
      remotionProjectRoot: resolve(input.remotionProjectRoot?.trim() || DEFAULT_REMOTION_PROJECT_ROOT),
      baseUrl: baseUrl.replace(/\/+$/, ''),
      autoStart: input.autoStart !== false,
      idleStopMinutes:
        Number.isFinite(idleStopMinutes) && idleStopMinutes >= 1
          ? Math.min(240, Math.round(idleStopMinutes))
          : 10,
      startMode: input.startMode === 'system-node' ? 'system-node' : 'electron-node'
    }
  }

  private port(baseUrl = this.bridgeBaseUrl): number {
    const url = new URL(baseUrl)
    if (url.port) return Number(url.port)
    return url.protocol === 'https:' ? 443 : 80
  }

  private async logTail(): Promise<string> {
    try {
      const text = await readFile(this.logPath, 'utf8')
      return `日志末尾：\n${text.slice(-4_000)}`
    } catch {
      return '（暂无日志）'
    }
  }

  private closeLogStream(): void {
    this.logStream?.end()
    this.logStream = null
  }

  private emitStatus(): void {
    const status = this.status()
    for (const listener of this.listeners) {
      try {
        listener(status)
      } catch {
        // A renderer listener must not break service state changes.
      }
    }
  }
}
