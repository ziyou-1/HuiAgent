export type ToolSource =
  | 'local'
  | 'memory'
  | 'mcp'
  | 'computer'
  | 'agent'
  | 'plugin'
  | 'skill'
  | 'browser'
  | 'web'
  | 'lsp'
  | 'office'
  | 'image'
  | 'terminal'
  | 'git'
  | 'video'
  | 'trendlume'

export const CUT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const
export type CutRatio = (typeof CUT_RATIOS)[number]

export const CUT_VARIANTS = ['horizontal', 'vertical', 'square'] as const
export type CutVariant = (typeof CUT_VARIANTS)[number]

export type CutSubtitleLanguage = 'source' | 'target' | 'bilingual'
export type CutDubbingLanguage = 'source' | 'target'
export type CutSubtitlePosition = 'top' | 'bottom'

/**
 * CutAgent 在 HuiAgent 中可选择的常用成片配置。
 * 这些字段会作为 cut_plan_production / cut_plan_rework 的默认 outputProfile，
 * 模型在单次工具调用里显式填写的字段优先。
 */
export interface CutOutputProfileSettings {
  ratio: CutRatio
  variants: CutVariant[]
  subtitles: boolean
  subtitleLanguage: CutSubtitleLanguage
  subtitlePosition: CutSubtitlePosition
  subtitleFontScale: number
  subtitleOutline: number
  subtitlePrimaryColor: string
  subtitleOutlineColor: string
  /** 关键词高亮颜色；只在 subtitleHighlightKeywords 非空时生效 */
  subtitleHighlightColor: string
  /** 需要以高亮颜色强调的字幕关键词；空数组表示不高亮 */
  subtitleHighlightKeywords: string[]
  generateVoice: boolean
  dubbingLanguage: CutDubbingLanguage
  targetLanguage: string
  voice: string
  voiceSpeed: number
  videoSpeed: number
  /**
   * Autovideo 的视频工作流（id 或名称）。
   * 空字符串表示跟随 Autovideo「Mac · ComfyUI 设置」里的默认生视频工作流。
   * 只在需要 AI 生成画面时生效；模型名不等于工作流名，不能填 qwen5b 这类猜测值。
   */
  videoWorkflowId: string
}

export function createDefaultCutOutputProfile(): CutOutputProfileSettings {
  return {
    ratio: '16:9',
    variants: [],
    subtitles: true,
    subtitleLanguage: 'source',
    subtitlePosition: 'bottom',
    subtitleFontScale: 1,
    subtitleOutline: 2,
    subtitlePrimaryColor: '#FFFFFF',
    subtitleOutlineColor: '#101010',
    subtitleHighlightColor: '#FFD84D',
    subtitleHighlightKeywords: [],
    generateVoice: true,
    dubbingLanguage: 'source',
    targetLanguage: 'en',
    voice: 'default',
    voiceSpeed: 1,
    videoSpeed: 1,
    videoWorkflowId: ''
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function booleanSetting(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function numberSetting(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
}

function colorSetting(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
    ? value.toUpperCase()
    : fallback
}

function keywordSettings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [
    ...new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 40))
        .filter(Boolean)
    )
  ].slice(0, 20)
}

export function normalizeCutOutputProfile(
  value: unknown
): CutOutputProfileSettings {
  const defaults = createDefaultCutOutputProfile()
  const raw = recordOf(value)
  const ratio = CUT_RATIOS.includes(raw.ratio as CutRatio)
    ? (raw.ratio as CutRatio)
    : defaults.ratio
  const duplicateVariant =
    ratio === '16:9' ? 'horizontal' : ratio === '9:16' ? 'vertical' : ratio === '1:1' ? 'square' : null
  const requestedVariants = Array.isArray(raw.variants) ? raw.variants : []
  const variants = requestedVariants.length
    ? CUT_VARIANTS.filter(
        (variant) =>
          requestedVariants.includes(variant) && variant !== duplicateVariant
      )
    : []
  return {
    ratio,
    variants,
    subtitles: booleanSetting(raw.subtitles, defaults.subtitles),
    subtitleLanguage:
      raw.subtitleLanguage === 'source' ||
      raw.subtitleLanguage === 'target' ||
      raw.subtitleLanguage === 'bilingual'
        ? raw.subtitleLanguage
        : defaults.subtitleLanguage,
    subtitlePosition:
      raw.subtitlePosition === 'top' || raw.subtitlePosition === 'bottom'
        ? raw.subtitlePosition
        : defaults.subtitlePosition,
    subtitleFontScale: numberSetting(
      raw.subtitleFontScale,
      defaults.subtitleFontScale,
      0.6,
      1.8
    ),
    subtitleOutline: numberSetting(
      raw.subtitleOutline,
      defaults.subtitleOutline,
      0,
      8
    ),
    subtitlePrimaryColor: colorSetting(
      raw.subtitlePrimaryColor,
      defaults.subtitlePrimaryColor
    ),
    subtitleOutlineColor: colorSetting(
      raw.subtitleOutlineColor,
      defaults.subtitleOutlineColor
    ),
    subtitleHighlightColor: colorSetting(
      raw.subtitleHighlightColor,
      defaults.subtitleHighlightColor
    ),
    subtitleHighlightKeywords: keywordSettings(raw.subtitleHighlightKeywords),
    generateVoice: booleanSetting(raw.generateVoice, defaults.generateVoice),
    dubbingLanguage:
      raw.dubbingLanguage === 'source' || raw.dubbingLanguage === 'target'
        ? raw.dubbingLanguage
        : defaults.dubbingLanguage,
    targetLanguage:
      typeof raw.targetLanguage === 'string' && raw.targetLanguage.trim()
        ? raw.targetLanguage.trim().slice(0, 32)
        : defaults.targetLanguage,
    voice:
      typeof raw.voice === 'string' && raw.voice.trim()
        ? raw.voice.trim().slice(0, 200)
        : defaults.voice,
    voiceSpeed: numberSetting(
      raw.voiceSpeed,
      defaults.voiceSpeed,
      0.5,
      2
    ),
    videoSpeed: numberSetting(
      raw.videoSpeed,
      defaults.videoSpeed,
      0.5,
      2
    ),
    videoWorkflowId:
      typeof raw.videoWorkflowId === 'string'
        ? raw.videoWorkflowId.trim().slice(0, 120)
        : defaults.videoWorkflowId
  }
}

export type ToolStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'denied'
  | 'error'
  | 'cancelled'

export interface TextPart {
  type: 'text'
  text: string
}

export interface ToolAttachment {
  type: 'screenshot' | 'image'
  mimeType: 'image/jpeg' | 'image/png'
  data: string
  width: number
  height: number
}

export interface UserQuestionOption {
  label: string
  description?: string
}

export interface UserQuestion {
  question: string
  header?: string
  options?: UserQuestionOption[]
  allowOther?: boolean
}

export interface ToolPart {
  type: 'tool'
  toolCallId: string
  toolName: string
  displayName: string
  source: ToolSource
  risk: 'read' | 'write' | 'execute' | 'network'
  input: unknown
  summary?: string
  target?: ComputerTarget
  approvalScope?: 'task'
  approvalRisk?: RiskClass
  awaitingApproval?: boolean
  awaitingQuestion?: UserQuestion
  delegation?: DelegationRef
  videoJob?: VideoJobView
  status: ToolStatus
  output?: string
  error?: string
  attachments?: ToolAttachment[]
}

export type AttachmentKind = 'text' | 'image' | 'document' | 'video' | 'audio'

export interface FileAttachment {
  id: string
  name: string
  mimeType: string
  size: number
  kind: AttachmentKind
  storageKey: string
  text?: string
  width?: number
  height?: number
}

export interface ClipboardImageInput {
  name?: string
  mimeType: string
  bytes: Uint8Array
}

export interface ClipboardFileInput {
  name?: string
  mimeType: string
  bytes: Uint8Array
}

export interface AttachmentImagePreview {
  data: string
  mimeType: 'image/png'
  width: number
  height: number
}

export interface AttachmentPart {
  type: 'attachment'
  attachment: FileAttachment
}

export interface DelegationRef {
  agentProfileId: string
  agentName: string
  childSessionId: string
  childRunId: string
}

export type MessagePart = TextPart | ToolPart | AttachmentPart

export interface ChatMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  parts: MessagePart[]
  createdAt: string
}

export interface Session {
  id: string
  title: string
  summary: string
  summaryCursor: number
  model: string | null
  reasoningEffort: ReasoningEffort | null
  workspacePath: string | null
  videoProfile: CutOutputProfileSettings | null
  trendlumeProfile: TrendlumeGenerationProfile | null
  permissionMode: PermissionMode
  goal: string | null
  planMode: boolean
  computerTarget: ComputerTarget
  agentProfileId: string | null
  parentSessionId: string | null
  parentRunId: string | null
  delegationToolCallId: string | null
  kind: SessionKind
  runStatus: SessionRunStatus
  runError: string | null
  runStep: number
  runStartedAt: string | null
  runFinishedAt: string | null
  pinnedAt: string | null
  unread: boolean
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type SessionKind = 'root' | 'standalone' | 'delegated'
export type SessionRunStatus =
  | 'idle'
  | 'running'
  | 'completed'
  | 'error'
  | 'cancelled'
  | 'interrupted'
export type PermissionMode = 'ask' | 'auto' | 'full'

export interface AgentProfile {
  id: string
  name: string
  description: string
  systemPrompt: string
  providerId: string
  model: string
  workspacePath: string | null
  videoProfile: CutOutputProfileSettings | null
  allowedTools: string[]
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface AgentProfileDraft {
  id?: string
  name: string
  description: string
  systemPrompt: string
  providerId: string
  model: string
  workspacePath?: string | null
  videoProfile?: CutOutputProfileSettings | null
  allowedTools: string[]
  enabled: boolean
}

export interface CutVoice {
  id: string
  name: string
  language: string
  gender: string
}

export interface CutSpeechCatalog {
  mode: string
  label: string
  voices: CutVoice[]
}

/** Autovideo 里已导入的 ComfyUI 工作流，供剪辑配置下拉框使用。 */
export interface CutWorkflowOption {
  id: string
  name: string
  capability: 'image' | 'video'
  /** 工作流加载的主模型文件；老版本 Autovideo 可能为空 */
  model: string
}

export interface CutWorkflowCatalog {
  label: string
  workflows: CutWorkflowOption[]
  /** Autovideo Mac 设置里的默认生视频工作流 id */
  defaultVideoWorkflowId: string
}

export type VideoServicePhase =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'

export interface VideoServiceSettings {
  projectRoot: string
  remotionProjectRoot?: string
  baseUrl: string
  autoStart: boolean
  idleStopMinutes: number
  startMode: 'electron-node' | 'system-node'
}

export interface VideoServiceStatus {
  phase: VideoServicePhase
  managed: boolean
  running: boolean
  ready: boolean
  baseUrl: string
  projectRoot: string
  pid: number | null
  activeJobs: number
  lastError: string | null
  logPath: string
}

export interface TrendlumeSettings {
  baseUrl: string
  uiUrl: string
  projectRoot: string
  outputWorkspace: string
  requestTimeoutMs: number
}

export interface TrendlumeStatus {
  ready: boolean
  baseUrl: string
  app: string | null
  version: string | null
  message: string
}

export const TRENDLUME_ASPECT_RATIOS = ['9:16', '16:9', '1:1'] as const
export type TrendlumeAspectRatio = (typeof TRENDLUME_ASPECT_RATIOS)[number]

export const TRENDLUME_CONTENT_MODES = [
  'generated_image',
  'generated_video',
  'online_asset'
] as const
export type TrendlumeContentMode =
  (typeof TRENDLUME_CONTENT_MODES)[number]

export const TRENDLUME_STYLE_PRESETS = [
  {
    value: 'stick_figure',
    label: '简约火柴人',
    description: '黑白线条与纯白留白，适合概念拆解和流程说明'
  },
  {
    value: 'minimalist_line_art',
    label: '简笔画插画',
    description: '流畅手绘轮廓与少量色彩，适合知识卡点和日常解释'
  },
  {
    value: 'chinese_ink',
    label: '中国水墨国潮',
    description: '水墨笔触与东方留白，适合历史文化和情绪叙事'
  },
  {
    value: 'cinematic_real',
    label: '电影写实摄影',
    description: '真实材质、浅景深与戏剧光影，适合人物、产品和纪实画面'
  },
  {
    value: 'animation',
    label: '现代动画',
    description: '现代2D动画电影质感、赛璐璐厚涂、色彩鲜明；明确排除火柴人和简笔画'
  },
  {
    value: 'custom',
    label: '自定义风格',
    description: '手动指定风格、光线、材质和构图'
  }
] as const
export type TrendlumeStylePreset =
  | (typeof TRENDLUME_STYLE_PRESETS)[number]['value']
  | ''

export interface TrendlumeGenerationProfile {
  aspectRatio: TrendlumeAspectRatio
  contentMode: TrendlumeContentMode
  stylePreset: TrendlumeStylePreset
  promptPrefix: string
  llmProviderId: string
  searchProviderId: string
  ttsProviderId: string
  imageProviderId: string
  videoProviderId: string
  materialProviderId: string
  voiceId: string
  speed: number
  imageWorkflowId: string
  videoWorkflowId: string
  subtitleHighlightColor: string
  subtitleHighlightKeywords: string[]
}

export function createDefaultTrendlumeGenerationProfile(): TrendlumeGenerationProfile {
  return {
    aspectRatio: '9:16',
    contentMode: 'generated_image',
    stylePreset: '',
    promptPrefix: '',
    llmProviderId: '',
    searchProviderId: '',
    ttsProviderId: '',
    imageProviderId: '',
    videoProviderId: '',
    materialProviderId: '',
    voiceId: '',
    speed: 1,
    imageWorkflowId: '',
    videoWorkflowId: '',
    subtitleHighlightColor: '#FFD84D',
    subtitleHighlightKeywords: []
  }
}

function cleanSettingId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function normalizeTrendlumeGenerationProfile(
  value: unknown
): TrendlumeGenerationProfile {
  const defaults = createDefaultTrendlumeGenerationProfile()
  const raw = recordOf(value)
  const stylePreset = cleanSettingId(raw.stylePreset)
  return {
    aspectRatio: TRENDLUME_ASPECT_RATIOS.includes(
      raw.aspectRatio as TrendlumeAspectRatio
    )
      ? (raw.aspectRatio as TrendlumeAspectRatio)
      : defaults.aspectRatio,
    contentMode: TRENDLUME_CONTENT_MODES.includes(
      raw.contentMode as TrendlumeContentMode
    )
      ? (raw.contentMode as TrendlumeContentMode)
      : defaults.contentMode,
    stylePreset: TRENDLUME_STYLE_PRESETS.some(
      (preset) => preset.value === stylePreset
    )
      ? (stylePreset as TrendlumeStylePreset)
      : defaults.stylePreset,
    promptPrefix: cleanSettingId(raw.promptPrefix).slice(0, 500),
    llmProviderId: cleanSettingId(raw.llmProviderId),
    searchProviderId: cleanSettingId(raw.searchProviderId),
    ttsProviderId: cleanSettingId(raw.ttsProviderId),
    imageProviderId: cleanSettingId(raw.imageProviderId),
    videoProviderId: cleanSettingId(raw.videoProviderId),
    materialProviderId: cleanSettingId(raw.materialProviderId),
    voiceId: cleanSettingId(raw.voiceId),
    speed: numberSetting(raw.speed, defaults.speed, 0.5, 2),
    imageWorkflowId: cleanSettingId(raw.imageWorkflowId),
    videoWorkflowId: cleanSettingId(raw.videoWorkflowId),
    subtitleHighlightColor: colorSetting(
      raw.subtitleHighlightColor,
      defaults.subtitleHighlightColor
    ),
    subtitleHighlightKeywords: keywordSettings(raw.subtitleHighlightKeywords)
  }
}

export interface TrendlumeProviderOption {
  id: string
  providerType: string
  providerName: string
  displayName: string
  enabled: boolean
  isDefault: boolean
  defaultVoice: string | null
  defaultWorkflow: string | null
}

export interface TrendlumeWorkflowOption {
  id: string
  name: string
  type: string
}

export interface TrendlumeVoiceOption {
  id: string
  name: string
  gender: string
  language: string
  locale: string
}

export interface TrendlumeGenerationCatalog {
  providers: TrendlumeProviderOption[]
  workflows: TrendlumeWorkflowOption[]
  defaults: TrendlumeGenerationProfile
  warnings: string[]
}

export interface TrendlumeSessionTask {
  id: string
  sessionId: string
  projectId: string
  taskId: string
  title: string
  mode: string
  editorialStatus: string
  productionStatus: string
  latestJobStatus: string | null
  latestJobProgress: number | null
  updatedAt: string
  url: string
}

export interface VideoArtifactView {
  id: string
  variant: string
  storageKey: string
  url: string
  localPath: string
  durationMs: number | null
  bytes: number
  width: number | null
  height: number | null
}

export type VideoJobStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'RUNNING'
  | 'RETRYING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELED'
  | 'TIMEOUT'
  | 'UNKNOWN'

export interface VideoJobView {
  id: string
  autovideoJobId: string
  sessionId: string
  toolCallId: string | null
  title: string
  status: VideoJobStatus
  progress: number
  error: string | null
  artifacts: VideoArtifactView[]
  localOutputPath: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export interface AgentToolOption {
  key: string
  name: string
  displayName: string
  description: string
  source: ToolSource
  inputSchema: Record<string, unknown>
}

export interface ProviderProfile {
  id: string
  name: string
  baseUrl: string
  model: string
  models: ProviderModelOption[]
  apiKeyConfigured: boolean
  isDefault: boolean
  createdAt: string
  updatedAt: string
}

export interface ProviderDraft {
  id?: string
  name: string
  baseUrl: string
  model: string
  apiKey?: string
  isDefault?: boolean
  models?: ProviderModelOption[]
}

export interface ProviderModelOption {
  id: string
  name: string
  owner: string
  maxOutputTokens?: number
  reasoning?: boolean
}

export interface MagpieDiscovery {
  available: boolean
  baseUrl: string | null
  models: ProviderModelOption[]
  recommendedModel: string | null
  message: string
}

export interface MemoryRecord {
  id: string
  scope: 'global' | 'workspace'
  workspacePath: string | null
  key: string
  content: string
  sourceSessionId: string | null
  ownerAgentId: string | null
  createdAt: string
  updatedAt: string
}

export interface MemoryDraft {
  id?: string
  scope: 'global' | 'workspace'
  workspacePath?: string | null
  key: string
  content: string
  sourceSessionId?: string | null
  ownerAgentId?: string | null
}

export type McpTransport = 'stdio' | 'http'
export type McpStatus = 'disabled' | 'connecting' | 'connected' | 'error'

export interface McpToolInfo {
  name: string
  displayName: string
  description?: string
}

export interface McpServer {
  id: string
  name: string
  transport: McpTransport
  enabled: boolean
  command: string | null
  args: string[]
  cwd: string | null
  url: string | null
  hasSecrets: boolean
  status: McpStatus
  lastError: string | null
  tools: McpToolInfo[]
  createdAt: string
  updatedAt: string
}

export interface McpServerDraft {
  id?: string
  name: string
  transport: McpTransport
  enabled: boolean
  command?: string
  args?: string[]
  cwd?: string
  envText?: string
  url?: string
  headersText?: string
}

export type PluginSource = 'directory' | 'registry'
export type PluginStatus = 'disabled' | 'loading' | 'ready' | 'error'
export type PluginFormat = 'huiagent' | 'dsh'

export interface PluginToolInfo {
  name: string
  displayName: string
  description?: string
}

export interface PluginInfo {
  id: string
  packageName: string
  name: string
  version: string
  description: string
  source: PluginSource
  spec: string
  format: PluginFormat
  enabled: boolean
  status: PluginStatus
  lastError: string | null
  tools: PluginToolInfo[]
  promptSections: string[]
  createdAt: string
  updatedAt: string
}

export type SkillSource = 'directory' | 'github'
export type SkillStatus = 'disabled' | 'ready' | 'error'

export interface SkillInfo {
  id: string
  name: string
  description: string
  source: SkillSource
  spec: string
  enabled: boolean
  status: SkillStatus
  lastError: string | null
  references: number
  assets: number
  scripts: string[]
  createdAt: string
  updatedAt: string
}

export interface GitHubSkillInstallInput {
  repo: string
  ref?: string
  subdir?: string
}

export type CapabilityPackStatus =
  | 'bundled'
  | 'not-installed'
  | 'installing'
  | 'ready'
  | 'error'

export interface CapabilityPackInfo {
  id: string
  name: string
  description: string
  kind: 'bundled' | 'runtime'
  status: CapabilityPackStatus
  version: string
  installed: boolean
  requirements: string[]
  lastError: string | null
  updatedAt: string | null
}

export type WebSearchProvider =
  | 'duckduckgo'
  | 'searxng'
  | 'brave'
  | 'tavily'

export interface SearchSettings {
  provider: WebSearchProvider
  searxngUrl: string
  hasBraveKey: boolean
  hasTavilyKey: boolean
  allowPrivateNetwork: boolean
}

export interface SearchSettingsDraft {
  provider: WebSearchProvider
  searxngUrl: string
  braveApiKey?: string
  tavilyApiKey?: string
  allowPrivateNetwork: boolean
}

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
}

export interface ImageGenerationSettings {
  baseUrl: string
  model: string
  defaultSize: string
  apiKeyConfigured: boolean
}

export interface ImageGenerationSettingsDraft {
  baseUrl: string
  model: string
  defaultSize: string
  apiKey?: string
}

export type LspServerStatus =
  | 'bundled'
  | 'not-installed'
  | 'ready'
  | 'error'
  | 'installing'

export interface LspServerInfo {
  id: string
  name: string
  languageId: string
  extensions: string[]
  command: string
  args: string[]
  enabled: boolean
  status: LspServerStatus
  lastError: string | null
  bundled: boolean
}

export type TerminalMode = 'pty' | 'pipe'
export type TerminalStatus = 'running' | 'exited' | 'terminated' | 'interrupted'

export interface TerminalSessionInfo {
  id: string
  name: string
  mode: TerminalMode
  status: TerminalStatus
  cwd: string
  pid: number
  shell: string
  createdAt: string
  lastOutputAt: string | null
  exitCode: number | null
}

export interface AgentSettings {
  systemPrompt: string
  workspacePath: string | null
}

export type ComputerTarget = 'agent' | 'host'

export type ComputerSnapshotScope = 'window' | 'screen'

export type ComputerCoordinateSpace =
  | 'windowScreenshot'
  | 'desktopPhysical'

export type ComputerVerificationState = 'pass' | 'fail' | 'unknown'

export type RiskClass = 'safe' | 'submit' | 'unknown'

export interface ComputerCaptureQuality {
  ok: boolean
  method: 'wgc' | 'dxgi' | 'print-window' | 'unknown'
  width: number
  height: number
  blackFrame: boolean
  uniform: boolean
  retry: boolean
  detail: string
}

export interface ComputerZoom {
  zoomId: string
  snapshotId: string
  windowId: string
  region: {
    x: number
    y: number
    width: number
    height: number
  }
  width: number
  height: number
  screenshot: ToolAttachment
}

export interface ComputerRegion {
  kind: 'text' | 'icon'
  text: string
  confidence: number
  bounds: {
    x: number
    y: number
    width: number
    height: number
  }
}

export interface ComputerNote {
  text: string
  updatedAt: string | null
}

export interface ComputerExpectation {
  activeWindowContains?: string
  textContains?: string
  elementPresent?: {
    role?: string
    name?: string
  }
  elementGone?: {
    role?: string
    name?: string
  }
  valueContains?: {
    name: string
    value: string
  }
}

export interface ComputerExpectationResult {
  expectation: ComputerExpectation
  state: ComputerVerificationState
  confidence: number
  detail: string
}

export interface ComputerRisk {
  risk: RiskClass
  reasons: string[]
}

export type ComputerPhase =
  | 'unsupported'
  | 'hyperv-missing'
  | 'reboot-required'
  | 'vm-missing'
  | 'vm-stopped'
  | 'bridge-offline'
  | 'ready'
  | 'error'

export interface ComputerElement {
  elementId: string
  role: string
  name: string
  value: string
  automationId: string
  className: string
  patterns: string[]
  enabled: boolean
  offscreen: boolean
  focused: boolean
  bounds: {
    x: number
    y: number
    width: number
    height: number
  }
}

export interface ComputerWindow {
  windowId: string
  title: string
  className: string
  processId: number
  processName: string
  isForeground: boolean
  isVisible: boolean
  bounds: {
    x: number
    y: number
    width: number
    height: number
  }
}

export interface ComputerVerification {
  beforeWindow: string
  afterWindow: string
  windowChanged: boolean
  uiChanged: boolean
  needsObservation: boolean
  detail: string
  state?: ComputerVerificationState
  expectations?: ComputerExpectationResult[]
}

export interface ComputerObservation {
  target: ComputerTarget
  snapshotId: string
  captureId?: string
  scope: ComputerSnapshotScope
  capturedAt: string
  coordinateSpace?: ComputerCoordinateSpace
  width: number
  height: number
  captureQuality?: ComputerCaptureQuality
  notes?: string
  activeWindow: string
  window: ComputerWindow | null
  windows: ComputerWindow[]
  elementCount: number
  elementsTruncated: boolean
  elements: ComputerElement[]
  actionResults?: string[]
  verification?: ComputerVerification
  screenshot: ToolAttachment
}

export type ComputerAction =
  | {
      type: 'launch'
      path: string
      args?: string[]
      waitForWindow?: string
      timeoutMs?: number
    }
  | {
      type: 'focus'
      elementId?: string
      title?: string
      windowId?: string
    }
  | {
      type: 'bring_to_front'
      title?: string
      windowId?: string
    }
  | {
      type: 'click'
      elementId?: string
      x?: number
      y?: number
      targetLabel?: string
      button?: 'left' | 'right' | 'middle'
      clickCount?: number
    }
  | {
      type: 'move'
      x: number
      y: number
    }
  | {
      type: 'type'
      text: string
      method?: 'auto' | 'uia' | 'clipboard' | 'sendinput'
      elementId?: string
    }
  | {
      type: 'key'
      key: string
      modifiers?: Array<'ctrl' | 'alt' | 'shift' | 'win'>
    }
  | {
      type: 'scroll'
      amount: number
      x?: number
      y?: number
      direction?: 'vertical' | 'horizontal'
    }
  | {
      type: 'drag'
      fromX: number
      fromY: number
      toX: number
      toY: number
      button?: 'left' | 'right' | 'middle'
    }
  | {
      type: 'wait'
      ms: number
    }
  | {
      type: 'wait_for_window'
      title: string
      timeoutMs?: number
    }
  | {
      type: 'open_url'
      url: string
    }
  | {
      type: 'read_clipboard'
    }
  | {
      type: 'write_clipboard'
      text: string
    }
  | {
      type: 'window'
      action: 'close' | 'minimize' | 'maximize' | 'restore'
    }

export interface ComputerActInput {
  snapshotId?: string
  zoomId?: string
  actions: ComputerAction[]
  expect?: ComputerExpectation[]
  intent?: 'normal' | 'submit'
}

export interface ComputerObserveInput {
  scope?: ComputerSnapshotScope
  windowTitle?: string
  windowId?: string
  includeElements?: boolean
  nativeResolution?: boolean
}

export interface ComputerFrame {
  target: ComputerTarget
  capturedAt: string
  width: number
  height: number
  mimeType: 'image/jpeg' | 'image/png'
  data: string
}

export interface ComputerStatus {
  phase: ComputerPhase
  target: ComputerTarget
  dataRoot: string
  vmName: string
  hypervEnabled: boolean
  rebootRequired: boolean
  vmConfigured: boolean
  vmRunning: boolean
  bridgeConnected: boolean
  guestConfigured: boolean
  backend?: 'cua' | 'bridge'
  captureQuality?: ComputerCaptureQuality
  manualTakeover: boolean
  emergencyStopped: boolean
  isoPath: string | null
  freeDiskGb: number | null
  message: string
}

export interface BootstrapData {
  version: string
  platform: string
  dataDir: string
  appRoot: string
  settings: AgentSettings
  providers: ProviderProfile[]
  agentProfiles: AgentProfile[]
  sessions: Session[]
}

export interface ChatSendInput {
  sessionId: string
  text: string
  attachmentIds?: string[]
}

export interface ChatSendResult {
  runId: string
}

export interface ChatDirectToolInput {
  sessionId: string
  toolKey: string
  input: unknown
}

export interface WorkspaceFileMatch {
  path: string
  name: string
  size: number
  kind: AttachmentKind
}

export interface FeedbackInput {
  sessionId: string | null
  text: string
}

export interface ApprovalInput {
  runId: string
  toolCallId: string
  decision: ApprovalDecision
}

export interface UserQuestionAnswerInput {
  runId: string
  toolCallId: string
  answer: string
}

export type ApprovalDecision = 'allow' | 'allow-task' | 'deny'

interface ChatEventScope {
  runId: string
  sessionId: string
  rootSessionId: string
  rootRunId: string
  parentRunId: string | null
  agentProfileId: string | null
  agentName: string
}

export type ChatEvent = ChatEventScope &
  (
    | {
      type: 'run-start'
      userMessage: ChatMessage
    }
  | {
      type: 'run-progress'
      step: number
    }
  | {
      type: 'assistant-start'
      message: ChatMessage
    }
  | {
      type: 'text-delta'
      messageId: string
      delta: string
    }
  | {
      type: 'message-update'
      message: ChatMessage
    }
  | {
      type: 'message-appended'
      message: ChatMessage
    }
  | {
      type: 'run-complete'
    }
  | {
      type: 'run-cancelled'
    }
  | {
      type: 'run-error'
      error: string
    }
  | {
      type: 'computer-grant'
      target: ComputerTarget
      windowId: string
      expiresAt: string
    }
  | {
      type: 'computer-grant-revoked'
      target: ComputerTarget
    }
  )

export interface HuiApi {
  bootstrap(): Promise<BootstrapData>
  providers: {
    list(): Promise<ProviderProfile[]>
    save(draft: ProviderDraft): Promise<ProviderProfile>
    remove(id: string): Promise<void>
    test(draft: ProviderDraft): Promise<{ ok: boolean; message: string }>
    setDefault(id: string): Promise<void>
    discoverMagpie(): Promise<MagpieDiscovery>
    importMagpie(model: string): Promise<ProviderProfile>
    syncMagpie(): Promise<ProviderProfile | null>
  }
  workspace: {
    select(): Promise<string | null>
    choose(): Promise<string | null>
  }
  settings: {
    get(): Promise<AgentSettings>
    update(settings: AgentSettings): Promise<AgentSettings>
  }
  sessions: {
    list(): Promise<Session[]>
    create(
      agentProfileId?: string | null,
      workspacePath?: string | null
    ): Promise<Session>
    rename(id: string, title: string): Promise<Session>
    setPinned(id: string, pinned: boolean): Promise<Session>
    setUnread(id: string, unread: boolean): Promise<Session>
    setArchived(id: string, archived: boolean): Promise<Session>
    branch(id: string, throughMessageId?: string | null): Promise<Session>
    setModel(id: string, model: string): Promise<Session>
    setReasoningEffort(id: string, effort: ReasoningEffort | null): Promise<Session>
    setVideoProfile(
      id: string,
      videoProfile: CutOutputProfileSettings
    ): Promise<Session>
    setTrendlumeProfile(
      id: string,
      profile: TrendlumeGenerationProfile
    ): Promise<Session>
    setPermissionMode(id: string, mode: PermissionMode): Promise<Session>
    setGoal(id: string, goal: string | null): Promise<Session>
    setPlanMode(id: string, enabled: boolean): Promise<Session>
    setComputerTarget(
      id: string,
      target: ComputerTarget,
      confirmation: string
    ): Promise<Session>
    remove(id: string): Promise<void>
    messages(id: string): Promise<ChatMessage[]>
    promoteDelegated(id: string): Promise<Session>
    exportZip(id: string): Promise<string | null>
  }
  files: {
    pick(sessionId: string | null): Promise<FileAttachment[]>
    ingestPaths(paths: string[]): Promise<FileAttachment[]>
    ingestClipboardImage(
      input: ClipboardImageInput
    ): Promise<FileAttachment>
    ingestClipboardFile(
      input: ClipboardFileInput
    ): Promise<FileAttachment>
    pathForFile(file: File): string
    imagePreview(
      attachment: FileAttachment,
      maxDimension?: number
    ): Promise<AttachmentImagePreview>
    referenceWorkspaceFile(
      sessionId: string,
      relativePath: string
    ): Promise<FileAttachment>
    search(sessionId: string, query: string): Promise<WorkspaceFileMatch[]>
    discardStaged(id: string): Promise<void>
  }
  agents: {
    list(): Promise<AgentProfile[]>
    save(draft: AgentProfileDraft): Promise<AgentProfile>
    setEnabled(id: string, enabled: boolean): Promise<AgentProfile>
    remove(id: string): Promise<void>
    tools(): Promise<AgentToolOption[]>
  }
  video: {
    getSettings(): Promise<VideoServiceSettings>
    saveSettings(settings: VideoServiceSettings): Promise<VideoServiceSettings>
    voices(): Promise<CutSpeechCatalog>
    workflows(): Promise<CutWorkflowCatalog>
    status(): Promise<VideoServiceStatus>
    test(): Promise<{ ok: boolean; message: string }>
    start(): Promise<VideoServiceStatus>
    stop(): Promise<VideoServiceStatus>
    openLogs(): Promise<void>
    openOutput(path: string): Promise<void>
    onStatus(listener: (status: VideoServiceStatus) => void): () => void
    onOpenSession(listener: (sessionId: string) => void): () => void
  }
  trendlume: {
    getSettings(): Promise<TrendlumeSettings>
    saveSettings(settings: TrendlumeSettings): Promise<TrendlumeSettings>
    test(): Promise<TrendlumeStatus>
    openOutput(): Promise<void>
    listSessionTasks(sessionId: string): Promise<TrendlumeSessionTask[]>
    getGenerationCatalog(): Promise<TrendlumeGenerationCatalog>
    listVoices(providerId?: string): Promise<TrendlumeVoiceOption[]>
  }
  chat: {
    send(input: ChatSendInput): Promise<ChatSendResult>
    runTool(input: ChatDirectToolInput): Promise<ChatSendResult>
    compact(sessionId: string): Promise<Session>
    tools(sessionId: string): Promise<AgentToolOption[]>
    stop(runId: string): Promise<void>
    approve(input: ApprovalInput): Promise<void>
    answerQuestion(input: UserQuestionAnswerInput): Promise<void>
    revokeComputerGrant(runId: string): Promise<void>
    onEvent(listener: (event: ChatEvent) => void): () => void
  }
  memory: {
    list(): Promise<MemoryRecord[]>
    search(query: string, limit?: number): Promise<MemoryRecord[]>
    save(draft: MemoryDraft): Promise<MemoryRecord>
    remove(id: string): Promise<void>
  }
  feedback: {
    save(input: FeedbackInput): Promise<string>
  }
  mcp: {
    list(): Promise<McpServer[]>
    save(draft: McpServerDraft): Promise<McpServer>
    remove(id: string): Promise<void>
    test(draft: McpServerDraft): Promise<{ ok: boolean; message: string; tools: McpToolInfo[] }>
    restart(id: string): Promise<McpServer>
    tools(id: string): Promise<McpToolInfo[]>
  }
  plugins: {
    list(): Promise<PluginInfo[]>
    install(spec: string): Promise<PluginInfo>
    installFromDirectory(): Promise<PluginInfo | null>
    setEnabled(id: string, enabled: boolean): Promise<PluginInfo>
    reload(id: string): Promise<PluginInfo>
    remove(id: string): Promise<void>
    openFolder(): Promise<void>
  }
  skills: {
    list(): Promise<SkillInfo[]>
    installFromDirectory(): Promise<SkillInfo | null>
    installFromGitHub(input: GitHubSkillInstallInput): Promise<SkillInfo>
    setEnabled(id: string, enabled: boolean): Promise<SkillInfo>
    reload(id: string): Promise<SkillInfo>
    remove(id: string): Promise<void>
    openFolder(): Promise<void>
  }
  capabilities: {
    list(): Promise<CapabilityPackInfo[]>
    install(id: string): Promise<CapabilityPackInfo>
    repair(id: string): Promise<CapabilityPackInfo>
    remove(id: string): Promise<void>
    openFolder(): Promise<void>
  }
  web: {
    getSettings(): Promise<SearchSettings>
    saveSettings(draft: SearchSettingsDraft): Promise<SearchSettings>
    test(): Promise<{ ok: boolean; message: string; results: WebSearchResult[] }>
  }
  images: {
    getSettings(): Promise<ImageGenerationSettings>
    saveSettings(
      draft: ImageGenerationSettingsDraft
    ): Promise<ImageGenerationSettings>
    test(): Promise<{ ok: boolean; message: string }>
  }
  lsp: {
    list(): Promise<LspServerInfo[]>
    restart(id: string): Promise<LspServerInfo>
    setEnabled(id: string, enabled: boolean): Promise<LspServerInfo>
  }
  terminals: {
    list(sessionId?: string): Promise<TerminalSessionInfo[]>
    output(
      id: string,
      cursor?: number,
      sessionId?: string
    ): Promise<{ output: string; cursor: number }>
    terminate(id: string, sessionId?: string): Promise<void>
  }
  computer: {
    status(sessionId: string): Promise<ComputerStatus>
    install(): Promise<ComputerStatus>
    chooseIso(): Promise<string | null>
    createVm(): Promise<ComputerStatus>
    configureBridge(
      sessionId: string,
      vmAdminUser: string,
      vmAdminPassword: string
    ): Promise<ComputerStatus>
    start(sessionId: string): Promise<ComputerStatus>
    restart(sessionId: string): Promise<ComputerStatus>
    save(sessionId: string): Promise<ComputerStatus>
    restoreSnapshot(sessionId: string): Promise<ComputerStatus>
    shutdown(sessionId: string): Promise<ComputerStatus>
    frame(sessionId: string): Promise<ComputerFrame | null>
    observe(
      sessionId: string,
      input?: ComputerObserveInput
    ): Promise<ComputerObservation>
    input(sessionId: string, action: ComputerAction): Promise<ComputerFrame | null>
    zoom(
      sessionId: string,
      input: {
        snapshotId: string
        x1: number
        y1: number
        x2: number
        y2: number
        tile?: boolean
      }
    ): Promise<ComputerZoom[]>
    regions(sessionId: string, snapshotId: string): Promise<ComputerRegion[]>
    note(
      sessionId: string,
      input: { action: 'get' | 'set' | 'clear'; text?: string }
    ): Promise<ComputerNote>
    setManualTakeover(sessionId: string, active: boolean): Promise<ComputerStatus>
    resume(sessionId: string): Promise<ComputerStatus>
    emergencyStop(): Promise<ComputerStatus>
    onStatus(listener: (status: ComputerStatus) => void): () => void
  }
  app: {
    openDataDir(): Promise<void>
    openLogsDir(): Promise<void>
    openExternal(url: string): Promise<void>
  }
}
