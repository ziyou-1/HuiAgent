import { spawn, type ChildProcess } from 'node:child_process'
import {
  createWriteStream,
  existsSync,
  type WriteStream
} from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { TrendlumeSettings } from '@shared/contracts'

const BACKEND_READY_TIMEOUT_MS = 60_000
const FRONTEND_READY_TIMEOUT_MS = 90_000
const PROBE_TIMEOUT_MS = 2_500
const POLL_INTERVAL_MS = 750

export type TrendlumeServicePhase = 'stopped' | 'starting' | 'running' | 'error'

export interface TrendlumeManagedServiceStatus {
  phase: TrendlumeServicePhase
  managed: boolean
  pid: number | null
  error: string | null
  logPath: string
}

export interface TrendlumeServiceStatus {
  backend: TrendlumeManagedServiceStatus
  frontend: TrendlumeManagedServiceStatus
}

class FrontendCacheError extends Error {}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function servicePort(url: string, fallback: string): string {
  try {
    return new URL(url).port || fallback
  } catch {
    return fallback
  }
}

function serviceHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return '127.0.0.1'
  }
}

/**
 * Keeps the local Trendlume backend and frontend alive. Services started here
 * are intentionally left running when HuiAgent quits so long-running video
 * jobs are not interrupted and the next launch can adopt the same instance.
 */
export class TrendlumeServiceManager {
  private backendChild: ChildProcess | null = null
  private frontendChild: ChildProcess | null = null
  private backendPhase: TrendlumeServicePhase = 'stopped'
  private frontendPhase: TrendlumeServicePhase = 'stopped'
  private backendError: string | null = null
  private frontendError: string | null = null
  private backendStart: Promise<void> | null = null
  private frontendStart: Promise<void> | null = null
  private backendLog: WriteStream | null = null
  private frontendLog: WriteStream | null = null
  private readonly logDir: string

  constructor(
    private readonly getSettings: () => TrendlumeSettings,
    dataDir: string
  ) {
    this.logDir = join(dataDir, 'Logs')
  }

  status(): TrendlumeServiceStatus {
    return {
      backend: {
        phase: this.backendPhase,
        managed: this.backendChild !== null,
        pid: this.backendChild?.pid ?? null,
        error: this.backendError,
        logPath: join(this.logDir, 'trendlume-backend.log')
      },
      frontend: {
        phase: this.frontendPhase,
        managed: this.frontendChild !== null,
        pid: this.frontendChild?.pid ?? null,
        error: this.frontendError,
        logPath: join(this.logDir, 'trendlume-frontend.log')
      }
    }
  }

  async ensureAll(options: { waitForFrontend?: boolean } = {}): Promise<TrendlumeServiceStatus> {
    const backend = this.ensureBackend()
    const frontend = options.waitForFrontend
      ? this.ensureFrontend()
      : this.ensureFrontend().catch(() => undefined)
    const backendError = await backend.then(
      () => null,
      (error: unknown) => error
    )
    const frontendError = await frontend.then(
      () => null,
      (error: unknown) => error
    )
    if (backendError) throw backendError
    if (frontendError) throw frontendError
    return this.status()
  }

  async ensureBackend(): Promise<void> {
    if (this.backendPhase === 'running') {
      if (await this.probeBackend()) return
      this.backendPhase = 'stopped'
    }
    if (await this.probeBackend()) {
      this.backendPhase = 'running'
      this.backendError = null
      return
    }
    if (!this.backendStart) {
      this.backendStart = this.startBackend().finally(() => {
        this.backendStart = null
      })
    }
    return this.backendStart
  }

  async ensureFrontend(): Promise<void> {
    if (this.frontendPhase === 'running') return
    if (await this.probeFrontend()) {
      this.frontendPhase = 'running'
      this.frontendError = null
      return
    }
    if (!this.frontendStart) {
      this.frontendStart = this.startFrontend().finally(() => {
        this.frontendStart = null
      })
    }
    return this.frontendStart
  }

  get logDirectory(): string {
    return this.logDir
  }

  dispose(): void {
    this.backendLog?.end()
    this.frontendLog?.end()
    this.backendLog = null
    this.frontendLog = null
  }

  private async startBackend(): Promise<void> {
    const settings = this.getSettings()
    const projectRoot = settings.projectRoot.trim()
    if (!projectRoot) {
      throw new Error(
        'Trendlume 项目目录未配置，无法自动启动后端。请在 HuiAgent 设置中填写 Trendlume 项目目录。'
      )
    }
    const backendDir = join(resolve(projectRoot), 'backend')
    if (!existsSync(backendDir)) {
      throw new Error(`找不到 Trendlume 后端目录：${backendDir}`)
    }
    const python = resolvePython(backendDir)
    if (!python) {
      throw new Error(
        `找不到 Trendlume 后端虚拟环境：${join(backendDir, '.venv')}`
      )
    }
    await mkdir(this.logDir, { recursive: true })
    const logPath = join(this.logDir, 'trendlume-backend.log')
    this.backendPhase = 'starting'
    this.backendError = null
    this.backendLog = createWriteStream(logPath, { flags: 'a' })
    this.backendLog.write(
      `\n[${new Date().toISOString()}] starting Trendlume backend: ${python}\n`
    )
    const child = spawn(
      python,
      [
        '-m',
        'uvicorn',
        'src.api.app:create_app',
        '--factory',
        '--host',
        serviceHost(settings.baseUrl),
        '--port',
        servicePort(settings.baseUrl, '8000')
      ],
      {
        cwd: backendDir,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8'
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    this.backendChild = child
    child.stdout?.pipe(this.backendLog, { end: false })
    child.stderr?.pipe(this.backendLog, { end: false })
    child.on('error', (error) => {
      if (this.backendChild !== child) return
      this.backendPhase = 'error'
      this.backendError = `无法启动 Trendlume 后端：${error.message}`
    })
    child.on('exit', (code, signal) => {
      if (this.backendChild !== child) return
      this.backendChild = null
      this.backendPhase = 'error'
      this.backendError =
        `Trendlume 后端进程已退出（code=${code ?? 'null'}, ` +
        `signal=${signal ?? 'none'}）。日志：${logPath}`
    })
    try {
      await this.waitForBackend(child, logPath)
      this.backendPhase = 'running'
      this.backendError = null
    } catch (error) {
      this.backendPhase = 'error'
      this.backendError = errorText(error)
      if (await this.probeBackend()) {
        this.backendPhase = 'running'
        this.backendError = null
        return
      }
      throw error
    }
  }

  private async startFrontend(): Promise<void> {
    try {
      await this.launchFrontend()
    } catch (error) {
      if (!(error instanceof FrontendCacheError)) throw error
      await this.stopFrontendChild()
      const projectRoot = this.getSettings().projectRoot.trim()
      if (projectRoot) {
        await rm(join(resolve(projectRoot), 'frontend', '.next'), {
          recursive: true,
          force: true
        }).catch(() => undefined)
      }
      this.frontendError = '检测到 Next.js 缓存损坏，已清理缓存并重新启动'
      await this.launchFrontend()
    }
  }

  private async launchFrontend(): Promise<void> {
    this.frontendLog?.end()
    this.frontendLog = null
    const settings = this.getSettings()
    const projectRoot = settings.projectRoot.trim()
    if (!projectRoot) {
      throw new Error(
        'Trendlume 项目目录未配置，无法自动启动前端。请在 HuiAgent 设置中填写 Trendlume 项目目录。'
      )
    }
    const frontendDir = join(resolve(projectRoot), 'frontend')
    const nextBin = join(frontendDir, 'node_modules', 'next', 'dist', 'bin', 'next')
    if (!existsSync(nextBin)) {
      throw new Error(
        `找不到 Trendlume 前端依赖：${nextBin}。请先在 Trendlume/frontend 执行 npm install。`
      )
    }
    await mkdir(this.logDir, { recursive: true })
    const logPath = join(this.logDir, 'trendlume-frontend.log')
    this.frontendPhase = 'starting'
    this.frontendError = null
    this.frontendLog = createWriteStream(logPath, { flags: 'a' })
    this.frontendLog.write(
      `\n[${new Date().toISOString()}] starting Trendlume frontend\n`
    )
    const child = spawn(
      process.execPath,
      [
        nextBin,
        'dev',
        '-p',
        servicePort(settings.uiUrl, '3001')
      ],
      {
        cwd: frontendDir,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          NEXT_TELEMETRY_DISABLED: '1',
          BACKEND_URL: settings.baseUrl
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    this.frontendChild = child
    child.stdout?.pipe(this.frontendLog, { end: false })
    child.stderr?.pipe(this.frontendLog, { end: false })
    child.on('error', (error) => {
      if (this.frontendChild !== child) return
      this.frontendPhase = 'error'
      this.frontendError = `无法启动 Trendlume 前端：${error.message}`
    })
    child.on('exit', (code, signal) => {
      if (this.frontendChild !== child) return
      this.frontendChild = null
      this.frontendPhase = 'error'
      this.frontendError =
        `Trendlume 前端进程已退出（code=${code ?? 'null'}, ` +
        `signal=${signal ?? 'none'}）。日志：${logPath}`
    })
    try {
      await this.waitForFrontend(child, logPath)
      this.frontendPhase = 'running'
      this.frontendError = null
    } catch (error) {
      this.frontendPhase = 'error'
      this.frontendError = errorText(error)
      if (await this.probeFrontend()) {
        this.frontendPhase = 'running'
        this.frontendError = null
        return
      }
      throw error
    }
  }

  private async waitForBackend(
    child: ChildProcess,
    logPath: string
  ): Promise<void> {
    const deadline = Date.now() + BACKEND_READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `Trendlume 后端启动后立即退出（code=${child.exitCode}）。` +
            `日志末段：\n${await this.logTail(logPath)}`
        )
      }
      if (await this.probeBackend()) return
      await delay(POLL_INTERVAL_MS)
    }
    throw new Error(
      `等待 Trendlume 后端就绪超时。日志末段：\n${await this.logTail(logPath)}`
    )
  }

  private async waitForFrontend(
    child: ChildProcess,
    logPath: string
  ): Promise<void> {
    const deadline = Date.now() + FRONTEND_READY_TIMEOUT_MS
    let brokenResponses = 0
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        const tail = await this.logTail(logPath)
        const message =
          `Trendlume 前端启动后立即退出（code=${child.exitCode}）。` +
          `日志末段：\n${tail}`
        if (/MODULE_NOT_FOUND|Cannot find module|ENOENT/i.test(tail)) {
          throw new FrontendCacheError(message)
        }
        throw new Error(message)
      }
      const probe = await this.probeFrontendState()
      if (probe === 'ready') return
      brokenResponses = probe === 'broken' ? brokenResponses + 1 : 0
      if (brokenResponses >= 3) {
        throw new FrontendCacheError(
          `Trendlume 前端持续返回 5xx，可能是 Next.js 缓存损坏。` +
            `日志末段：\n${await this.logTail(logPath)}`
        )
      }
      await delay(POLL_INTERVAL_MS)
    }
    throw new Error(
      `等待 Trendlume 前端就绪超时。日志末段：\n${await this.logTail(logPath)}`
    )
  }

  private async stopFrontendChild(): Promise<void> {
    const child = this.frontendChild
    this.frontendChild = null
    this.frontendPhase = 'stopped'
    if (!child?.pid) return
    if (process.platform === 'win32') {
      await new Promise<void>((resolveKill) => {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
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
        process.kill(child.pid, 'SIGTERM')
      } catch {
        // The process already exited.
      }
    }
  }

  private async probeBackend(): Promise<boolean> {
    const settings = this.getSettings()
    try {
      const response = await fetch(
        `${settings.baseUrl.replace(/\/+$/, '')}/api/v1/health`,
        { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }
      )
      if (!response.ok) return false
      const body = (await response.json().catch(() => null)) as
        | { status?: unknown; app_name?: unknown }
        | null
      if (!body || typeof body !== 'object') return false
      const appName = String(body.app_name ?? '').toLowerCase()
      return body.status === 'healthy' || appName.includes('trendlume')
    } catch {
      return false
    }
  }

  private async probeFrontend(): Promise<boolean> {
    return (await this.probeFrontendState()) === 'ready'
  }

  private async probeFrontendState(): Promise<'ready' | 'broken' | 'down'> {
    const settings = this.getSettings()
    try {
      const response = await fetch(settings.uiUrl.replace(/\/+$/, ''), {
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
      })
      if (response.ok) return 'ready'
      return response.status >= 500 ? 'broken' : 'down'
    } catch {
      return 'down'
    }
  }

  private async logTail(logPath: string): Promise<string> {
    try {
      const text = await readFile(logPath, 'utf8')
      return text.slice(-4_000)
    } catch {
      return '（暂无日志）'
    }
  }
}

function resolvePython(backendDir: string): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          join(backendDir, '.venv', 'Scripts', 'python.exe'),
          join(backendDir, '.venv', 'Scripts', 'python')
        ]
      : [
          join(backendDir, '.venv', 'bin', 'python'),
          join(backendDir, '.venv', 'bin', 'python3')
        ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}
