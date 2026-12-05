import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access,
  appendFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ComputerActInput,
  ComputerAction,
  ComputerFrame,
  ComputerObservation,
  ComputerObserveInput,
  ComputerRegion,
  ComputerRisk,
  ComputerStatus,
  ComputerTarget,
  ComputerWindow,
  ComputerZoom,
  Session
} from '@shared/contracts'
import type { HuiDatabase } from '../db/database'
import type { SecretStore } from '../security/secret-store'
import type { HuiAgentPaths } from '../app-paths'
import { assertVmDiskSpace, freeDiskGb } from '../app-paths'
import {
  MAX_COMPUTER_ACTIONS,
  MAX_COMPUTER_NOTE_CHARS,
  classifyComputerRisk,
  parseComputerActInput,
  summarizeComputerActions,
  validateComputerActInput,
  validateComputerActions
} from './computer-actions'
import {
  BridgeClient,
  type BridgeEndpoint,
  type BridgeObserveOptions,
  type BridgeObservation
} from './bridge-client'
import { CuaDriverClient } from './cua-driver-client'

const VM_NAME = 'HuiAgent'
const GUEST_BRIDGE_PORT = 47831
const GUEST_URL = `http://192.168.240.2:${GUEST_BRIDGE_PORT}/`
const BLOCKED_WINDOW_PATTERN =
  /1password|bitwarden|keepass|lastpass|dashlane|password manager|凭据管理器|银行|网上银行|\bbank(?:ing)?\b|windows security|windows 安全中心|securityhealth|consent\.exe|lockapp\.exe|logonui\.exe|支付宝|alipay|paypal|微信支付|wechat pay/i

interface ScriptResult {
  ok?: boolean
  message?: string
  rebootRequired?: boolean
  hypervEnabled?: boolean
  vmExists?: boolean
  vmRunning?: boolean
}

export class ComputerActionError extends Error {
  constructor(
    message: string,
    readonly observation: ComputerObservation
  ) {
    super(message)
    this.name = 'ComputerActionError'
  }
}

function targetLabel(target: ComputerTarget): string {
  return target === 'agent' ? 'HuiAgent 虚拟机' : '当前 Windows'
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function stateText(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1'
}

export class ComputerManager {
  private readonly bridge = new BridgeClient()
  private readonly cua: CuaDriverClient
  private manualTakeover = false
  private emergencyStopped = false
  private closing = false
  private readonly listeners = new Set<(status: ComputerStatus) => void>()
  private lastSessionId: string | null = null
  private readonly lastObservations = new Map<string, ComputerObservation>()
  private readonly lastRegions = new Map<string, ComputerRegion[]>()
  private readonly integrityCache = new Map<
    number,
    { level: number | null; checkedAt: number }
  >()
  private readonly pendingApprovals = new Map<string, string>()
  private sessionActiveGuard: (sessionId: string) => boolean = () => false

  constructor(
    private readonly db: HuiDatabase,
    private readonly secrets: SecretStore,
    private readonly paths: HuiAgentPaths,
    private readonly scriptsDir: string
  ) {
    this.cua = new CuaDriverClient(
      paths.temp,
      join(scriptsDir, '..', 'cua-driver.exe')
    )
  }

  subscribe(listener: (status: ComputerStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private async notify(sessionId?: string): Promise<void> {
    const id = sessionId ?? this.lastSessionId
    if (!id || this.listeners.size === 0) return
    try {
      const status = await this.status(id)
      for (const listener of this.listeners) listener(status)
    } catch {
      // Status notifications are best effort; the UI also polls.
    }
  }

  async close(): Promise<void> {
    this.closing = true
    await this.cua.close()
  }

  async prepareQuit(): Promise<void> {
    if (this.vmConfigured) {
      try {
        await this.runScriptResult(
          'vm-operation.ps1',
          ['-VmName', VM_NAME, '-Operation', 'save'],
          { timeoutMs: 60_000 }
        )
      } catch (error) {
        console.warn('HuiAgent could not save the virtual machine on exit:', error)
      }
    }
    await this.close()
  }

  private getSetting(key: string): string | null {
    return this.db.getSetting(key)
  }

  private setSetting(key: string, value: string): void {
    this.db.setSetting(key, value)
  }

  private encryptedSecret(key: string): string | null {
    const encrypted = this.getSetting(key)
    if (!encrypted) return null
    try {
      return this.secrets.decrypt(encrypted)
    } catch {
      return null
    }
  }

  private ensureSecret(key: string, length = 32): string {
    const existing = this.encryptedSecret(key)
    if (existing) return existing
    const value = randomBytes(length).toString('hex')
    this.setSetting(key, this.secrets.encrypt(value))
    return value
  }

  private get isoPath(): string | null {
    const value = this.getSetting('computer.isoPath')
    return value && /\.iso$/i.test(value) ? value : null
  }

  private get vmConfigured(): boolean {
    return this.getSetting('computer.vmConfigured') === 'true'
  }

  private get guestConfigured(): boolean {
    return this.getSetting('computer.guestConfigured') === 'true'
  }

  private targetFor(sessionId: string): ComputerTarget {
    const session = this.db.getSession(sessionId)
    return session?.computerTarget === 'host' ? 'host' : 'agent'
  }

  async status(sessionId: string): Promise<ComputerStatus> {
    if (sessionId) this.lastSessionId = sessionId
    const target = this.targetFor(sessionId)
    const free = await freeDiskGb(this.paths.root)
    let hypervEnabled = false
    let rebootRequired = false
    let vmExists = false
    let vmRunning = false
    let details = ''

    if (process.platform === 'win32' && target !== 'host') {
      try {
        const result = await this.runScriptResult('hyperv-status.ps1', [
          '-Root',
          this.paths.root,
          '-VmName',
          VM_NAME
        ])
        hypervEnabled = stateText(result.hypervEnabled)
        rebootRequired = stateText(result.rebootRequired)
        vmExists = stateText(result.vmExists)
        vmRunning = stateText(result.vmRunning)
        if (result.message) details = result.message
      } catch (error) {
        details = error instanceof Error ? error.message : String(error)
      }
    }

    let bridgeConnected = false
    if (target === 'host') {
      bridgeConnected = await this.cua.health()
    } else if (target === 'agent' && this.guestConfigured && vmRunning) {
      bridgeConnected = await this.bridge.health(this.guestEndpoint())
    }

    let phase: ComputerStatus['phase']
    let message: string
    if (process.platform !== 'win32') {
      phase = 'unsupported'
      message = '独立电脑与桌面控制目前仅支持 Windows'
    } else if (target === 'host') {
      phase = bridgeConnected ? 'ready' : 'error'
      message = bridgeConnected
        ? 'CUA 原生驱动已连接，可直接控制当前 Windows'
        : this.cua.available
          ? 'CUA 原生驱动未就绪，请查看 D 盘 Data\\Logs'
          : '未找到 CUA 原生驱动；请安装 OpenMausBot 或设置 HUIAGENT_CUA_DRIVER'
    } else if (!hypervEnabled) {
      phase = 'hyperv-missing'
      message = details || '需要启用 Hyper-V 才能创建 HuiAgent 的独立电脑'
    } else if (rebootRequired) {
      phase = 'reboot-required'
      message = 'Hyper-V 已启用，请先重启 Windows'
    } else if (!this.vmConfigured || !vmExists) {
      phase = 'vm-missing'
      message = this.isoPath
        ? 'Windows ISO 已就绪，可以创建 HuiAgent 虚拟机'
        : '请先从 D 盘 ISO 目录选择 Windows 10/11 安装镜像'
    } else if (!vmRunning) {
      phase = 'vm-stopped'
      message = 'HuiAgent 虚拟机已保存或停止'
    } else if (!this.guestConfigured) {
      phase = 'bridge-offline'
      message = '请完成虚拟机内 Windows 安装，并配置桌面桥'
    } else if (!bridgeConnected) {
      phase = 'bridge-offline'
      message = target === 'agent' ? '桌面桥尚未连接，请启动或重启虚拟机' : '宿主桌面桥尚未连接'
    } else {
      phase = 'ready'
      message = 'HuiAgent 独立电脑已就绪'
    }

    if (this.emergencyStopped) message = `紧急停止已生效。${message}`
    return {
      phase,
      target,
      dataRoot: this.paths.root,
      vmName: VM_NAME,
      hypervEnabled,
      rebootRequired,
      vmConfigured: this.vmConfigured && vmExists,
      vmRunning,
      bridgeConnected,
      guestConfigured: this.guestConfigured,
      backend: target === 'host' ? 'cua' : 'bridge',
      captureQuality: this.lastObservations.get(sessionId)?.captureQuality,
      manualTakeover: this.manualTakeover,
      emergencyStopped: this.emergencyStopped,
      isoPath: this.isoPath,
      freeDiskGb: free,
      message
    }
  }

  async installHyperV(): Promise<ComputerStatus> {
    if (process.platform !== 'win32') throw new Error('仅支持 Windows')
    this.assertNotClosing()
    const result = await this.runScriptResult(
      'install-hyperv.ps1',
      ['-Root', this.paths.root],
      { elevated: true, timeoutMs: 10 * 60_000 }
    )
    if (!result.ok) throw new Error(result.message || '启用 Hyper-V 失败')
    this.setSetting('computer.hypervEnabled', 'true')
    await this.notify(this.lastSessionId ?? undefined)
    return this.requireStatus()
  }

  setIso(path: string): void {
    if (!/\.iso$/i.test(path)) throw new Error('请选择 .iso 文件')
    this.setSetting('computer.isoPath', path)
  }

  async createVm(): Promise<ComputerStatus> {
    if (process.platform !== 'win32') throw new Error('仅支持 Windows')
    this.assertNotClosing()
    await assertVmDiskSpace(this.paths)
    const iso = this.isoPath
    if (!iso) throw new Error('请先从 D 盘 ISO 目录选择 Windows 安装镜像')
    await access(iso, constants.R_OK)
    const result = await this.runScriptResult(
      'create-vm.ps1',
      ['-Root', this.paths.root, '-VmName', VM_NAME, '-IsoPath', iso],
      { elevated: true, timeoutMs: 15 * 60_000 }
    )
    if (!result.ok) throw new Error(result.message || '创建虚拟机失败')
    this.setSetting('computer.vmConfigured', 'true')
    await this.notify()
    return this.requireStatus()
  }

  async configureBridge(
    sessionId: string,
    adminUser: string,
    adminPassword: string
  ): Promise<ComputerStatus> {
    if (process.platform !== 'win32') throw new Error('仅支持 Windows')
    if (!adminUser.trim()) throw new Error('请输入虚拟机管理员用户名')
    if (adminPassword.length < 4) throw new Error('请输入虚拟机管理员密码')
    const agentPassword = randomBytes(24).toString('base64url')
    const bridgeToken = randomBytes(32).toString('hex')
    this.setSetting('computer.agentPassword', this.secrets.encrypt(agentPassword))
    this.setSetting('computer.guestBridgeToken', this.secrets.encrypt(bridgeToken))
    this.setSetting('computer.bridgeToken', this.secrets.encrypt(bridgeToken))

    const configFile = join(this.paths.temp, `vm-bridge-${randomUUID()}.json`)
    await mkdir(this.paths.temp, { recursive: true })
    await writeFile(
      configFile,
      JSON.stringify(
        {
          adminUser: adminUser.trim(),
          adminPassword,
          agentPassword,
          bridgeToken
        },
        null,
        2
      ),
      { encoding: 'utf8', mode: 0o600 }
    )
    try {
      const result = await this.runScriptResult(
        'configure-vm-bridge.ps1',
        [
          '-VmName',
          VM_NAME,
          '-BridgeScript',
          join(this.scriptsDir, 'HuiAgentBridge.ps1'),
          '-ConfigFile',
          configFile
        ],
        { elevated: true, timeoutMs: 15 * 60_000 }
      )
      if (!result.ok) throw new Error(result.message || '配置虚拟机桌面桥失败')
      this.setSetting('computer.guestConfigured', 'true')
      await this.notify(sessionId)
      return this.status(sessionId)
    } finally {
      await rm(configFile, { force: true }).catch(() => undefined)
    }
  }

  async start(sessionId: string): Promise<ComputerStatus> {
    await this.vmOperation('start')
    if (this.targetFor(sessionId) === 'agent') {
      await this.waitForBridge(sessionId, 30_000)
    }
    await this.notify(sessionId)
    return this.status(sessionId)
  }

  async restart(sessionId: string): Promise<ComputerStatus> {
    await this.vmOperation('restart')
    if (this.targetFor(sessionId) === 'agent') {
      await this.waitForBridge(sessionId, 90_000)
    }
    await this.notify(sessionId)
    return this.status(sessionId)
  }

  async save(sessionId: string): Promise<ComputerStatus> {
    this.manualTakeover = false
    await this.vmOperation('save')
    await this.notify(sessionId)
    return this.status(sessionId)
  }

  async shutdown(sessionId: string): Promise<ComputerStatus> {
    this.manualTakeover = false
    await this.vmOperation('shutdown')
    await this.notify(sessionId)
    return this.status(sessionId)
  }

  async restoreSnapshot(sessionId: string): Promise<ComputerStatus> {
    this.manualTakeover = false
    await this.vmOperation('restore')
    if (this.targetFor(sessionId) === 'agent') {
      await this.waitForBridge(sessionId, 90_000)
    }
    await this.notify(sessionId)
    return this.status(sessionId)
  }

  async createSnapshot(): Promise<void> {
    await this.vmOperation('snapshot')
  }

  async frame(sessionId: string): Promise<ComputerFrame | null> {
    if (this.emergencyStopped) return null
    if (this.targetFor(sessionId) === 'host') {
      return this.cua.frame((windows) => this.assertAllowedWindows(windows))
    }
    const endpoint = await this.endpoint(sessionId)
    try {
      return await this.bridge.frame(endpoint, (activeWindow, windows) =>
        this.assertAllowedWindows(windows, activeWindow)
      )
    } catch {
      return null
    }
  }

  async zoom(
    sessionId: string,
    input: {
      snapshotId: string
      x1: number
      y1: number
      x2: number
      y2: number
      tile?: boolean
    }
  ): Promise<ComputerZoom[]> {
    if (this.emergencyStopped) {
      throw new Error('紧急停止已生效，HuiAgent 不能继续观察或放大电脑画面')
    }
    if (this.targetFor(sessionId) !== 'host') {
      throw new Error('电脑局部放大目前仅支持当前 Windows 目标')
    }
    return this.cua.zoom(input)
  }

  async regions(sessionId: string, snapshotId: string): Promise<ComputerRegion[]> {
    if (this.emergencyStopped) {
      throw new Error('紧急停止已生效，HuiAgent 不能继续解析电脑画面')
    }
    if (this.targetFor(sessionId) !== 'host') {
      throw new Error('视觉区域解析目前仅支持当前 Windows 目标')
    }
    const regions = await this.cua.regions(snapshotId)
    this.lastRegions.set(sessionId, regions)
    return regions
  }

  note(
    sessionId: string,
    input: { action: 'get' | 'set' | 'clear'; text?: string }
  ): { text: string; updatedAt: string | null } {
    const key = `computer.note.${sessionId}`
    if (input.action === 'clear') {
      this.setSetting(key, '')
      const updatedAt = new Date().toISOString()
      this.setSetting(`${key}.updatedAt`, updatedAt)
      return { text: '', updatedAt }
    }
    if (input.action === 'set') {
      const text = (input.text ?? '').slice(0, MAX_COMPUTER_NOTE_CHARS)
      const updatedAt = new Date().toISOString()
      this.setSetting(key, text)
      this.setSetting(`${key}.updatedAt`, updatedAt)
      return { text, updatedAt }
    }
    return {
      text: this.getSetting(key) ?? '',
      updatedAt: this.getSetting(`${key}.updatedAt`)
    }
  }

  currentWindow(sessionId: string) {
    return this.lastObservations.get(sessionId)?.window ?? null
  }

  currentCaptureHash(sessionId: string): string | null {
    const observation = this.lastObservations.get(sessionId)
    if (!observation?.screenshot.data) return null
    return createHash('sha256')
      .update(observation.screenshot.data)
      .digest('hex')
  }

  risk(input: unknown, sessionId: string): ComputerRisk {
    const observation = this.lastObservations.get(sessionId)
    return classifyComputerRisk(input, {
      elements: observation?.elements,
      regions: this.lastRegions.get(sessionId)
    })
  }

  riskSummary(input: unknown, sessionId: string): string {
    const risk = this.risk(input, sessionId)
    const label =
      risk.risk === 'submit'
        ? '提交/发送'
        : risk.risk === 'unknown'
          ? '无法确认'
          : '普通'
    return `风险：${label}${risk.reasons.length ? `\n${risk.reasons.join('\n')}` : ''}`
  }

  setApprovalDecision(sessionId: string, decision: string): void {
    this.pendingApprovals.set(sessionId, decision)
  }

  async observe(
    sessionId: string,
    input: ComputerObserveInput = {}
  ): Promise<ComputerObservation> {
    if (this.emergencyStopped) {
      throw new Error('紧急停止已生效，HuiAgent 不能继续观察电脑画面')
    }
    const notes = this.note(sessionId, { action: 'get' }).text
    if (this.targetFor(sessionId) === 'host') {
      const observation = await this.cua.observe(input, {
        guard: (window, activeWindow) =>
          this.assertAllowedWindow(window, activeWindow)
      })
      this.assertAllowedWindow(observation.window, observation.activeWindow)
      if (observation.scope === 'screen') {
        this.assertAllowedWindows(observation.windows, observation.activeWindow)
      }
      const withNotes = { ...observation, notes }
      this.lastObservations.set(sessionId, withNotes)
      return withNotes
    }
    const endpoint = await this.endpoint(sessionId)
    const options: BridgeObserveOptions = {
      scope: input.scope === 'screen' ? 'screen' : 'window',
      windowTitle: input.windowTitle?.trim() || undefined,
      windowId: input.windowId?.trim() || undefined,
      includeElements: input.includeElements !== false
    }
    const result = await this.bridge.observe(endpoint, options)
    const observation = { ...this.toObservation(endpoint.target, result), notes }
    this.assertAllowedWindow(observation.window, observation.activeWindow)
    if (observation.scope === 'screen') {
      this.assertAllowedWindows(observation.windows, observation.activeWindow)
    }
    this.lastObservations.set(sessionId, observation)
    return observation
  }

  async act(sessionId: string, input: unknown): Promise<ComputerObservation> {
    if (this.emergencyStopped) {
      throw new Error('紧急停止已生效，HuiAgent 不能执行电脑动作')
    }
    if (this.manualTakeover) {
      throw new Error('用户正在手动接管电脑，HuiAgent 输入已暂停')
    }
    this.assertAllowedWindow(
      this.currentWindow(sessionId),
      this.lastObservations.get(sessionId)?.activeWindow ?? ''
    )
    const parsed = parseComputerActInput(input)
    const risk = this.risk(input, sessionId)
    const observation = await this.executeActions(
      sessionId,
      parsed.actions,
      parsed.snapshotId,
      parsed.zoomId,
      parsed.expect
    )
    this.lastObservations.set(sessionId, observation)
    await this.writeAudit(sessionId, parsed.actions, observation, risk)
    return observation
  }

  async manualInput(sessionId: string, action: unknown): Promise<ComputerFrame | null> {
    if (!this.manualTakeover) throw new Error('请先开启手动接管')
    const actions = validateComputerActions([action])
    const observation = await this.executeActions(sessionId, actions)
    return observation.screenshot
      ? {
          target: observation.target,
          capturedAt: observation.capturedAt,
          width: observation.width,
          height: observation.height,
          mimeType: observation.screenshot.mimeType,
          data: observation.screenshot.data
        }
      : null
  }

  async setManualTakeover(sessionId: string, active: boolean): Promise<ComputerStatus> {
    if (active) {
      if (this.emergencyStopped) {
        throw new Error('紧急停止生效时不能进入手动接管，请先恢复自动输入')
      }
      await this.ensureBridgeReady(sessionId)
    }
    this.manualTakeover = active
    await this.notify(sessionId)
    return this.status(sessionId)
  }

  async setTarget(
    sessionId: string,
    target: ComputerTarget,
    confirmation: string
  ): Promise<Session> {
    if (target !== 'agent' && target !== 'host') throw new Error('电脑目标无效')
    const current = this.db.getSession(sessionId)
    if (this.sessionActiveGuard(sessionId)) {
      throw new Error('当前会话正在运行，请先停止任务再切换电脑目标')
    }
    if (current?.kind === 'delegated' && target === 'host') {
      throw new Error('委派子会话不能切换到当前 Windows，请先转为独立会话')
    }
    if (target === 'host' && confirmation !== 'HOST') {
      throw new Error('切换到当前 Windows 需要明确确认')
    }
    if (target === 'host') {
      if (!(await this.cua.health())) {
        throw new Error(
          this.cua.available
            ? 'CUA 原生驱动未就绪，无法切换到当前 Windows'
            : '未找到 CUA 原生驱动。请安装 OpenMausBot，或设置 HUIAGENT_CUA_DRIVER'
        )
      }
    }
    const session = this.db.setSessionComputerTarget(sessionId, target)
    if (target === 'agent') this.manualTakeover = false
    await this.notify(sessionId)
    return session
  }

  setSessionActiveGuard(guard: (sessionId: string) => boolean): void {
    this.sessionActiveGuard = guard
  }

  async emergencyStop(): Promise<ComputerStatus> {
    this.manualTakeover = false
    this.emergencyStopped = true
    await this.notify(this.lastSessionId ?? undefined)
    return this.status(this.lastSessionId ?? '')
  }

  async clearEmergency(sessionId: string): Promise<ComputerStatus> {
    this.emergencyStopped = false
    await this.notify(sessionId)
    return this.status(sessionId)
  }

  describeActorTarget(sessionId: string): string {
    return targetLabel(this.targetFor(sessionId))
  }

  getTarget(sessionId: string): ComputerTarget {
    return this.targetFor(sessionId)
  }

  get isEmergencyStopped(): boolean {
    return this.emergencyStopped
  }

  get isManualTakeover(): boolean {
    return this.manualTakeover
  }

  actionSummary(input: unknown): string {
    try {
      const actions = validateComputerActInput(input)
      return summarizeComputerActions(actions)
    } catch (error) {
      return error instanceof Error ? error.message : '电脑动作参数无效'
    }
  }

  private async executeActions(
    sessionId: string,
    actions: ComputerAction[],
    snapshotId?: string,
    zoomId?: string,
    expect?: ComputerActInput['expect']
  ): Promise<ComputerObservation> {
    if (this.emergencyStopped) {
      throw new Error('紧急停止已生效，HuiAgent 不能执行电脑动作')
    }
    if (actions.length > MAX_COMPUTER_ACTIONS) {
      throw new Error(`一次最多执行 ${MAX_COMPUTER_ACTIONS} 个电脑动作`)
    }
    if (this.targetFor(sessionId) === 'host') {
      const window = this.lastObservations.get(sessionId)?.window
      if (window) {
        const [targetLevel, ownLevel] = await Promise.all([
          this.probeProcessIntegrity(window.processId),
          this.probeProcessIntegrity(process.pid)
        ])
        if (
          targetLevel !== null &&
          (targetLevel >= 0x4000 ||
            (ownLevel !== null && targetLevel > ownLevel))
        ) {
          throw new Error(
            `elevation_required：目标窗口 ${window.title} 的完整性级别高于 HuiAgent。请以管理员身份运行 HuiAgent，或改用手动接管。`
          )
        }
      }
      let outcome
      try {
        outcome = await this.cua.act({ snapshotId, zoomId, actions, expect })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/access denied|elevation|integrity|uiPI|拒绝访问|权限不足/i.test(message)) {
          throw new Error(
            `elevation_required：目标窗口可能以管理员权限运行，当前驱动无法向更高完整性级别注入输入。请以管理员身份运行 HuiAgent，或改用手动接管。原始错误：${message}`,
            { cause: error }
          )
        }
        throw error
      }
      if (outcome.error) {
        throw new ComputerActionError(outcome.error, outcome.observation)
      }
      return outcome.observation
    }
    if (zoomId || (expect && expect.length > 0)) {
      throw new Error('当前虚拟机桌面桥不支持 zoom/expect；请切换到当前 Windows 或重新观察')
    }
    const endpoint = await this.endpoint(sessionId)
    const result = await this.bridge.act(endpoint, {
      snapshotId,
      actions
    })
    const observation = this.toObservation(endpoint.target, result)
    if (result.error) throw new ComputerActionError(result.error, observation)
    return observation
  }

  private async writeAudit(
    sessionId: string,
    actions: ComputerAction[],
    observation: ComputerObservation,
    risk: ComputerRisk
  ): Promise<void> {
    try {
      const directory = join(this.paths.data, 'Logs')
      await mkdir(directory, { recursive: true })
      const auditPath = join(directory, 'computer-audit.jsonl')
      try {
        const info = await stat(auditPath)
        if (info.size > 10 * 1024 * 1024) {
          await rm(`${auditPath}.1`, { force: true })
          await rename(auditPath, `${auditPath}.1`)
        }
      } catch {
        // The audit file does not exist yet.
      }
      const entry = {
        timestamp: new Date().toISOString(),
        sessionId,
        target: observation.target,
        windowId: observation.window?.windowId ?? null,
        captureId: observation.captureId ?? observation.snapshotId,
        actions: summarizeComputerActions(actions),
        risk: risk.risk,
        reasons: risk.reasons,
        approval: this.pendingApprovals.get(sessionId) ?? 'not-required',
        verification: observation.verification?.state ?? 'unknown',
        screenshotSha256: createHash('sha256')
          .update(observation.screenshot.data)
          .digest('hex'),
        detail: observation.verification?.detail ?? ''
      }
      await appendFile(
        auditPath,
        `${JSON.stringify(entry)}\n`,
        'utf8'
      )
      this.pendingApprovals.delete(sessionId)
    } catch {
      // Audit must never block a computer action.
    }
  }

  private assertAllowedWindow(
    window: ComputerWindow | null,
    activeWindow: string
  ): void {
    const identity = window
      ? `${window.title} ${window.processName} ${window.className} ${activeWindow}`
      : activeWindow
    if (!identity.trim()) return
    if (!BLOCKED_WINDOW_PATTERN.test(identity)) return
    if (/consent\.exe|lockapp\.exe|logonui\.exe|UAC|安全桌面/i.test(identity)) {
      throw new Error(
        '已停止：当前窗口是 Windows 安全桌面、UAC 或锁屏，HuiAgent 不会尝试绕过系统安全边界。'
      )
    }
    throw new Error(
      '已拒绝：密码管理器、银行、支付或 Windows 安全中心窗口默认禁止 HuiAgent 操作。请手动处理。'
    )
  }

  private assertAllowedWindows(
    windows: ComputerWindow[],
    activeWindow = ''
  ): void {
    const foreground =
      activeWindow || windows.find((window) => window.isForeground)?.title || ''
    if (windows.length === 0) {
      this.assertAllowedWindow(null, foreground)
      return
    }
    for (const window of windows) {
      this.assertAllowedWindow(window, foreground)
    }
  }

  async probeProcessIntegrity(pid: number): Promise<number | null> {
    if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) {
      return null
    }
    const cached = this.integrityCache.get(pid)
    if (cached && Date.now() - cached.checkedAt < 60_000) return cached.level
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$code = @'",
      'using System;',
      'using System.Runtime.InteropServices;',
      'public static class HuiIntegrityProbe {',
      '  [StructLayout(LayoutKind.Sequential)] public struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }',
      '  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);',
      '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);',
      '  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);',
      '  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int needed);',
      '  [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);',
      '  [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);',
      '  public static int Get(int pid) {',
      '    IntPtr process = OpenProcess(0x1000, false, pid);',
      '    if (process == IntPtr.Zero) return -1;',
      '    IntPtr token = IntPtr.Zero;',
      '    IntPtr buffer = IntPtr.Zero;',
      '    try {',
      '      if (!OpenProcessToken(process, 0x0008, out token)) return -1;',
      '      int needed = 0;',
      '      GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);',
      '      if (needed <= 0) return -1;',
      '      buffer = Marshal.AllocHGlobal(needed);',
      '      if (!GetTokenInformation(token, 25, buffer, needed, out needed)) return -1;',
      '      SID_AND_ATTRIBUTES label = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(buffer, typeof(SID_AND_ATTRIBUTES));',
      '      byte count = Marshal.ReadByte(GetSidSubAuthorityCount(label.Sid));',
      '      if (count == 0) return -1;',
      '      return Marshal.ReadInt32(GetSidSubAuthority(label.Sid, (uint)(count - 1)));',
      '    } finally {',
      '      if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);',
      '      if (token != IntPtr.Zero) CloseHandle(token);',
      '      CloseHandle(process);',
      '    }',
      '  }',
      '}',
      "'@",
      'Add-Type -TypeDefinition $code',
      `[HuiIntegrityProbe]::Get(${pid})`
    ].join('\n')
    const level = await new Promise<number | null>((resolve) => {
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          script
        ],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, TEMP: this.paths.temp, TMP: this.paths.temp }
        }
      )
      let output = ''
      const timer = setTimeout(() => {
        child.kill()
        resolve(null)
      }, 8_000)
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
      })
      child.on('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (code !== 0) {
          resolve(null)
          return
        }
        const parsed = Number.parseInt(output.trim(), 10)
        resolve(Number.isFinite(parsed) && parsed >= 0 ? parsed : null)
      })
    })
    this.integrityCache.set(pid, { level, checkedAt: Date.now() })
    return level
  }

  private toObservation(
    target: ComputerTarget,
    result: BridgeObservation
  ): ComputerObservation {
    return {
      target,
      snapshotId: result.snapshotId,
      scope: result.scope,
      capturedAt: result.frame.capturedAt,
      width: result.frame.width,
      height: result.frame.height,
      activeWindow: result.activeWindow,
      window: result.window,
      windows: result.windows,
      elementCount: result.elementCount,
      elementsTruncated: result.elementsTruncated,
      elements: result.elements,
      verification: result.verification,
      screenshot: {
        type: 'screenshot',
        mimeType: result.frame.mimeType,
        data: result.frame.data,
        width: result.frame.width,
        height: result.frame.height
      }
    }
  }

  private guestEndpoint(): BridgeEndpoint {
    const token =
      this.encryptedSecret('computer.guestBridgeToken') ??
      this.encryptedSecret('computer.bridgeToken')
    if (!token) throw new Error('虚拟机桌面桥尚未配置')
    return { target: 'agent', baseUrl: GUEST_URL, token }
  }

  private async endpoint(sessionId: string): Promise<BridgeEndpoint> {
    const target = this.targetFor(sessionId)
    if (target === 'host') {
      throw new Error('当前 Windows 使用 CUA 原生驱动，不经过桌面桥')
    }
    if (!this.guestConfigured) throw new Error('请先完成 HuiAgent 虚拟机安装和桌面桥配置')
    return this.guestEndpoint()
  }

  private async ensureBridgeReady(sessionId: string): Promise<void> {
    if (this.targetFor(sessionId) === 'host') {
      if (!(await this.cua.health())) {
        throw new Error('CUA 原生驱动未连接，请检查 OpenMausBot 安装')
      }
      return
    }
    const endpoint = await this.endpoint(sessionId)
    if (!(await this.bridge.health(endpoint))) {
      throw new Error('桌面桥未连接，请先启动 HuiAgent 电脑')
    }
  }

  private async waitForBridge(sessionId: string, timeoutMs: number): Promise<void> {
    const target = this.targetFor(sessionId)
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const endpoint = target === 'host' ? null : this.guestEndpoint()
      if (endpoint && (await this.bridge.health(endpoint))) return
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    throw new Error('虚拟机已启动，但桌面桥在预期时间内仍未连接')
  }

  private async vmOperation(operation: string): Promise<void> {
    this.assertNotClosing()
    const result = await this.runScriptResult(
      'vm-operation.ps1',
      ['-VmName', VM_NAME, '-Operation', operation],
      { timeoutMs: 120_000 }
    )
    if (result.ok) return

    const elevated = await this.runScriptResult(
      'vm-operation.ps1',
      ['-VmName', VM_NAME, '-Operation', operation],
      { elevated: true, timeoutMs: 180_000 }
    )
    if (!elevated.ok) {
      throw new Error(elevated.message || `${operation} 操作失败`)
    }
  }

  private async runScriptResult(
    scriptName: string,
    args: string[],
    options: { elevated?: boolean; timeoutMs?: number } = {}
  ): Promise<ScriptResult> {
    const script = join(this.scriptsDir, scriptName)
    await access(script, constants.R_OK)
    const resultFile = join(this.paths.temp, `huiagent-result-${randomUUID()}.json`)
    await mkdir(this.paths.temp, { recursive: true })
    const fullArgs = [...args, '-ResultFile', resultFile]
    try {
      await this.spawnPowerShell(script, fullArgs, Boolean(options.elevated), options.timeoutMs)
      try {
        const raw = await readFile(resultFile, 'utf8')
        return JSON.parse(raw.replace(/^\uFEFF/, '')) as ScriptResult
      } catch {
        return { ok: false, message: '操作未返回结果，可能是管理员授权被取消' }
      }
    } finally {
      await rm(resultFile, { force: true }).catch(() => undefined)
    }
  }

  private spawnPowerShell(
    script: string,
    args: string[],
    elevated: boolean,
    timeoutMs = 120_000
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let child
      if (elevated) {
        const argumentList = [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          ...args
        ].map(psQuote)
        const command = [
          `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @(${argumentList.join(', ')})`,
          "-Verb RunAs -Wait -PassThru -WindowStyle Hidden",
          '; exit $p.ExitCode'
        ].join(' ')
        child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
          {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, TEMP: this.paths.temp, TMP: this.paths.temp }
          }
        )
      } else {
        child = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            script,
            ...args
          ],
          {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, TEMP: this.paths.temp, TMP: this.paths.temp }
          }
        )
      }

      let stderr = ''
      const timer = setTimeout(() => {
        child?.kill()
        reject(new Error('PowerShell 操作超时'))
      }, timeoutMs)
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) {
          resolve()
        } else if (code === 1223) {
          reject(new Error('管理员授权已取消'))
        } else {
          reject(new Error(stderr.trim() || `PowerShell 退出代码 ${code}`))
        }
      })
    })
  }

  private requireStatus(): Promise<ComputerStatus> {
    if (!this.lastSessionId) throw new Error('没有活动会话')
    return this.status(this.lastSessionId)
  }

  private assertNotClosing(): void {
    if (this.closing) throw new Error('HuiAgent 正在退出')
  }
}
