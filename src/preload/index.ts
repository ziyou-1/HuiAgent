import { contextBridge, ipcRenderer } from 'electron'
import type {
  AttachmentImagePreview,
  AgentProfileDraft,
  AgentSettings,
  ApprovalInput,
  ChatEvent,
  ChatDirectToolInput,
  ChatSendInput,
  ClipboardImageInput,
  ComputerActInput,
  ComputerAction,
  ComputerObserveInput,
  ComputerStatus,
  ComputerTarget,
  FeedbackInput,
  FileAttachment,
  GitHubSkillInstallInput,
  HuiApi,
  ImageGenerationSettingsDraft,
  McpServerDraft,
  MemoryDraft,
  PermissionMode,
  ProviderDraft,
  SearchSettingsDraft,
  VideoServiceSettings,
  VideoServiceStatus
} from '@shared/contracts'

const api: HuiApi = {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  providers: {
    list: () => ipcRenderer.invoke('provider:list'),
    save: (draft: ProviderDraft) => ipcRenderer.invoke('provider:save', draft),
    remove: (id: string) => ipcRenderer.invoke('provider:remove', id),
    test: (draft: ProviderDraft) => ipcRenderer.invoke('provider:test', draft),
    setDefault: (id: string) => ipcRenderer.invoke('provider:set-default', id),
    discoverMagpie: () => ipcRenderer.invoke('provider:discover-magpie'),
    importMagpie: (model: string) => ipcRenderer.invoke('provider:import-magpie', model),
    syncMagpie: () => ipcRenderer.invoke('provider:sync-magpie')
  },
  workspace: {
    select: () => ipcRenderer.invoke('workspace:select'),
    choose: () => ipcRenderer.invoke('workspace:choose')
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (settings: AgentSettings) => ipcRenderer.invoke('settings:update', settings)
  },
  sessions: {
    list: () => ipcRenderer.invoke('session:list'),
    create: (agentProfileId?: string | null, workspacePath?: string | null) =>
      ipcRenderer.invoke('session:create', agentProfileId, workspacePath),
    rename: (id: string, title: string) => ipcRenderer.invoke('session:rename', id, title),
    setModel: (id: string, model: string) => ipcRenderer.invoke('session:set-model', id, model),
    setGoal: (id: string, goal: string | null) =>
      ipcRenderer.invoke('session:set-goal', id, goal),
    setPlanMode: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('session:set-plan-mode', id, enabled),
    setPermissionMode: (id: string, mode: PermissionMode) =>
      ipcRenderer.invoke('session:set-permission-mode', id, mode),
    setComputerTarget: (id: string, target: ComputerTarget, confirmation: string) =>
      ipcRenderer.invoke('session:set-computer-target', id, target, confirmation),
    remove: (id: string) => ipcRenderer.invoke('session:remove', id),
    messages: (id: string) => ipcRenderer.invoke('session:messages', id),
    promoteDelegated: (id: string) =>
      ipcRenderer.invoke('session:promote-delegated', id),
    exportZip: (id: string) => ipcRenderer.invoke('session:export-zip', id)
  },
  agents: {
    list: () => ipcRenderer.invoke('agent:list'),
    save: (draft: AgentProfileDraft) => ipcRenderer.invoke('agent:save', draft),
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('agent:set-enabled', id, enabled),
    remove: (id: string) => ipcRenderer.invoke('agent:remove', id),
    tools: () => ipcRenderer.invoke('agent:tools')
  },
  video: {
    getSettings: () => ipcRenderer.invoke('video:settings-get'),
    saveSettings: (settings: VideoServiceSettings) =>
      ipcRenderer.invoke('video:settings-save', settings),
    status: () => ipcRenderer.invoke('video:status'),
    test: () => ipcRenderer.invoke('video:test'),
    start: () => ipcRenderer.invoke('video:start'),
    stop: () => ipcRenderer.invoke('video:stop'),
    openLogs: () => ipcRenderer.invoke('video:open-logs'),
    openOutput: (path: string) => ipcRenderer.invoke('video:open-output', path),
    onStatus: (listener: (status: VideoServiceStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: VideoServiceStatus
      ): void => listener(payload)
      ipcRenderer.on('video:status', wrapped)
      return () => ipcRenderer.removeListener('video:status', wrapped)
    },
    onOpenSession: (listener: (sessionId: string) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        sessionId: string
      ): void => listener(sessionId)
      ipcRenderer.on('video:open-session', wrapped)
      return () => ipcRenderer.removeListener('video:open-session', wrapped)
    }
  },
  chat: {
    send: (input: ChatSendInput) => ipcRenderer.invoke('chat:send', input),
    runTool: (input: ChatDirectToolInput) =>
      ipcRenderer.invoke('chat:run-tool', input),
    compact: (sessionId: string) => ipcRenderer.invoke('chat:compact', sessionId),
    tools: (sessionId: string) => ipcRenderer.invoke('chat:tools', sessionId),
    stop: (runId: string) => ipcRenderer.invoke('chat:stop', runId),
    approve: (input: ApprovalInput) => ipcRenderer.invoke('chat:approve', input),
    revokeComputerGrant: (runId: string) =>
      ipcRenderer.invoke('chat:revoke-computer-grant', runId),
    onEvent: (listener: (event: ChatEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: ChatEvent): void => listener(payload)
      ipcRenderer.on('chat:event', wrapped)
      return () => ipcRenderer.removeListener('chat:event', wrapped)
    }
  },
  memory: {
    list: () => ipcRenderer.invoke('memory:list'),
    search: (query: string, limit?: number) => ipcRenderer.invoke('memory:search', query, limit),
    save: (draft: MemoryDraft) => ipcRenderer.invoke('memory:save', draft),
    remove: (id: string) => ipcRenderer.invoke('memory:remove', id)
  },
  feedback: {
    save: (input: FeedbackInput) => ipcRenderer.invoke('feedback:save', input)
  },
  files: {
    pick: (sessionId: string | null) => ipcRenderer.invoke('files:pick', sessionId),
    ingestClipboardImage: (input: ClipboardImageInput) =>
      ipcRenderer.invoke('files:ingest-clipboard-image', input),
    imagePreview: (
      attachment: FileAttachment,
      maxDimension?: number
    ): Promise<AttachmentImagePreview> =>
      ipcRenderer.invoke('files:image-preview', attachment, maxDimension),
    referenceWorkspaceFile: (sessionId: string, relativePath: string) =>
      ipcRenderer.invoke('files:reference-workspace-file', sessionId, relativePath),
    search: (sessionId: string, query: string) =>
      ipcRenderer.invoke('files:search', sessionId, query),
    discardStaged: (id: string) =>
      ipcRenderer.invoke('files:discard-staged', id)
  },
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list'),
    save: (draft: McpServerDraft) => ipcRenderer.invoke('mcp:save', draft),
    remove: (id: string) => ipcRenderer.invoke('mcp:remove', id),
    test: (draft: McpServerDraft) => ipcRenderer.invoke('mcp:test', draft),
    restart: (id: string) => ipcRenderer.invoke('mcp:restart', id),
    tools: (id: string) => ipcRenderer.invoke('mcp:tools', id)
  },
  plugins: {
    list: () => ipcRenderer.invoke('plugin:list'),
    install: (spec: string) => ipcRenderer.invoke('plugin:install', spec),
    installFromDirectory: () => ipcRenderer.invoke('plugin:install-from-directory'),
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('plugin:set-enabled', id, enabled),
    reload: (id: string) => ipcRenderer.invoke('plugin:reload', id),
    remove: (id: string) => ipcRenderer.invoke('plugin:remove', id),
    openFolder: () => ipcRenderer.invoke('plugin:open-folder')
  },
  skills: {
    list: () => ipcRenderer.invoke('skill:list'),
    installFromDirectory: () =>
      ipcRenderer.invoke('skill:install-from-directory'),
    installFromGitHub: (input: GitHubSkillInstallInput) =>
      ipcRenderer.invoke('skill:install-from-github', input),
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('skill:set-enabled', id, enabled),
    reload: (id: string) => ipcRenderer.invoke('skill:reload', id),
    remove: (id: string) => ipcRenderer.invoke('skill:remove', id),
    openFolder: () => ipcRenderer.invoke('skill:open-folder')
  },
  capabilities: {
    list: () => ipcRenderer.invoke('capability:list'),
    install: (id: string) => ipcRenderer.invoke('capability:install', id),
    repair: (id: string) => ipcRenderer.invoke('capability:repair', id),
    remove: (id: string) => ipcRenderer.invoke('capability:remove', id),
    openFolder: () => ipcRenderer.invoke('capability:open-folder')
  },
  web: {
    getSettings: () => ipcRenderer.invoke('web:settings-get'),
    saveSettings: (draft: SearchSettingsDraft) =>
      ipcRenderer.invoke('web:settings-save', draft),
    test: () => ipcRenderer.invoke('web:test')
  },
  images: {
    getSettings: () => ipcRenderer.invoke('image:settings-get'),
    saveSettings: (draft: ImageGenerationSettingsDraft) =>
      ipcRenderer.invoke('image:settings-save', draft),
    test: () => ipcRenderer.invoke('image:test')
  },
  lsp: {
    list: () => ipcRenderer.invoke('lsp:list'),
    restart: (id: string) => ipcRenderer.invoke('lsp:restart', id),
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('lsp:set-enabled', id, enabled)
  },
  terminals: {
    list: () => ipcRenderer.invoke('terminal:list'),
    output: (id: string, cursor?: number) =>
      ipcRenderer.invoke('terminal:output', id, cursor),
    terminate: (id: string) => ipcRenderer.invoke('terminal:terminate', id)
  },
  computer: {
    status: (sessionId: string) => ipcRenderer.invoke('computer:status', sessionId),
    install: () => ipcRenderer.invoke('computer:install'),
    chooseIso: () => ipcRenderer.invoke('computer:choose-iso'),
    createVm: () => ipcRenderer.invoke('computer:create-vm'),
    configureBridge: (sessionId: string, vmAdminUser: string, vmAdminPassword: string) =>
      ipcRenderer.invoke(
        'computer:configure-bridge',
        sessionId,
        vmAdminUser,
        vmAdminPassword
      ),
    start: (sessionId: string) => ipcRenderer.invoke('computer:start', sessionId),
    restart: (sessionId: string) => ipcRenderer.invoke('computer:restart', sessionId),
    save: (sessionId: string) => ipcRenderer.invoke('computer:save', sessionId),
    restoreSnapshot: (sessionId: string) =>
      ipcRenderer.invoke('computer:restore-snapshot', sessionId),
    shutdown: (sessionId: string) => ipcRenderer.invoke('computer:shutdown', sessionId),
    frame: (sessionId: string) => ipcRenderer.invoke('computer:frame', sessionId),
    observe: (sessionId: string, input?: ComputerObserveInput) =>
      ipcRenderer.invoke('computer:observe', sessionId, input),
    act: (sessionId: string, input: ComputerActInput) =>
      ipcRenderer.invoke('computer:act', sessionId, input),
    input: (sessionId: string, action: ComputerAction) =>
      ipcRenderer.invoke('computer:input', sessionId, action),
    zoom: (
      sessionId: string,
      input: {
        snapshotId: string
        x1: number
        y1: number
        x2: number
        y2: number
        tile?: boolean
      }
    ) => ipcRenderer.invoke('computer:zoom', sessionId, input),
    regions: (sessionId: string, snapshotId: string) =>
      ipcRenderer.invoke('computer:regions', sessionId, snapshotId),
    note: (
      sessionId: string,
      input: { action: 'get' | 'set' | 'clear'; text?: string }
    ) => ipcRenderer.invoke('computer:note', sessionId, input),
    setManualTakeover: (sessionId: string, active: boolean) =>
      ipcRenderer.invoke('computer:set-manual-takeover', sessionId, active),
    resume: (sessionId: string) => ipcRenderer.invoke('computer:resume', sessionId),
    emergencyStop: () => ipcRenderer.invoke('computer:emergency-stop'),
    onStatus: (listener: (status: ComputerStatus) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: ComputerStatus): void =>
        listener(payload)
      ipcRenderer.on('computer:status', wrapped)
      return () => ipcRenderer.removeListener('computer:status', wrapped)
    }
  },
  app: {
    openDataDir: () => ipcRenderer.invoke('app:open-data-dir'),
    openLogsDir: () => ipcRenderer.invoke('app:open-logs-dir'),
    openExternal: (url: string) => ipcRenderer.invoke('app:open-external', url)
  }
}

contextBridge.exposeInMainWorld('hui', api)
