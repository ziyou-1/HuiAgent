import { BrowserWindow, ipcMain, dialog, shell } from 'electron'
import { mkdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type {
  AgentProfileDraft,
  AgentSettings,
  ApprovalInput,
  AttachmentPart,
  ChatDirectToolInput,
  ChatEvent,
  ChatSendInput,
  ClipboardFileInput,
  ClipboardImageInput,
  ComputerAction,
  ComputerObserveInput,
  ComputerTarget,
  CutOutputProfileSettings,
  FeedbackInput,
  FileAttachment,
  GitHubSkillInstallInput,
  McpServerDraft,
  MemoryDraft,
  ImageGenerationSettingsDraft,
  PermissionMode,
  ProviderDraft,
  SearchSettingsDraft,
  TrendlumeGenerationProfile,
  TrendlumeSettings,
  TrendlumeStatus,
  UserQuestionAnswerInput,
  VideoServiceSettings,
  VideoServiceStatus
} from '@shared/contracts'
import type { AgentRuntime } from '../agent/agent-runtime'
import type { AgentProfileService } from '../agent/agent-profile-service'
import type { AttachmentService } from '../attachments/attachment-service'
import { searchWorkspaceFiles } from '../attachments/workspace-files'
import type { CapabilityManager } from '../capabilities/capability-manager'
import type { ComputerManager } from '../computer/computer-manager'
import type { HuiDatabase } from '../db/database'
import { exportSessionZip } from '../export/session-export'
import type { FeedbackService } from '../feedback/feedback-service'
import type { ImageManager } from '../images/image-manager'
import type { LspManager } from '../lsp/lsp-manager'
import type { McpManager } from '../mcp/mcp-manager'
import type { MemoryService } from '../memory/memory-service'
import type { PluginManager } from '../plugins/plugin-manager'
import type { ProviderService } from '../providers/provider-service'
import { normalizeExternalUrl } from '../security/external-link'
import type { SkillManager } from '../skills/skill-manager'
import type { TerminalManager } from '../terminal/terminal-manager'
import type { WebService } from '../web/web-service'
import type { VideoRuntime } from '../video/video-runtime'
import type { TrendlumeRuntime } from '../trendlume/trendlume-runtime'

export interface IpcServices {
  db: HuiDatabase
  providers: ProviderService
  attachments: AttachmentService
  memory: MemoryService
  mcp: McpManager
  plugins: PluginManager
  skills: SkillManager
  capabilities: CapabilityManager
  web: WebService
  images: ImageManager
  lsp: LspManager
  terminal: TerminalManager
  agent: AgentRuntime
  agentProfiles: AgentProfileService
  feedback: FeedbackService
  computer: ComputerManager
  video: VideoRuntime
  trendlume: TrendlumeRuntime
  getWindow: () => BrowserWindow | null
  getDataDir: () => string
  getAppRoot: () => string
  getIsoDir: () => string
  getPluginsDir: () => string
  getSkillsDir: () => string
  getRuntimesDir: () => string
  version: string
}

function broadcastChatEvent(event: ChatEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('chat:event', event)
  }
}

export function registerIpc(services: IpcServices): void {
  const {
    db,
    providers,
    attachments,
    memory,
    mcp,
    plugins,
    skills,
    capabilities,
    web,
    images,
    lsp,
    terminal,
    agent,
    agentProfiles,
    feedback,
    computer,
    video,
    trendlume
  } = services

  ipcMain.handle('app:bootstrap', () => {
    agentProfiles.ensureCutAgentForCatalog()
    agentProfiles.ensureVideoCreatorAgentForCatalog()
    return {
      version: services.version,
      platform: process.platform,
      dataDir: services.getDataDir(),
      appRoot: services.getAppRoot(),
      settings: db.getSettings(),
      providers: providers.list(),
      agentProfiles: agentProfiles.list(),
      sessions: db.listSessions()
    }
  })

  ipcMain.handle('app:open-data-dir', async () => {
    await shell.openPath(services.getDataDir())
  })
  ipcMain.handle('app:open-logs-dir', async () => {
    const logs = join(services.getDataDir(), 'Logs')
    await mkdir(logs, { recursive: true })
    await shell.openPath(logs)
  })
  ipcMain.handle('app:open-external', async (_event, url: string) => {
    await shell.openExternal(normalizeExternalUrl(url))
  })

  ipcMain.handle('provider:list', () => providers.list())
  ipcMain.handle('provider:save', (_event, draft: ProviderDraft) => providers.save(draft))
  ipcMain.handle('provider:remove', (_event, id: string) => providers.remove(id))
  ipcMain.handle('provider:test', (_event, draft: ProviderDraft) => providers.test(draft))
  ipcMain.handle('provider:set-default', (_event, id: string) => providers.setDefault(id))
  ipcMain.handle('provider:discover-magpie', () => providers.discoverMagpie())
  ipcMain.handle('provider:import-magpie', (_event, model: string) =>
    providers.importMagpie(model)
  )
  ipcMain.handle('provider:sync-magpie', () => providers.syncMagpie())

  ipcMain.handle('workspace:select', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择 HuiAgent 工作区',
      properties: ['openDirectory', 'createDirectory']
    }
    const parent = services.getWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const selected = result.filePaths[0]
    const settings = db.getSettings()
    db.saveSettings({ ...settings, workspacePath: selected })
    return selected
  })

  ipcMain.handle('workspace:choose', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择文件夹',
      properties: ['openDirectory', 'createDirectory']
    }
    const parent = services.getWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle('settings:get', () => db.getSettings())
  ipcMain.handle('settings:update', async (_event, settings: AgentSettings) => {
    const clean: AgentSettings = {
      systemPrompt: settings.systemPrompt,
      workspacePath: settings.workspacePath || null
    }
    if (clean.workspacePath) {
      const info = await stat(clean.workspacePath)
      if (!info.isDirectory()) throw new Error('所选工作区不是目录')
    }
    return db.saveSettings(clean)
  })

  ipcMain.handle('session:list', () => db.listSessions())
  ipcMain.handle(
    'session:create',
    async (
      _event,
      agentProfileId?: string | null,
      workspacePath?: string | null
    ) => {
      const clean = workspacePath?.trim() || null
      if (clean) {
        const info = await stat(clean).catch(() => null)
        if (!info?.isDirectory()) throw new Error('会话文件夹不存在或不是目录')
      }
      if (agentProfileId) {
        const profile = agentProfiles.getEnabled(agentProfileId)
        return db.createSession(undefined, profile.id, clean ?? profile.workspacePath)
      }
      return db.createSession(undefined, null, clean)
    }
  )
  ipcMain.handle('session:rename', (_event, id: string, title: string) => db.renameSession(id, title))
  ipcMain.handle(
    'session:set-pinned',
    (_event, id: string, pinned: boolean) => db.setSessionPinned(id, pinned)
  )
  ipcMain.handle(
    'session:set-unread',
    (_event, id: string, unread: boolean) => db.setSessionUnread(id, unread)
  )
  ipcMain.handle(
    'session:set-archived',
    (_event, id: string, archived: boolean) => {
      if (archived && agent.isSessionActive(id)) {
        throw new Error('当前会话正在运行，请先停止任务再归档')
      }
      return db.setSessionArchived(id, archived)
    }
  )
  ipcMain.handle(
    'session:branch',
    async (_event, id: string, throughMessageId?: string | null) => {
      if (agent.isSessionActive(id)) {
        throw new Error('当前会话正在运行，请先停止任务再创建分支')
      }
      const branched = db.branchSession(id, throughMessageId ?? null)
      try {
        const messages = db.getMessages(branched.id)
        const referenced = messages.flatMap((message) =>
          message.parts
            .filter((part): part is AttachmentPart => part.type === 'attachment')
            .map((part) => part.attachment)
        )
        if (referenced.length > 0) {
          const cloned = await attachments.cloneForSession(
            id,
            branched.id,
            referenced
          )
          for (const message of messages) {
            let changed = false
            const parts = message.parts.map((part) => {
              if (part.type !== 'attachment') return part
              const attachment = cloned.get(part.attachment.storageKey)
              if (!attachment) return part
              changed = true
              return { ...part, attachment }
            })
            if (changed) db.updateMessage({ ...message, parts })
          }
        }
        return branched
      } catch (error) {
        db.deleteSession(branched.id)
        await attachments
          .removeSession(branched.id)
          .catch(() => undefined)
        throw error
      }
    }
  )
  ipcMain.handle('session:set-model', (_event, id: string, model: string) => {
    if (agent.isSessionActive(id)) {
      throw new Error('当前会话正在运行，请先停止任务再修改模型')
    }
    return db.setSessionModel(id, model)
  })
  ipcMain.handle('session:set-reasoning-effort', (_event, id: string, effort: unknown) => {
    if (agent.isSessionActive(id)) {
      throw new Error('当前会话正在运行，请先停止任务再修改思考档位')
    }
    return db.setSessionReasoningEffort(id, effort as import('@shared/contracts').ReasoningEffort | null)
  })
  ipcMain.handle(
    'session:set-video-profile',
    (_event, id: string, videoProfile: CutOutputProfileSettings) => {
      if (agent.isSessionActive(id)) {
        throw new Error('当前会话正在运行，请先停止任务再修改剪辑配置')
      }
      return db.setSessionVideoProfile(id, videoProfile)
    }
  )
  ipcMain.handle(
    'session:set-trendlume-profile',
    (_event, id: string, profile: TrendlumeGenerationProfile) => {
      if (agent.isSessionActive(id)) {
        throw new Error('当前会话正在运行，请先停止任务再修改制作配置')
      }
      return db.setSessionTrendlumeProfile(id, profile)
    }
  )
  ipcMain.handle('session:set-goal', (_event, id: string, goal: string | null) => {
    if (agent.isSessionActive(id)) {
      throw new Error('当前会话正在运行，请先停止任务再修改目标')
    }
    return db.setSessionGoal(id, goal)
  })
  ipcMain.handle(
    'session:set-plan-mode',
    (_event, id: string, enabled: boolean) => {
      if (agent.isSessionActive(id)) {
        throw new Error('当前会话正在运行，请先停止任务再切换计划模式')
      }
      return db.setSessionPlanMode(id, enabled)
    }
  )
  ipcMain.handle(
    'session:set-permission-mode',
    (_event, id: string, mode: PermissionMode) => {
      if (agent.isSessionActive(id)) {
        throw new Error('当前会话正在运行，请先停止任务再修改权限')
      }
      return db.setSessionPermissionMode(id, mode)
    }
  )
  ipcMain.handle(
    'session:set-computer-target',
    (_event, id: string, target: ComputerTarget, confirmation: string) => {
      if (agent.isSessionActive(id)) {
        throw new Error('当前会话正在运行，请先停止任务再切换电脑目标')
      }
      return computer.setTarget(id, target, confirmation)
    }
  )
  ipcMain.handle('session:remove', async (_event, id: string) => {
    if (agent.isSessionActive(id)) {
      throw new Error('当前会话正在运行，请先停止任务再删除')
    }
    if (!db.getSession(id)) return
    const treeIds = db.getSessionTreeIds(id)
    db.deleteSession(id)
    await Promise.all(
      treeIds.map((sessionId) => attachments.removeSession(sessionId))
    )
  })
  ipcMain.handle('session:messages', (_event, id: string) => db.getMessages(id))
  ipcMain.handle('session:promote-delegated', (_event, id: string) =>
    db.promoteDelegatedSession(id)
  )
  ipcMain.handle('session:export-zip', async (_event, id: string) => {
    const session = db.getSession(id)
    if (!session) throw new Error('会话不存在')
    const options: Electron.SaveDialogOptions = {
      title: '导出会话',
      defaultPath: 'HuiAgent 会话.zip',
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
    }
    const parent = services.getWindow()
    const result = parent
      ? await dialog.showSaveDialog(parent, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    return exportSessionZip({
      db,
      attachments,
      sessionId: id,
      destination: result.filePath
    })
  })

  ipcMain.handle('agent:list', () => {
    agentProfiles.ensureCutAgentForCatalog()
    agentProfiles.ensureVideoCreatorAgentForCatalog()
    return agentProfiles.list()
  })
  ipcMain.handle('agent:save', (_event, draft: AgentProfileDraft) =>
    agentProfiles.save(draft)
  )
  ipcMain.handle('agent:set-enabled', (_event, id: string, enabled: boolean) =>
    agentProfiles.setEnabled(id, enabled)
  )
  ipcMain.handle('agent:remove', (_event, id: string) =>
    agentProfiles.remove(id)
  )
  ipcMain.handle('agent:tools', () => agent.getToolCatalog())

  ipcMain.handle('chat:send', (_event, input: ChatSendInput) => agent.send(input))
  ipcMain.handle('chat:run-tool', (_event, input: ChatDirectToolInput) =>
    agent.runTool(input)
  )
  ipcMain.handle('chat:compact', (_event, sessionId: string) =>
    agent.compact(sessionId)
  )
  ipcMain.handle('chat:tools', (_event, sessionId: string) =>
    agent.getSessionTools(sessionId)
  )
  ipcMain.handle('chat:stop', (_event, runId: string) => agent.stop(runId))
  ipcMain.handle('chat:approve', (_event, input: ApprovalInput) => agent.approve(input))
  ipcMain.handle('chat:answer-question', (_event, input: UserQuestionAnswerInput) =>
    agent.answerQuestion(input)
  )
  ipcMain.handle('chat:revoke-computer-grant', (_event, runId: string) =>
    agent.revokeComputerGrant(runId)
  )

  ipcMain.handle('memory:list', () => memory.list())
  ipcMain.handle('memory:search', (_event, query: string, limit?: number) =>
    memory.search(query, db.getSettings().workspacePath, limit ?? 20)
  )
  ipcMain.handle('memory:save', (_event, draft: MemoryDraft) => memory.save(draft))
  ipcMain.handle('memory:remove', (_event, id: string) => memory.remove(id))
  ipcMain.handle('feedback:save', (_event, input: FeedbackInput) =>
    feedback.save(input)
  )

  ipcMain.handle('files:pick', async (_event, sessionId: string | null) => {
    if (sessionId && !db.getSession(sessionId)) throw new Error('会话不存在')
    const options: Electron.OpenDialogOptions = {
      title: '选择 HuiAgent 附件',
      defaultPath: sessionId
        ? agent.getSessionWorkspace(sessionId) ?? undefined
        : undefined,
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '所有文件', extensions: ['*'] }]
    }
    const parent = services.getWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return []
    return attachments.ingestPaths(result.filePaths)
  })
  ipcMain.handle('files:ingest-paths', (_event, paths: unknown) => {
    if (
      !Array.isArray(paths) ||
      paths.some((path) => typeof path !== 'string' || !path.trim())
    ) {
      throw new Error('附件路径无效')
    }
    return attachments.ingestPaths(paths)
  })
  ipcMain.handle(
    'files:ingest-clipboard-image',
    (_event, input: ClipboardImageInput) =>
      attachments.ingestClipboardImage(input)
  )
  ipcMain.handle(
    'files:ingest-clipboard-file',
    (_event, input: ClipboardFileInput) =>
      attachments.ingestClipboardFile(input)
  )
  ipcMain.handle(
    'files:image-preview',
    (_event, attachment: FileAttachment, maxDimension?: number) =>
      attachments.readImagePreview(attachment, maxDimension)
  )
  ipcMain.handle(
    'files:reference-workspace-file',
    (_event, sessionId: string, relativePath: string) => {
      return attachments.ingestWorkspaceFile(
        agent.getSessionWorkspace(sessionId),
        relativePath
      )
    }
  )
  ipcMain.handle(
    'files:search',
    (_event, sessionId: string, query: string) => {
      return searchWorkspaceFiles(
        agent.getSessionWorkspace(sessionId),
        query
      )
    }
  )
  ipcMain.handle('files:discard-staged', (_event, id: string) =>
    attachments.discardStaged(id)
  )

  ipcMain.handle('mcp:list', () => mcp.listServers())
  ipcMain.handle('mcp:save', (_event, draft: McpServerDraft) => mcp.save(draft))
  ipcMain.handle('mcp:remove', (_event, id: string) => mcp.remove(id))
  ipcMain.handle('mcp:test', (_event, draft: McpServerDraft) => mcp.test(draft))
  ipcMain.handle('mcp:restart', (_event, id: string) => mcp.restart(id))
  ipcMain.handle('mcp:tools', (_event, id: string) => mcp.getServer(id).tools)

  ipcMain.handle('plugin:list', () => plugins.list())
  ipcMain.handle('plugin:install', (_event, spec: string) => plugins.installFromRegistry(spec))
  ipcMain.handle('plugin:install-from-directory', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择 HuiAgent 插件文件夹',
      properties: ['openDirectory']
    }
    const parent = services.getWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    return plugins.installFromDirectory(result.filePaths[0])
  })
  ipcMain.handle('plugin:set-enabled', (_event, id: string, enabled: boolean) =>
    plugins.setEnabled(id, enabled)
  )
  ipcMain.handle('plugin:reload', (_event, id: string) => plugins.reload(id))
  ipcMain.handle('plugin:remove', (_event, id: string) => plugins.remove(id))
  ipcMain.handle('plugin:open-folder', async () => {
    await shell.openPath(services.getPluginsDir())
  })

  ipcMain.handle('skill:list', () => skills.list())
  ipcMain.handle('skill:install-from-directory', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择 HuiAgent 技能文件夹',
      properties: ['openDirectory']
    }
    const parent = services.getWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    return skills.installFromDirectory(result.filePaths[0])
  })
  ipcMain.handle(
    'skill:install-from-github',
    (_event, input: GitHubSkillInstallInput) =>
      skills.installFromGitHub(input)
  )
  ipcMain.handle(
    'skill:set-enabled',
    (_event, id: string, enabled: boolean) =>
      skills.setEnabled(id, enabled)
  )
  ipcMain.handle('skill:reload', (_event, id: string) =>
    skills.reload(id)
  )
  ipcMain.handle('skill:remove', (_event, id: string) =>
    skills.remove(id)
  )
  ipcMain.handle('skill:open-folder', async () => {
    await shell.openPath(services.getSkillsDir())
  })

  ipcMain.handle('capability:list', () => capabilities.list())
  ipcMain.handle('capability:install', (_event, id: string) =>
    capabilities.install(id)
  )
  ipcMain.handle('capability:repair', (_event, id: string) =>
    capabilities.repair(id)
  )
  ipcMain.handle('capability:remove', (_event, id: string) =>
    capabilities.remove(id)
  )
  ipcMain.handle('capability:open-folder', async () => {
    await shell.openPath(services.getRuntimesDir())
  })

  ipcMain.handle('web:settings-get', () => web.getSettings())
  ipcMain.handle(
    'web:settings-save',
    (_event, draft: SearchSettingsDraft) => web.saveSettings(draft)
  )
  ipcMain.handle('web:test', async () => {
    try {
      const results = await web.search('HuiAgent desktop agent', 3)
      return {
        ok: true,
        message: `搜索连接成功，返回 ${results.length} 条结果`,
        results
      }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        results: []
      }
    }
  })

  ipcMain.handle('image:settings-get', () => images.getSettings())
  ipcMain.handle(
    'image:settings-save',
    (_event, draft: ImageGenerationSettingsDraft) => images.saveSettings(draft)
  )
  ipcMain.handle('image:test', () => images.test())

  ipcMain.handle('lsp:list', () => lsp.list())
  ipcMain.handle('lsp:restart', (_event, id: string) => lsp.restart(id))
  ipcMain.handle('lsp:set-enabled', (_event, id: string, enabled: boolean) =>
    lsp.setEnabled(id, enabled)
  )

  ipcMain.handle('terminal:list', (_event, sessionId?: string) => {
    return sessionId ? terminal.listForSession(sessionId) : terminal.list()
  })
  ipcMain.handle(
    'terminal:output',
    (_event, id: string, cursor?: number, sessionId?: string) => {
      return terminal.output(id, cursor ?? 0, sessionId)
    }
  )
  ipcMain.handle(
    'terminal:terminate',
    (_event, id: string, sessionId?: string) => {
      return terminal.terminate(id, sessionId)
    }
  )

  ipcMain.handle('computer:status', (_event, sessionId: string) =>
    computer.status(sessionId)
  )
  ipcMain.handle('computer:install', () => computer.installHyperV())
  ipcMain.handle('computer:choose-iso', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择 Windows 10/11 安装镜像',
      defaultPath: services.getIsoDir(),
      properties: ['openFile'],
      filters: [{ name: 'Windows ISO', extensions: ['iso'] }]
    }
    const parent = services.getWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const selected = result.filePaths[0]
    computer.setIso(selected)
    return selected
  })
  ipcMain.handle('computer:create-vm', () => computer.createVm())
  ipcMain.handle(
    'computer:configure-bridge',
    (_event, sessionId: string, vmAdminUser: string, vmAdminPassword: string) =>
      computer.configureBridge(sessionId, vmAdminUser, vmAdminPassword)
  )
  ipcMain.handle('computer:start', (_event, sessionId: string) => computer.start(sessionId))
  ipcMain.handle('computer:restart', (_event, sessionId: string) =>
    computer.restart(sessionId)
  )
  ipcMain.handle('computer:save', (_event, sessionId: string) => computer.save(sessionId))
  ipcMain.handle('computer:restore-snapshot', (_event, sessionId: string) =>
    computer.restoreSnapshot(sessionId)
  )
  ipcMain.handle('computer:shutdown', (_event, sessionId: string) =>
    computer.shutdown(sessionId)
  )
  ipcMain.handle('computer:frame', (_event, sessionId: string) =>
    computer.frame(sessionId)
  )
  ipcMain.handle(
    'computer:observe',
    (_event, sessionId: string, input?: ComputerObserveInput) =>
      computer.observe(sessionId, input)
  )
  ipcMain.handle(
    'computer:input',
    (_event, sessionId: string, action: ComputerAction) =>
      computer.manualInput(sessionId, action)
  )
  ipcMain.handle(
    'computer:zoom',
    (
      _event,
      sessionId: string,
      input: {
        snapshotId: string
        x1: number
        y1: number
        x2: number
        y2: number
        tile?: boolean
      }
    ) => computer.zoom(sessionId, input)
  )
  ipcMain.handle(
    'computer:regions',
    (_event, sessionId: string, snapshotId: string) =>
      computer.regions(sessionId, snapshotId)
  )
  ipcMain.handle(
    'computer:note',
    (
      _event,
      sessionId: string,
      input: { action: 'get' | 'set' | 'clear'; text?: string }
    ) => computer.note(sessionId, input)
  )
  ipcMain.handle(
    'computer:set-manual-takeover',
    async (_event, sessionId: string, active: boolean) => {
      if (active) await agent.revokeComputerGrantsForSession(sessionId)
      return computer.setManualTakeover(sessionId, active)
    }
  )
  ipcMain.handle('computer:resume', (_event, sessionId: string) =>
    computer.clearEmergency(sessionId)
  )
  ipcMain.handle('computer:emergency-stop', async () => {
    agent.stopAll()
    return computer.emergencyStop()
  })

  ipcMain.handle('video:settings-get', () => video.manager.getSettings())
  ipcMain.handle(
    'video:settings-save',
    (_event, settings: VideoServiceSettings) => video.manager.saveSettings(settings)
  )
  ipcMain.handle('video:voices', () => video.client.listVoices())
  ipcMain.handle('video:workflows', () => video.client.listWorkflows())
  ipcMain.handle('video:status', () => video.manager.status())
  ipcMain.handle('video:test', () => video.manager.test())
  ipcMain.handle('video:start', () => video.manager.start())
  ipcMain.handle('video:stop', () => video.manager.stop())
  ipcMain.handle('video:open-logs', async () => {
    const logPath = video.manager.logFilePath
    await mkdir(dirname(logPath), { recursive: true })
    await shell.openPath(dirname(logPath))
  })
  ipcMain.handle('video:open-output', async (_event, path: string) => {
    const target = resolve(path)
    const known = db.listVideoJobs(500).some(
      (job) =>
        (job.localOutputPath && resolve(job.localOutputPath) === target) ||
        job.artifacts.some(
          (artifact) =>
            artifact.localPath && resolve(artifact.localPath) === target
        )
    )
    if (!known) throw new Error('只能打开 HuiAgent 已登记的视频产物')
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) throw new Error('成片文件不存在')
    await shell.openPath(path)
  })

  ipcMain.handle('trendlume:settings-get', () => trendlume.getSettings())
  ipcMain.handle(
    'trendlume:settings-save',
    (_event, settings: TrendlumeSettings) => trendlume.saveSettings(settings)
  )
  ipcMain.handle('trendlume:test', (): Promise<TrendlumeStatus> =>
    trendlume.test()
  )
  ipcMain.handle('trendlume:session-tasks', (_event, sessionId: string) =>
    trendlume.listSessionTasks(sessionId)
  )
  ipcMain.handle('trendlume:generation-catalog', () =>
    trendlume.getGenerationCatalog()
  )
  ipcMain.handle('trendlume:list-voices', (_event, providerId?: string) =>
    trendlume.listVoices(providerId)
  )
  ipcMain.handle('trendlume:open-output', async () => {
    const output = trendlume.getSettings().outputWorkspace
    await mkdir(output, { recursive: true })
    await shell.openPath(output)
  })

  video.manager.subscribe((status: VideoServiceStatus) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('video:status', status)
    }
  })
}

export function createChatEmitter(): (event: ChatEvent) => void {
  return broadcastChatEvent
}
