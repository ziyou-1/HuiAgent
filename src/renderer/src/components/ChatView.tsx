import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  AtSign,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Command,
  Cpu,
  Download,
  FileText,
  Film,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  LoaderCircle,
  ListTodo,
  MessageSquare,
  Minimize2,
  Monitor,
  Paperclip,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Target,
  Upload,
  Volume2,
  UserRound,
  Wrench,
  X
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentProfile,
  AgentToolOption,
  ChatMessage,
  ComputerTarget,
  CutOutputProfileSettings,
  FileAttachment,
  PermissionMode,
  ReasoningEffort,
  ProviderProfile,
  Session,
  SkillInfo,
  TrendlumeGenerationProfile,
  ToolPart,
  WorkspaceFileMatch
} from '@shared/contracts'
import { createDefaultCutOutputProfile } from '@shared/contracts'
import { errorMessage, truncateMiddle } from '../lib/format'
import {
  activityPartsForTurn,
  collectPendingApprovals,
  collectPendingQuestions,
  groupConversationTurns,
  hasVisibleAssistantContent,
  selectVideoJobCards,
  shouldExpandVideoJobCard,
  videoJobKey,
  type ConversationTurn
} from '@shared/activity'
import { ApprovalDock } from './ApprovalDock'
import { DelegationCard, type DelegationViewState } from './DelegationCard'
import { LinkifiedText } from './LinkifiedText'
import { Markdown } from './Markdown'
import { QuestionDock } from './QuestionDock'
import { SessionStatusBadge } from './SessionStatusBadge'
import { ToolActivity } from './ToolActivity'
import { ToolCard } from './ToolCard'
import { TrendlumeProfileEditor } from './TrendlumeProfileEditor'
import { VideoProfileEditor } from './VideoProfileEditor'

interface ComputerGrantView {
  runId: string
  target: ComputerTarget
  windowId: string
  expiresAt: string
}

type ApprovalDecision = 'allow' | 'allow-task' | 'deny'

interface TokenMatch {
  kind: 'file' | 'slash'
  start: number
  end: number
  query: string
}

interface JsonSchemaProperty {
  type?: string
  description?: string
  enum?: unknown[]
}

interface ToolFormSchema {
  properties?: Record<string, JsonSchemaProperty>
  required?: string[]
}

interface SlashItem {
  key: string
  label: string
  description: string
  kind: 'command' | 'skill' | 'tool'
  command?: string
  skill?: SkillInfo
  tool?: AgentToolOption
  source: string
  icon: React.ReactNode
}

const permissionOptions: Array<{
  id: PermissionMode
  name: string
  description: string
  icon: typeof Shield
}> = [
  {
    id: 'ask',
    name: '请求批准',
    description: '工作区内读取自动执行，写入、命令和外部操作逐次审批。',
    icon: Shield
  },
  {
    id: 'auto',
    name: '帮我批准',
    description: '工作区内写入和安全电脑动作自动执行，高风险动作仍需审批。',
    icon: ShieldCheck
  },
  {
    id: 'full',
    name: '完全访问权限',
    description: '工具调用免审批。只在完全信任当前任务和模型时使用。',
    icon: ShieldAlert
  }
]

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function detectToken(value: string, cursor: number): TokenMatch | null {
  const before = value.slice(0, cursor)
  const file = /(^|\s)@([^\s@]*)$/.exec(before)
  if (file) {
    const query = file[2] ?? ''
    return { kind: 'file', start: cursor - query.length - 1, end: cursor, query }
  }
  const slash = /(^|\s)\/([^\s/]*)$/.exec(before)
  if (slash) {
    const query = slash[2] ?? ''
    return {
      kind: 'slash',
      start: cursor - query.length - 1,
      end: cursor,
      query
    }
  }
  return null
}

interface ClipboardFileEntry {
  file: File
  mimeType: string
}

function mimeTypeForFile(file: File): string {
  if (file.type) return file.type
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (extension === 'png') return 'image/png'
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg'
  if (extension === 'webp') return 'image/webp'
  if (extension === 'mp4' || extension === 'm4v') return 'video/mp4'
  if (extension === 'mov') return 'video/quicktime'
  if (extension === 'webm') return 'video/webm'
  if (extension === 'mkv') return 'video/x-matroska'
  if (extension === 'avi') return 'video/x-msvideo'
  if (extension === 'mp3') return 'audio/mpeg'
  if (extension === 'wav') return 'audio/wav'
  if (extension === 'm4a') return 'audio/mp4'
  if (extension === 'aac') return 'audio/aac'
  if (extension === 'flac') return 'audio/flac'
  if (extension === 'ogg' || extension === 'oga') return 'audio/ogg'
  if (extension === 'opus') return 'audio/opus'
  if (extension === 'wma') return 'audio/x-ms-wma'
  return 'application/octet-stream'
}

function fileEntries(files: File[]): ClipboardFileEntry[] {
  const seen = new Set<string>()
  const entries: ClipboardFileEntry[] = []
  for (const file of files) {
    const key = `${file.name}:${file.size}:${file.lastModified}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({ file, mimeType: mimeTypeForFile(file) })
  }
  return entries
}

function clipboardFileEntries(clipboard: DataTransfer): ClipboardFileEntry[] {
  const files: File[] = []
  for (const item of Array.from(clipboard.items)) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file) files.push(file)
  }
  files.push(...Array.from(clipboard.files))
  return fileEntries(files)
}

function attachmentKindLabel(kind: FileAttachment['kind']): string {
  if (kind === 'image') return '图片'
  if (kind === 'video') return '视频'
  if (kind === 'audio') return '音频'
  if (kind === 'document') return '文档'
  return '文本'
}

function toolProperties(
  tool: AgentToolOption | null
): Array<[string, JsonSchemaProperty]> {
  const schema = tool?.inputSchema as ToolFormSchema | undefined
  return schema?.properties ? Object.entries(schema.properties) : []
}

function initialToolValues(
  tool: AgentToolOption | null
): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {}
  for (const [key, property] of toolProperties(tool)) {
    values[key] = property.type === 'boolean' ? false : ''
  }
  return values
}

function AttachmentBadge({
  attachment,
  onRemove
}: {
  attachment: FileAttachment
  onRemove?: () => void
}): React.JSX.Element {
  const isImage = attachment.kind === 'image'
  const isVideo = attachment.kind === 'video'
  const isAudio = attachment.kind === 'audio'
  const [preview, setPreview] = useState<string | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)

  useEffect(() => {
    if (!isImage) return
    let cancelled = false
    setPreview(null)
    setPreviewFailed(false)
    void window.hui.files
      .imagePreview(attachment, 480)
      .then((image) => {
        if (!cancelled) {
          setPreview(`data:${image.mimeType};base64,${image.data}`)
        }
      })
      .catch(() => {
        if (!cancelled) setPreviewFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [attachment, isImage])

  if (isImage) {
    return (
      <div
        className="attachment-badge image"
        aria-label={`图片附件：${attachment.name}`}
      >
        {preview ? (
          <img
            className="attachment-thumbnail"
            src={preview}
            alt={attachment.name}
          />
        ) : (
          <span className="attachment-image-placeholder">
            {previewFailed ? (
              <ImageIcon size={20} />
            ) : (
              <LoaderCircle size={18} className="spin" />
            )}
          </span>
        )}
        {onRemove && (
          <button
            type="button"
            className="attachment-remove"
            title="移除附件"
            onClick={onRemove}
          >
            <X size={12} />
          </button>
        )}
      </div>
    )
  }

  return (
    <div
      className={`attachment-badge ${attachment.kind}`}
      aria-label={`${attachmentKindLabel(attachment.kind)}附件：${attachment.name}`}
    >
      <span className="attachment-badge-icon">
        {isVideo ? <Film size={14} /> : isAudio ? <Volume2 size={14} /> : <FileText size={14} />}
      </span>
      <span className="attachment-badge-copy">
        <strong>{attachment.name}</strong>
        <small>
          {attachmentKindLabel(attachment.kind)} · {fileSize(attachment.size)}
        </small>
      </span>
      {onRemove && (
        <button
          type="button"
          className="attachment-remove"
          title="移除附件"
          onClick={onRemove}
        >
          <X size={12} />
        </button>
      )}
    </div>
  )
}

function UserMessageRow({ message }: { message: ChatMessage }): React.JSX.Element {
  const attachments = message.parts
    .filter(
      (part): part is Extract<ChatMessage['parts'][number], { type: 'attachment' }> =>
        part.type === 'attachment'
    )
    .map((part) => part.attachment)
  return (
    <div className="message-row user-row">
      <div className="message-avatar user-avatar">
        <UserRound size={16} />
      </div>
      <div className="user-message-content">
        {attachments.length > 0 && (
          <div className="message-attachments">
            {attachments.map((attachment) => (
              <AttachmentBadge key={attachment.id} attachment={attachment} />
            ))}
          </div>
        )}
        {message.content && (
          <div className="user-bubble">
            <LinkifiedText text={message.content} />
          </div>
        )}
      </div>
    </div>
  )
}

function ConversationTurnView({
  turn,
  activeRunId,
  runFinishedAt,
  delegations,
  canBranch,
  branching,
  onBranch,
  onPromote,
  onStopRun
}: {
  turn: ConversationTurn
  activeRunId: string | null
  runFinishedAt: string | null
  delegations: Record<string, DelegationViewState>
  canBranch: boolean
  branching: boolean
  onBranch: (messageId: string) => void
  onPromote: (childSessionId: string) => void
  onStopRun: (runId: string) => void
}): React.JSX.Element {
  const activityParts = activityPartsForTurn(turn)
  const videoJobCards = selectVideoJobCards(
    turn.assistantMessages.flatMap((message) =>
      message.parts.filter(
        (part): part is ToolPart =>
          part.type === 'tool' && Boolean(part.videoJob)
      )
    )
  )
  const selectedVideoJobCallIds = new Set(
    [...videoJobCards.values()].map((selection) => selection.part.toolCallId)
  )
  let activityRendered = false
  const hasAssistantContent = turn.assistantMessages.some(
    (message) => message.parts.length > 0
  )
  const lastMessage = turn.assistantMessages.at(-1)
  const waitingForReply =
    Boolean(activeRunId) &&
    !hasAssistantContent &&
    (turn.assistantMessages.length === 0 || lastMessage?.parts.length === 0)

  return (
    <>
      {turn.user && <UserMessageRow message={turn.user} />}
      {(turn.assistantMessages.length > 0 || waitingForReply) && (
        <div className="message-row assistant-row">
          <div className="message-avatar assistant-avatar">
            <Bot size={17} />
          </div>
          <div className="assistant-body">
            {turn.assistantMessages.map((message) => {
              const hasVisibleContent = hasVisibleAssistantContent(message, {
                selectedVideoJobCallIds,
                activityRendered
              })
              if (!hasVisibleContent) return null
              const branchable =
                canBranch &&
                message.parts.length > 0 &&
                message.parts.every(
                  (part) =>
                    part.type !== 'tool' ||
                    (part.status !== 'pending' &&
                      part.status !== 'running' &&
                      !part.awaitingApproval &&
                      !part.awaitingQuestion)
                )
              return (
                <div className="assistant-message-parts" key={message.id}>
                  {message.parts.map((part, index) => {
                  if (part.type === 'text') {
                    return (
                      <div
                        className="markdown-body"
                        key={`${message.id}-text-${index}`}
                      >
                        <Markdown>{part.text}</Markdown>
                      </div>
                    )
                  }
                  if (part.type === 'attachment') return null
                  if (part.status === 'pending') return null
                  if (part.source === 'agent') {
                    const childSessionId = part.delegation?.childSessionId
                    const state = childSessionId
                      ? delegations[childSessionId]
                      : undefined
                    return (
                      <DelegationCard
                        key={part.toolCallId}
                        part={part}
                        state={state}
                        onPromote={onPromote}
                        onStop={onStopRun}
                      />
                    )
                  }
                  if (part.videoJob) {
                    const key = videoJobKey(part)
                    const selection = key
                      ? videoJobCards.get(key)
                      : undefined
                    if (
                      !selection ||
                      selection.part.toolCallId !== part.toolCallId
                    ) {
                      return null
                    }
                    return (
                      <ToolCard
                        key={part.toolCallId}
                        part={part}
                        showApprovalActions={false}
                        defaultOpen={shouldExpandVideoJobCard(selection)}
                        videoUpdateCount={selection.count}
                      />
                    )
                  }
                  if (activityRendered) return null
                  activityRendered = true
                  return (
                    <ToolActivity
                      key={`activity:${turn.id}`}
                      parts={activityParts}
                      active={Boolean(activeRunId)}
                      startedAt={
                        turn.user?.createdAt ??
                        turn.assistantMessages[0]?.createdAt
                      }
                      finishedAt={
                        activeRunId
                          ? null
                          : runFinishedAt ??
                            lastMessage?.createdAt ??
                            null
                      }
                    />
                  )
                  })}
                  {branchable && (
                    <div className="message-actions">
                      <button
                        type="button"
                        className="message-action"
                        disabled={branching}
                        onClick={() => onBranch(message.id)}
                      >
                        {branching ? (
                          <LoaderCircle size={13} className="spin" />
                        ) : (
                          <GitBranch size={13} />
                        )}
                        在新对话中分支
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
            {waitingForReply && (
              <div className="typing-dots" aria-label="正在生成">
                <span />
                <span />
                <span />
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}

const suggestions = [
  '介绍一下你能做什么，以及如何安全使用工具。',
  '帮我梳理当前工作区的项目结构。',
  '请记住：我偏好简洁、直接、可执行的中文回答。'
]

export function ChatView({
  session,
  messages,
  providers,
  agentProfiles,
  selectedAgentId,
  delegations,
  workspacePath,
  activeRunId,
  branching,
  syncingModels,
  ready,
  trendlumePreviewOpen,
  trendlumePreviewAvailable,
  onToggleTrendlumePreview,
  onOpenSettings,
  onSend,
  onModelChange,
  onReasoningEffortChange,
  onPermissionChange,
  onGoalChange,
  onPlanModeChange,
  onCompact,
  onExport,
  onFeedback,
  onSaveVideoProfile,
  onSaveTrendlumeProfile,
  onRunTool,
  onOpenLogs,
  onToast,
  onSyncModels,
  onComputerTargetChange,
  computerGrant,
  onRevokeComputerGrant,
  onStop,
  onApprove,
  onAnswerQuestion,
  onBranch,
  onPromote,
  onStopRun
}: {
  session: Session | null
  messages: ChatMessage[]
  providers: ProviderProfile[]
  agentProfiles: AgentProfile[]
  selectedAgentId: string | null
  delegations: Record<string, DelegationViewState>
  workspacePath: string | null
  activeRunId: string | null
  branching: boolean
  syncingModels: boolean
  ready: boolean
  trendlumePreviewOpen: boolean
  trendlumePreviewAvailable: boolean
  onToggleTrendlumePreview: () => void
  onOpenSettings: (tab?: string) => void
  onSend: (text: string, attachmentIds: string[]) => Promise<boolean>
  onModelChange: (model: string) => void
  onReasoningEffortChange: (effort: ReasoningEffort | null) => void
  onPermissionChange: (mode: PermissionMode) => void
  onGoalChange: (goal: string | null) => Promise<boolean>
  onPlanModeChange: (enabled: boolean) => void
  onCompact: () => Promise<void>
  onExport: () => Promise<void>
  onFeedback: (text: string) => Promise<boolean>
  onSaveVideoProfile: (
    sessionId: string,
    videoProfile: CutOutputProfileSettings
  ) => Promise<void>
  onSaveTrendlumeProfile: (
    sessionId: string,
    profile: TrendlumeGenerationProfile
  ) => Promise<void>
  onRunTool: (toolKey: string, input: unknown) => void
  onOpenLogs: () => void
  onToast: (type: 'error' | 'info', text: string) => void
  onSyncModels: () => void
  onComputerTargetChange: (target: ComputerTarget) => void
  computerGrant: ComputerGrantView | null
  onRevokeComputerGrant: () => void
  onStop: () => void
  onApprove: (
    part: ToolPart,
    decision: ApprovalDecision,
    runId: string | null
  ) => void
  onAnswerQuestion: (
    part: ToolPart,
    answer: string,
    runId: string
  ) => Promise<void>
  onBranch: (messageId: string) => void
  onPromote: (childSessionId: string) => void
  onStopRun: (runId: string) => void
}): React.JSX.Element {
  const [input, setInput] = useState('')
  const [attachments, setAttachments] = useState<FileAttachment[]>([])
  const [sending, setSending] = useState(false)
  const [attachmentBusy, setAttachmentBusy] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [permissionOpen, setPermissionOpen] = useState(false)
  const [plusOpen, setPlusOpen] = useState(false)
  const [plusPanel, setPlusPanel] = useState<'root' | 'permission' | 'model'>(
    'root'
  )
  const [tools, setTools] = useState<AgentToolOption[]>([])
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [loadingTools, setLoadingTools] = useState(false)
  const [composerError, setComposerError] = useState('')
  const [fileToken, setFileToken] = useState<TokenMatch | null>(null)
  const [slashToken, setSlashToken] = useState<TokenMatch | null>(null)
  const [dismissedToken, setDismissedToken] = useState<string | null>(null)
  const [fileMatches, setFileMatches] = useState<WorkspaceFileMatch[]>([])
  const [fileLoading, setFileLoading] = useState(false)
  const [menuIndex, setMenuIndex] = useState(0)
  const [goalOpen, setGoalOpen] = useState(false)
  const [goalDraft, setGoalDraft] = useState('')
  const [goalSaving, setGoalSaving] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [feedbackDraft, setFeedbackDraft] = useState('')
  const [feedbackSaving, setFeedbackSaving] = useState(false)
  const [videoProfileOpen, setVideoProfileOpen] = useState(false)
  const [videoProfileDraft, setVideoProfileDraft] =
    useState<CutOutputProfileSettings | null>(null)
  const [videoProfileSaving, setVideoProfileSaving] = useState(false)
  const [videoProfileError, setVideoProfileError] = useState('')
  const [trendlumeProfileOpen, setTrendlumeProfileOpen] = useState(false)
  const [trendlumeProfileDraft, setTrendlumeProfileDraft] =
    useState<TrendlumeGenerationProfile | null>(null)
  const [trendlumeProfileSaving, setTrendlumeProfileSaving] = useState(false)
  const [trendlumeProfileError, setTrendlumeProfileError] = useState('')
  const [selectedTool, setSelectedTool] = useState<AgentToolOption | null>(null)
  const [toolValues, setToolValues] = useState<
    Record<string, string | boolean>
  >({})
  const [toolRawJson, setToolRawJson] = useState('{}')
  const [toolError, setToolError] = useState('')
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)
  const feedRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const scrollingToBottomRef = useRef(false)
  const scrollEndTimerRef = useRef<number | null>(null)
  const scrollFrameRef = useRef<number | null>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dragDepthRef = useRef(0)

  const selectedAgent =
    agentProfiles.find((agent) => agent.id === selectedAgentId) ??
    agentProfiles.find((agent) => agent.id === session?.agentProfileId) ??
    null
  const agentName = selectedAgent?.name ?? 'HuiAgent'
  const isCutAgent = selectedAgent?.name === 'CutAgent'
  const isVideoCreatorAgent = selectedAgent?.name === 'VideoCreatorAgent'
  const activeWorkspace =
    session?.workspacePath ?? selectedAgent?.workspacePath ?? workspacePath
  const provider =
    providers.find((item) => item.id === selectedAgent?.providerId) ??
    providers.find((item) => item.isDefault) ??
    providers[0]
  const currentModel = session?.model ?? provider?.model ?? ''
  const reasoningEffort = session?.reasoningEffort ?? null
  const modelOptions = new Map<string, string>()
  if (provider) {
    if (provider.models.length === 0) {
      modelOptions.set(provider.model, provider.model)
    }
    for (const model of provider.models) modelOptions.set(model.id, model.name)
  }
  if (currentModel && !modelOptions.has(currentModel)) {
    modelOptions.set(currentModel, currentModel)
  }
  const permissionMode = session?.permissionMode ?? 'ask'
  const permission =
    permissionOptions.find((item) => item.id === permissionMode) ?? permissionOptions[0]!
  const PermissionIcon = permission.icon
  const computerTarget = session?.computerTarget ?? 'agent'
  const busy = Boolean(activeRunId) || sending
  const canSend =
    Boolean(provider) &&
    !busy &&
    (input.trim().length > 0 || attachments.length > 0)
  const turns = useMemo(() => groupConversationTurns(messages), [messages])
  const pendingApprovals = useMemo(
    () => collectPendingApprovals(messages, activeRunId, delegations),
    [activeRunId, delegations, messages]
  )
  const pendingQuestions = useMemo(
    () => collectPendingQuestions(messages, activeRunId, delegations),
    [activeRunId, delegations, messages]
  )

  useEffect(() => {
    setTrendlumeProfileOpen(false)
    setTrendlumeProfileDraft(null)
    setTrendlumeProfileError('')
  }, [session?.id])

  const slashItems: SlashItem[] = (() => {
    const query = (slashToken?.query ?? '').trim().toLowerCase()
    const commands = ([
      {
        key: 'goal',
        label: '设置长期目标',
        description: '让当前会话在每轮对话中记住目标',
        kind: 'command',
        command: 'goal',
        source: '指令',
        icon: <Target size={15} />
      },
      {
        key: 'plan',
        label: session?.planMode ? '退出计划模式' : '进入计划模式',
        description: '只读分析、澄清需求并制定实施计划',
        kind: 'command',
        command: 'plan',
        source: '指令',
        icon: <ListTodo size={15} />
      },
      {
        key: 'compact',
        label: '压缩上下文',
        description: '把较早消息整理成摘要，保留原始记录',
        kind: 'command',
        command: 'compact',
        source: '指令',
        icon: <Minimize2 size={15} />
      },
      {
        key: 'attach',
        label: '添加文件',
        description: '上传文本、图片、视频、PDF 或 Office 文档',
        kind: 'command',
        command: 'attach',
        source: '指令',
        icon: <Paperclip size={15} />
      },
      {
        key: 'export',
        label: '导出会话',
        description: '下载包含消息和附件的 ZIP',
        kind: 'command',
        command: 'export',
        source: '指令',
        icon: <Download size={15} />
      },
      {
        key: 'feedback',
        label: '提交反馈',
        description: '保存一条本地反馈记录',
        kind: 'command',
        command: 'feedback',
        source: '指令',
        icon: <MessageSquare size={15} />
      }
    ] satisfies SlashItem[]).filter(
      (item) =>
        !query ||
        item.label.toLowerCase().includes(query) ||
        (item.command ?? '').includes(query) ||
        item.description.toLowerCase().includes(query)
    )
    const skillItems: SlashItem[] = skills
      .filter(
        (skill) =>
          skill.enabled &&
          skill.status === 'ready' &&
          (!query ||
            skill.name.toLowerCase().includes(query) ||
            skill.description.toLowerCase().includes(query))
      )
      .map((skill) => ({
        key: `skill:${skill.id}`,
        label: skill.name,
        description: skill.description,
        kind: 'skill',
        skill,
        source: '技能',
        icon: <BookOpen size={15} />
      }))
    const toolItems: SlashItem[] = tools
      .filter(
        (tool) =>
          !query ||
          tool.name.toLowerCase().includes(query) ||
          tool.displayName.toLowerCase().includes(query) ||
          tool.description.toLowerCase().includes(query)
      )
      .slice(0, 18)
      .map((tool) => ({
        key: `tool:${tool.key}`,
        label: tool.displayName,
        description: tool.description,
        kind: 'tool',
        tool,
        source: tool.source,
        icon: <Wrench size={15} />
      }))
    return [...commands, ...skillItems, ...toolItems]
  })()

  useEffect(() => {
    stickToBottomRef.current = true
    scrollingToBottomRef.current = false
    if (scrollEndTimerRef.current !== null) {
      window.clearTimeout(scrollEndTimerRef.current)
      scrollEndTimerRef.current = null
    }
    setShowScrollToBottom(false)
  }, [session?.id])

  useEffect(() => {
    const feed = feedRef.current
    if (!feed || !stickToBottomRef.current) return
    if (scrollFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollFrameRef.current)
    }
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      if (stickToBottomRef.current) feed.scrollTop = feed.scrollHeight
      scrollFrameRef.current = null
    })
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current)
        scrollFrameRef.current = null
      }
    }
  }, [messages, activeRunId])

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current)
      }
      if (scrollEndTimerRef.current !== null) {
        window.clearTimeout(scrollEndTimerRef.current)
      }
    }
  }, [])

  const handleFeedScroll = (): void => {
    const feed = feedRef.current
    if (!feed) return
    const distance = feed.scrollHeight - feed.scrollTop - feed.clientHeight
    if (scrollingToBottomRef.current) {
      if (distance <= 2) scrollingToBottomRef.current = false
      stickToBottomRef.current = true
      setShowScrollToBottom(false)
      return
    }
    stickToBottomRef.current = distance < 96
    setShowScrollToBottom(distance > 180)
  }

  const scrollFeedToBottom = (): void => {
    const feed = feedRef.current
    if (!feed) return
    scrollingToBottomRef.current = true
    if (scrollEndTimerRef.current !== null) {
      window.clearTimeout(scrollEndTimerRef.current)
    }
    scrollEndTimerRef.current = window.setTimeout(() => {
      scrollingToBottomRef.current = false
      scrollEndTimerRef.current = null
      const distance = feed.scrollHeight - feed.scrollTop - feed.clientHeight
      stickToBottomRef.current = distance < 96
      setShowScrollToBottom(distance > 180)
    }, 900)
    stickToBottomRef.current = true
    setShowScrollToBottom(false)
    feed.scrollTo({
      top: feed.scrollHeight,
      behavior: 'smooth'
    })
  }

  useEffect(() => {
    setPermissionOpen(false)
    setPlusOpen(false)
  }, [session?.id])

  useEffect(() => {
    if ((!plusOpen && !slashToken) || !session) {
      return
    }
    let cancelled = false
    setLoadingTools(true)
    void window.hui.chat
      .tools(session.id)
      .then((items) => {
        if (!cancelled) setTools(items)
      })
      .catch((error: unknown) => {
        if (!cancelled) onToast('error', errorMessage(error))
      })
      .finally(() => {
        if (!cancelled) setLoadingTools(false)
      })
    return () => {
      cancelled = true
    }
  }, [plusOpen, session, onToast, slashToken])

  const slashOpen = slashToken !== null
  useEffect(() => {
    if (!slashOpen) return
    let cancelled = false
    void window.hui.skills
      .list()
      .then((items) => {
        if (!cancelled) setSkills(items)
      })
      .catch((error: unknown) => {
        if (!cancelled) onToast('error', errorMessage(error))
      })
    return () => {
      cancelled = true
    }
  }, [slashOpen, onToast])

  const fileQuery = fileToken?.query ?? null
  useEffect(() => {
    if (!fileToken || !session) {
      setFileMatches([])
      setFileLoading(false)
      return
    }
    let cancelled = false
    setFileLoading(true)
    const timer = window.setTimeout(() => {
      void window.hui.files
        .search(session.id, fileQuery ?? '')
        .then((matches) => {
          if (!cancelled) setFileMatches(matches)
        })
        .catch(() => {
          if (!cancelled) setFileMatches([])
        })
        .finally(() => {
          if (!cancelled) setFileLoading(false)
        })
    }, 140)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [fileQuery, fileToken, session])

  useEffect(() => {
    if (!plusOpen && !fileToken && !slashToken) return
    const close = (event: PointerEvent): void => {
      if (composerRef.current?.contains(event.target as Node)) return
      setPlusOpen(false)
      setFileToken(null)
      setSlashToken(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [fileToken, plusOpen, slashToken])

  useEffect(() => {
    setMenuIndex(0)
  }, [fileMatches, slashItems.length])

  const submit = async (): Promise<void> => {
    const text = input.trim()
    if (!canSend) return
    setComposerError('')
    setSending(true)
    try {
      const sent = await onSend(
        text,
        attachments.map((attachment) => attachment.id)
      )
      if (sent) {
        setInput('')
        setAttachments([])
      }
    } finally {
      setSending(false)
    }
  }

  const pickAttachments = async (): Promise<void> => {
    if (attachmentBusy) return
    setAttachmentBusy(true)
    setComposerError('')
    try {
      const picked = await window.hui.files.pick(session?.id ?? null)
      await addAttachments(picked)
    } catch (error) {
      setComposerError(errorMessage(error))
    } finally {
      setAttachmentBusy(false)
    }
  }

  const removeAttachment = async (attachment: FileAttachment): Promise<void> => {
    setAttachments((current) =>
      current.filter((item) => item.id !== attachment.id)
    )
    await window.hui.files
      .discardStaged(attachment.id)
      .catch((error: unknown) => setComposerError(errorMessage(error)))
  }

  const addAttachments = async (picked: FileAttachment[]): Promise<void> => {
    setAttachments((current) => [...current, ...picked])
  }

  const ingestFiles = async (entries: ClipboardFileEntry[]): Promise<void> => {
    if (attachmentBusy) return

    setAttachmentBusy(true)
    setComposerError('')
    const staged: FileAttachment[] = []
    const errors: string[] = []
    try {
      const fileApi = window.hui.files
      for (const entry of entries) {
        try {
          const path =
            typeof fileApi.pathForFile === 'function'
              ? fileApi.pathForFile(entry.file)
              : ''
          if (path) {
            if (typeof fileApi.ingestPaths !== 'function') {
              throw new Error(
                '附件接口尚未加载，请完全退出 HuiAgent 后重新启动'
              )
            }
            const [attachment] = await fileApi.ingestPaths([path])
            if (attachment) staged.push(attachment)
            continue
          }
          const bytes = new Uint8Array(await entry.file.arrayBuffer())
          if (typeof fileApi.ingestClipboardFile === 'function') {
            staged.push(
              await fileApi.ingestClipboardFile({
                name: entry.file.name || undefined,
                mimeType: entry.mimeType,
                bytes
              })
            )
            continue
          }
          if (
            entry.mimeType.startsWith('image/') &&
            typeof fileApi.ingestClipboardImage === 'function'
          ) {
            staged.push(
              await fileApi.ingestClipboardImage({
                name: entry.file.name || undefined,
                mimeType: entry.mimeType,
                bytes
              })
            )
            continue
          }
          throw new Error(
            '当前窗口仍在运行旧版附件接口。请完全退出 HuiAgent 后重新启动，不要只刷新页面'
          )
        } catch (error) {
          errors.push(`${entry.file.name || '剪贴板文件'}：${errorMessage(error)}`)
        }
      }
      if (staged.length > 0) await addAttachments(staged)
      if (errors.length > 0) setComposerError(errors.join('；'))
    } finally {
      setAttachmentBusy(false)
    }
  }

  const pasteFiles = async (
    event: React.ClipboardEvent<HTMLTextAreaElement>
  ): Promise<void> => {
    const entries = clipboardFileEntries(event.clipboardData)
    if (entries.length === 0) return
    event.preventDefault()
    await ingestFiles(entries)
  }

  const hasDraggedFiles = (event: React.DragEvent<HTMLDivElement>): boolean =>
    Array.from(event.dataTransfer.types).includes('Files')

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDragActive(true)
  }

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragActive) setDragActive(true)
  }

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragActive(false)
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDragActive(false)
    const entries = fileEntries(Array.from(event.dataTransfer.files))
    if (entries.length > 0) void ingestFiles(entries)
  }

  const updateToken = (value: string, cursor: number): void => {
    const token = detectToken(value, cursor)
    if (!token) {
      setFileToken(null)
      setSlashToken(null)
      return
    }
    const key = `${token.kind}:${token.start}:${token.query}`
    if (key === dismissedToken) {
      setFileToken(null)
      setSlashToken(null)
      return
    }
    if (token.kind === 'file') {
      setFileToken(token)
      setSlashToken(null)
    } else {
      setSlashToken(token)
      setFileToken(null)
    }
  }

  const closePickers = (): void => {
    setFileToken(null)
    setSlashToken(null)
    setMenuIndex(0)
  }

  const replaceToken = (token: TokenMatch, replacement: string): void => {
    const next =
      input.slice(0, token.start) + replacement + input.slice(token.end)
    setInput(next)
    const cursor = token.start + replacement.length
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(cursor, cursor)
    })
  }

  const chooseFile = async (match: WorkspaceFileMatch): Promise<void> => {
    const token = fileToken
    if (!token || !session) {
      onToast('error', '请先创建或选择一个会话')
      return
    }
    try {
      const attachment = await window.hui.files.referenceWorkspaceFile(
        session.id,
        match.path
      )
      await addAttachments([attachment])
      closePickers()
      replaceToken(token, `@${match.name} `)
    } catch (error) {
      onToast('error', errorMessage(error))
    }
  }

  const openGoal = (): void => {
    setPlusOpen(false)
    closePickers()
    if (!session) {
      onToast('error', '请先创建或选择一个会话')
      return
    }
    setGoalDraft(session.goal ?? '')
    setGoalOpen(true)
  }

  const saveGoal = async (): Promise<void> => {
    setGoalSaving(true)
    try {
      if (await onGoalChange(goalDraft.trim() || null)) setGoalOpen(false)
    } finally {
      setGoalSaving(false)
    }
  }

  const openVideoProfile = (): void => {
    if (!session || !selectedAgent || !isCutAgent) return
    setPlusOpen(false)
    closePickers()
    setVideoProfileDraft(
      session.videoProfile ??
        selectedAgent.videoProfile ??
        createDefaultCutOutputProfile()
    )
    setVideoProfileError('')
    setVideoProfileOpen(true)
  }

  const prepareTalkPip = (): void => {
    const video = attachments.find((attachment) => attachment.kind === 'video')
    setInput(`请使用 Remotion 口播画中画功能制作 9:16 竖屏视频，原片放右下角竖屏画中画，画面与原声同步设为 1.25 倍速。根据口播内容制作动态文案，分镜从原片开头连续覆盖到片尾。${video ? `使用我附上的视频「${video.name}」作为原片。` : '我会附上视频，或者提供工作区中的原片路径。'}`)
    textareaRef.current?.focus()
  }

  const saveVideoProfile = async (): Promise<void> => {
    if (!session || !videoProfileDraft) return
    setVideoProfileSaving(true)
    setVideoProfileError('')
    try {
      await onSaveVideoProfile(session.id, videoProfileDraft)
      setVideoProfileOpen(false)
      onToast('info', '当前对话的剪辑配置已保存，将用于后续计划和返工')
    } catch (error) {
      setVideoProfileError(errorMessage(error))
    } finally {
      setVideoProfileSaving(false)
    }
  }

  const openTrendlumeProfile = (): void => {
    if (!isVideoCreatorAgent) return
    if (!session) {
      onToast('error', '请先创建或选择一个会话')
      return
    }
    setPlusOpen(false)
    closePickers()
    setTrendlumeProfileDraft(session.trendlumeProfile)
    setTrendlumeProfileError('')
    setTrendlumeProfileOpen(true)
  }

  const saveTrendlumeProfile = async (): Promise<void> => {
    if (!session || !trendlumeProfileDraft) return
    setTrendlumeProfileSaving(true)
    setTrendlumeProfileError('')
    try {
      await onSaveTrendlumeProfile(session.id, trendlumeProfileDraft)
      setTrendlumeProfileOpen(false)
      onToast('info', '当前对话的制作配置已保存，将用于后续新建的视频任务')
    } catch (error) {
      setTrendlumeProfileError(errorMessage(error))
    } finally {
      setTrendlumeProfileSaving(false)
    }
  }

  const openFeedback = (): void => {
    setPlusOpen(false)
    closePickers()
    setFeedbackDraft('')
    setFeedbackOpen(true)
  }

  const saveFeedbackDraft = async (): Promise<void> => {
    if (!feedbackDraft.trim()) {
      onToast('error', '请先填写反馈内容')
      return
    }
    setFeedbackSaving(true)
    try {
      if (await onFeedback(feedbackDraft)) {
        setFeedbackOpen(false)
        setFeedbackDraft('')
      }
    } finally {
      setFeedbackSaving(false)
    }
  }

  const openTool = (tool: AgentToolOption): void => {
    setPlusOpen(false)
    closePickers()
    setSelectedTool(tool)
    setToolValues(initialToolValues(tool))
    setToolRawJson('{}')
    setToolError('')
  }

  const submitTool = (): void => {
    if (!selectedTool) return
    const properties = toolProperties(selectedTool)
    try {
      if (properties.length === 0) {
        const parsed: unknown = JSON.parse(toolRawJson || '{}')
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('工具参数必须是 JSON 对象')
        }
        onRunTool(selectedTool.key, parsed)
        setSelectedTool(null)
        return
      }
      const schema = selectedTool.inputSchema as ToolFormSchema
      const required = new Set(schema.required ?? [])
      const result: Record<string, unknown> = {}
      for (const [key, property] of properties) {
        const value = toolValues[key]
        if (typeof value === 'boolean') {
          result[key] = value
          continue
        }
        const text = (value ?? '').trim()
        if (!text) {
          if (required.has(key)) throw new Error(`请填写 ${key}`)
          continue
        }
        if (property.type === 'integer' || property.type === 'number') {
          const number = Number(text)
          if (!Number.isFinite(number)) throw new Error(`${key} 必须是数字`)
          result[key] = property.type === 'integer' ? Math.trunc(number) : number
        } else if (property.type === 'object' || property.type === 'array') {
          result[key] = JSON.parse(text) as unknown
        } else {
          result[key] = text
        }
      }
      onRunTool(selectedTool.key, result)
      setSelectedTool(null)
    } catch (error) {
      setToolError(error instanceof Error ? error.message : '工具参数不正确')
    }
  }

  const runSlashCommand = (command: string): void => {
    switch (command) {
      case 'goal':
        openGoal()
        break
      case 'plan':
        if (session) onPlanModeChange(!session.planMode)
        break
      case 'compact':
        void onCompact()
        break
      case 'attach':
        void pickAttachments()
        break
      case 'export':
        void onExport()
        break
      case 'feedback':
        openFeedback()
        break
    }
  }

  const chooseSlashItem = (item: SlashItem): void => {
    const token = slashToken
    closePickers()
    if (token) {
      replaceToken(
        token,
        item.kind === 'skill' && item.skill
          ? `使用技能「${item.skill.name}」：`
          : ''
      )
    }
    if (item.kind === 'tool' && item.tool) openTool(item.tool)
    else if (item.command) runSlashCommand(item.command)
  }

  const choosePermissionFromMenu = (mode: PermissionMode): void => {
    if (mode === permissionMode) {
      setPlusOpen(false)
      return
    }
    if (
      mode === 'full' &&
      !window.confirm(
        '完全访问权限将允许 HuiAgent 读写你电脑上的任意文件、访问网络，并在宿主桌面上免审批执行动作。\n\n只应在你信任当前任务时启用。是否继续？'
      )
    ) {
      return
    }
    onPermissionChange(mode)
    setPlusOpen(false)
  }

  const activeItemCount = fileToken
    ? fileMatches.length
    : slashToken
      ? slashItems.length
      : 0

  const chooseActiveItem = (): void => {
    if (fileToken && fileMatches[menuIndex]) {
      void chooseFile(fileMatches[menuIndex])
      return
    }
    if (slashToken && slashItems[menuIndex]) chooseSlashItem(slashItems[menuIndex])
  }

  return (
    <section className="chat-shell">
      <header className="chat-header">
        <div>
          <h1>{session?.title ?? (selectedAgent ? selectedAgent.name : 'HuiAgent')}</h1>
          <div className="header-meta">
            {session && <SessionStatusBadge session={session} />}
            <button
              type="button"
              className="meta-chip workspace-chip"
              onClick={() => onOpenSettings('workspace')}
              title={activeWorkspace ?? '选择工作区'}
            >
              <FolderOpen size={12} />
              {activeWorkspace
                ? truncateMiddle(activeWorkspace, 42)
                : '选择工作区'}
            </button>
            {session?.goal && (
              <button
                type="button"
                className="meta-chip"
                title={`会话目标：${session.goal}`}
                onClick={openGoal}
              >
                <CheckCircle2 size={12} />
                {truncateMiddle(session.goal, 36)}
              </button>
            )}
            {session?.planMode && (
              <span className="composer-mode-note">计划模式</span>
            )}
            <button
              type="button"
              className={`meta-chip target-chip ${
                computerTarget === 'host' ? 'host-target' : ''
              }`}
              disabled={!session || session.kind === 'delegated' || busy}
              onClick={() =>
                onComputerTargetChange(
                  computerTarget === 'host' ? 'agent' : 'host'
                )
              }
              title={
                session?.kind === 'delegated'
                  ? '委派会话固定使用隔离虚拟机；转为独立会话后才能切换'
                  : '切换电脑目标需要你的确认'
              }
            >
              <Monitor size={12} />
              {computerTarget === 'host' ? '当前 Windows' : 'Agent 虚拟机'}
            </button>
            <button
              type="button"
              className="meta-chip sync-chip"
              disabled={syncingModels}
              onClick={onSyncModels}
              title="从 Magpie 同步模型"
            >
              <RefreshCw size={12} className={syncingModels ? 'spin' : undefined} />
              同步
            </button>
            {selectedAgent && (
              <span className="meta-chip" title={selectedAgent.description}>
                <Bot size={12} />
                {selectedAgent.name}
              </span>
            )}
            {computerTarget === 'host' && (
              <span className="meta-chip danger">
                <Monitor size={12} />
                当前 Windows
              </span>
            )}
          </div>
        </div>
        <div className="chat-header-actions">
          {trendlumePreviewAvailable && (
            <>
              <button
                type="button"
                className="header-settings"
                title="视频制作配置（引擎、音色、工作流）"
                aria-label="打开视频制作配置"
                onClick={openTrendlumeProfile}
              >
                <Film size={16} />
              </button>
              <button
                type="button"
                className={`header-settings ${
                  trendlumePreviewOpen ? 'active' : ''
                }`}
                title={
                  trendlumePreviewOpen
                    ? '收起当前会话的视频任务'
                    : '打开当前会话的视频任务'
                }
                aria-label={
                  trendlumePreviewOpen
                    ? '收起当前会话的视频任务'
                    : '打开当前会话的视频任务'
                }
                aria-pressed={trendlumePreviewOpen}
                onClick={onToggleTrendlumePreview}
              >
                <PanelRight size={16} />
              </button>
            </>
          )}
          <button
            type="button"
            className="header-settings"
            title="打开设置"
            onClick={() => onOpenSettings()}
          >
            <Wrench size={16} />
          </button>
        </div>
      </header>

      <div className="message-feed" ref={feedRef} onScroll={handleFeedScroll}>
        {computerGrant && (
          <div className="grant-banner">
            <CheckCircle2 size={14} />
            <strong>电脑授权</strong>
            <span>
              {computerGrant.target === 'host' ? '当前 Windows' : 'Agent 虚拟机'} ·
              窗口 {computerGrant.windowId || '未指定'} · 到期{' '}
              {new Date(computerGrant.expiresAt).toLocaleTimeString()}
            </span>
            <button
              type="button"
              className="button subtle small"
              onClick={onRevokeComputerGrant}
            >
              撤销授权
            </button>
          </div>
        )}
        {messages.length === 0 ? (
          <div className="welcome">
            <div className="welcome-orbit">
              <div className="welcome-mark">H</div>
            </div>
            <div className="eyebrow">LOCAL-FIRST AI AGENT</div>
            <h2>你好，我是 {agentName}</h2>
            <p>
              {selectedAgent?.description ||
                '我可以对话、记住重要信息，并在你批准后读取文件、执行命令、控制浏览器或调用 MCP 工具。'}
            </p>
            {!provider && (
              <button
                type="button"
                className="button primary"
                onClick={() => onOpenSettings('providers')}
              >
                先配置模型
              </button>
            )}
            {provider && (
              <div className="suggestion-grid">
                {suggestions.map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion}
                    onClick={() => setInput(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="message-stack">
            {turns.map((turn, index) => (
              <ConversationTurnView
                key={turn.id}
                turn={turn}
                activeRunId={
                  index === turns.length - 1 ? activeRunId : null
                }
                runFinishedAt={
                  index === turns.length - 1
                    ? session?.runFinishedAt ?? null
                    : null
                }
                delegations={delegations}
                canBranch={!activeRunId}
                branching={branching}
                onBranch={onBranch}
                onPromote={onPromote}
                onStopRun={onStopRun}
              />
            ))}
          </div>
        )}
      </div>

      <div className="composer-wrap">
        {session?.runStatus === 'error' && session.runError && (
          <div className="task-run-banner error docked" role="alert">
            <ShieldAlert size={16} />
            <div>
              <strong>上次任务执行失败</strong>
              <span>{session.runError}</span>
            </div>
          </div>
        )}
        {session?.runStatus === 'interrupted' && (
          <div className="task-run-banner interrupted docked" role="status">
            <ShieldAlert size={16} />
            <div>
              <strong>上次任务被中断</strong>
              <span>
                {session.runError ??
                  '应用退出时任务尚未完成，可重新发送任务继续。'}
              </span>
            </div>
          </div>
        )}
        {composerError && <div className="inline-warning">{composerError}</div>}
        {!provider && (
          <div className="inline-warning">
            还没有配置模型。请先添加 DeepSeek 或其他 OpenAI 兼容服务。
          </div>
        )}
        <div className="composer-stack">
          {showScrollToBottom &&
            pendingQuestions.length === 0 &&
            pendingApprovals.length === 0 && (
              <button
                type="button"
                className="scroll-to-bottom"
                aria-label="回到底部"
                title="回到底部"
                onClick={scrollFeedToBottom}
              >
                <ArrowDown size={18} />
              </button>
            )}
          {pendingQuestions.length > 0 ? (
            <QuestionDock
              questions={pendingQuestions}
              onAnswer={onAnswerQuestion}
            />
          ) : (
            <ApprovalDock
              approvals={pendingApprovals}
              onApprove={(part, decision, runId) =>
                onApprove(part, decision, runId)
              }
            />
          )}
          <div
            className={`composer ${busy ? 'busy' : ''} ${
              dragActive ? 'drag-active' : ''
            }`}
            ref={composerRef}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
          {dragActive && (
            <div className="composer-drop-overlay" aria-hidden="true">
              <Upload size={22} />
              <strong>松开以添加图片、视频或文件</strong>
              <span>支持一次添加多个附件</span>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="composer-attachments">
              {attachments.map((attachment) => (
                <AttachmentBadge
                  key={attachment.id}
                  attachment={attachment}
                  onRemove={() => void removeAttachment(attachment)}
                />
              ))}
            </div>
          )}
          <textarea
            ref={textareaRef}
            value={input}
            placeholder={provider ? `给 ${agentName} 发消息…` : '请先配置模型'}
            rows={1}
            disabled={!ready}
            onChange={(event) => {
              const value = event.target.value
              setInput(value)
              setDismissedToken(null)
              updateToken(value, event.target.selectionStart)
            }}
            onSelect={(event) =>
              updateToken(
                event.currentTarget.value,
                event.currentTarget.selectionStart
              )
            }
            onPaste={(event) => void pasteFiles(event)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (
                activeItemCount > 0 &&
                (event.key === 'ArrowDown' || event.key === 'ArrowUp')
              ) {
                event.preventDefault()
                setMenuIndex((current) =>
                  event.key === 'ArrowDown'
                    ? (current + 1) % activeItemCount
                    : (current - 1 + activeItemCount) % activeItemCount
                )
                return
              }
              if (activeItemCount > 0 && event.key === 'Enter') {
                event.preventDefault()
                chooseActiveItem()
                return
              }
              if (event.key === 'Escape' && (fileToken || slashToken)) {
                event.preventDefault()
                const token = fileToken ?? slashToken
                if (token) {
                  setDismissedToken(
                    `${token.kind}:${token.start}:${token.query}`
                  )
                }
                closePickers()
                return
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void submit()
              }
            }}
          />

          {plusOpen && (
            <div className="composer-popover plus-popover" role="menu">
              {plusPanel === 'root' ? (
                <>
                  <div className="popover-label">添加到会话</div>
                  <button
                    type="button"
                    role="menuitem"
                    className="plus-menu-item"
                    onClick={() => {
                      setPlusOpen(false)
                      void pickAttachments()
                    }}
                  >
                    <span className="plus-menu-icon">
                      <Paperclip size={16} />
                    </span>
                    <span>
                      <strong>添加文件</strong>
                    <small>文本、图片、音频（MP3/WAV）、视频、PDF、Office 文档</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={`plus-menu-item ${session?.goal ? 'active' : ''}`}
                    disabled={!session || busy}
                    onClick={openGoal}
                  >
                    <span className="plus-menu-icon">
                      <Target size={16} />
                    </span>
                    <span>
                      <strong>{session?.goal ? '编辑目标' : '设置目标'}</strong>
                      <small>
                        {session?.goal
                          ? truncateMiddle(session.goal, 44)
                          : '让 Agent 持续围绕一个结果工作'}
                      </small>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={Boolean(session?.planMode)}
                    className={`plus-menu-item ${
                      session?.planMode ? 'active' : ''
                    }`}
                    disabled={!session || busy}
                    onClick={() => {
                      if (session) onPlanModeChange(!session.planMode)
                      setPlusOpen(false)
                    }}
                  >
                    <span className="plus-menu-icon">
                      <ListTodo size={16} />
                    </span>
                    <span>
                      <strong>
                        {session?.planMode ? '退出计划模式' : '进入计划模式'}
                      </strong>
                      <small>只读分析，不修改文件或执行命令</small>
                    </span>
                    {session?.planMode && <Check size={14} />}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="plus-menu-item"
                    disabled={!session || busy}
                    onClick={() => {
                      setPlusOpen(false)
                      void onCompact()
                    }}
                  >
                    <span className="plus-menu-icon">
                      <Minimize2 size={16} />
                    </span>
                    <span>
                      <strong>压缩上下文</strong>
                      <small>保留原始消息，仅整理较早内容</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="plus-menu-item"
                    disabled={!session || busy}
                    onClick={() => {
                      setPlusOpen(false)
                      void onExport()
                    }}
                  >
                    <span className="plus-menu-icon">
                      <Download size={16} />
                    </span>
                    <span>
                      <strong>导出会话</strong>
                      <small>下载消息、工具记录和附件 ZIP</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="plus-menu-item"
                    onClick={openFeedback}
                  >
                    <span className="plus-menu-icon">
                      <MessageSquare size={16} />
                    </span>
                    <span>
                      <strong>提交反馈</strong>
                      <small>仅保存本地，不含对话或密钥</small>
                    </span>
                  </button>
                  <div className="plus-menu-separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="plus-menu-item compact"
                    disabled={!session || busy}
                    onClick={() => setPlusPanel('permission')}
                  >
                    <span className="plus-menu-icon">
                      <SlidersHorizontal size={16} />
                    </span>
                    <span>
                      <strong>权限</strong>
                    </span>
                    <small className="plus-menu-value">{permission.name}</small>
                    <ChevronRight size={14} />
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="plus-menu-item compact"
                    disabled={!provider || busy}
                    onClick={() => setPlusPanel('model')}
                  >
                    <span className="plus-menu-icon">
                      <Cpu size={16} />
                    </span>
                    <span>
                      <strong>模型</strong>
                    </span>
                    <small className="plus-menu-value">
                      {truncateMiddle(currentModel || '未配置', 25)}
                    </small>
                    <ChevronRight size={14} />
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="plus-menu-item compact"
                    onClick={() => {
                      setPlusOpen(false)
                      onOpenLogs()
                    }}
                  >
                    <span className="plus-menu-icon">
                      <FolderOpen size={16} />
                    </span>
                    <span>
                      <strong>打开日志目录</strong>
                    </span>
                  </button>
                </>
              ) : plusPanel === 'permission' ? (
                <>
                  <button
                    type="button"
                    className="popover-back"
                    onClick={() => setPlusPanel('root')}
                  >
                    <ArrowLeft size={14} />
                    权限
                  </button>
                  {permissionOptions.map((option) => {
                    const Icon = option.icon
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={option.id === permissionMode}
                        className={`plus-menu-item permission-choice ${option.id} ${
                          option.id === permissionMode ? 'active' : ''
                        }`}
                        onClick={() => choosePermissionFromMenu(option.id)}
                      >
                        <span className="plus-menu-icon">
                          <Icon size={16} />
                        </span>
                        <span>
                          <strong>{option.name}</strong>
                          <small>{option.description}</small>
                        </span>
                        {option.id === permissionMode && <Check size={14} />}
                      </button>
                    )
                  })}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="popover-back"
                    onClick={() => setPlusPanel('root')}
                  >
                    <ArrowLeft size={14} />
                    模型
                  </button>
                  {modelOptions.size === 0 ? (
                    <div className="popover-empty">当前 Provider 没有模型</div>
                  ) : (
                    [...modelOptions.entries()].map(([id, name]) => (
                      <button
                        key={id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={id === currentModel}
                        className={`plus-menu-item model-choice ${
                          id === currentModel ? 'active' : ''
                        }`}
                        onClick={() => {
                          onModelChange(id)
                          setPlusOpen(false)
                        }}
                      >
                        <span className="plus-menu-icon">
                          <Bot size={16} />
                        </span>
                        <span>
                          <strong>{name}</strong>
                          <small>{id}</small>
                        </span>
                        {id === currentModel && <Check size={14} />}
                      </button>
                    ))
                  )}
                </>
              )}
            </div>
          )}

          {fileToken && (
            <div className="composer-popover mention-popover" role="listbox">
              <div className="popover-title">
                <AtSign size={14} />
                引用工作区文件
                <span>{fileToken.query || '全部'}</span>
              </div>
              {fileLoading ? (
                <div className="popover-empty">
                  <LoaderCircle size={14} className="spin" />
                  正在查找文件
                </div>
              ) : fileMatches.length === 0 ? (
                <div className="popover-empty">
                  <Search size={14} />
                  {session ? '没有找到可引用的文件' : '请先创建或选择会话'}
                </div>
              ) : (
                <div className="popover-list">
                  {fileMatches.map((match, index) => (
                    <button
                      key={match.path}
                      type="button"
                      role="option"
                      aria-selected={index === menuIndex}
                      className={`mention-item ${
                        index === menuIndex ? 'active' : ''
                      }`}
                      onMouseEnter={() => setMenuIndex(index)}
                      onClick={() => void chooseFile(match)}
                    >
                      <span className="mention-icon">
                        {match.kind === 'image' ? (
                          <ImageIcon size={15} />
                        ) : (
                          <FileText size={15} />
                        )}
                      </span>
                      <span className="mention-copy">
                        <strong>{match.name}</strong>
                        <small>{match.path}</small>
                      </span>
                      <small>{fileSize(match.size)}</small>
                    </button>
                  ))}
                </div>
              )}
              <div className="popover-footer">
                <span>↑↓ 选择</span>
                <span>Enter 引用</span>
                <span>Esc 关闭</span>
              </div>
            </div>
          )}

          {slashToken && (
            <div className="composer-popover slash-popover" role="listbox">
              <div className="popover-title">
                <Command size={14} />
                指令与工具
                <span>{slashToken.query || '全部'}</span>
              </div>
              {slashItems.length === 0 ? (
                <div className="popover-empty">
                  {loadingTools ? (
                    <>
                      <LoaderCircle size={14} className="spin" />
                      正在读取工具
                    </>
                  ) : (
                    <>
                      <Search size={14} />
                      没有匹配项
                    </>
                  )}
                </div>
              ) : (
                <div className="popover-list">
                  {slashItems.map((item, index) => (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={index === menuIndex}
                      className={`slash-item ${
                        index === menuIndex ? 'active' : ''
                      }`}
                      onMouseEnter={() => setMenuIndex(index)}
                      onClick={() => chooseSlashItem(item)}
                    >
                      <span className="slash-icon">{item.icon}</span>
                      <span className="slash-copy">
                        <strong>{item.label}</strong>
                        <small>{item.description}</small>
                      </span>
                      <span className="slash-source">{item.source}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="popover-footer">
                <span>↑↓ 选择</span>
                <span>Enter 执行</span>
                <span>Esc 关闭</span>
              </div>
            </div>
          )}

          <div className="composer-toolbar">
            <div className="composer-toolbar-left">
              <button
                type="button"
                className={`composer-plus ${plusOpen ? 'active' : ''}`}
                aria-label="更多功能"
                aria-haspopup="menu"
                aria-expanded={plusOpen}
                title="添加文件、目标、计划等"
                disabled={!ready}
                onClick={() => {
                  setPlusOpen((open) => {
                    if (open) return false
                    setPermissionOpen(false)
                    setPlusPanel('root')
                    closePickers()
                    return true
                  })
                }}
              >
                <Plus size={18} />
              </button>
              <button
                type="button"
                className={`composer-chip goal ${session?.goal ? 'active' : ''}`}
                title={session?.goal ?? '设置当前会话的长期目标'}
                disabled={!session || busy}
                onClick={openGoal}
              >
                <Target size={13} />
                <span>
                  {session?.goal ? truncateMiddle(session.goal, 24) : '目标'}
                </span>
              </button>
              <button
                type="button"
                className={`composer-chip plan ${
                  session?.planMode ? 'active' : ''
                }`}
                title={
                  session?.planMode
                    ? '计划模式：只读分析与制定计划'
                    : '进入计划模式'
                }
                disabled={!session || busy}
                onClick={() => {
                  if (session) onPlanModeChange(!session.planMode)
                }}
              >
                <ListTodo size={13} />
                <span>{session?.planMode ? '计划中' : '计划'}</span>
              </button>
              {isCutAgent && (
                <button
                  type="button"
                  className="composer-chip video-profile"
                  title="使用 Remotion 制作动态文案和右下角原片画中画；请附上视频或提供工作区路径"
                  disabled={!session || busy}
                  onClick={prepareTalkPip}
                >
                  <Film size={13} />
                  <span>口播画中画</span>
                </button>
              )}
              {isCutAgent && (
                <button
                  type="button"
                  className="composer-chip video-profile"
                  title="为当前对话选择画幅、字幕、配音、音色与额外版本"
                  disabled={!selectedAgent || busy}
                  onClick={openVideoProfile}
                >
                  <SlidersHorizontal size={13} />
                  <span>剪辑配置</span>
                </button>
              )}
              {isVideoCreatorAgent && (
                <button
                  type="button"
                  className={`composer-chip video-profile ${
                    trendlumeProfileOpen || session?.trendlumeProfile
                      ? 'active'
                      : ''
                  }`}
                  title="为当前对话选择生成引擎、配音音色与 ComfyUI 工作流"
                  disabled={!session || busy}
                  onClick={openTrendlumeProfile}
                >
                  <SlidersHorizontal size={13} />
                  <span>制作配置</span>
                </button>
              )}
              <div className="permission-control composer-permission">
                <button
                  type="button"
                  className={`permission-trigger ${permissionMode}`}
                  aria-label={`对话权限：${permission.name}`}
                  aria-haspopup="menu"
                  aria-expanded={permissionOpen}
                  disabled={!session || busy}
                  onClick={() => {
                    setPlusOpen(false)
                    setPermissionOpen((current) => !current)
                  }}
                >
                  <PermissionIcon size={12} />
                  {permission.name}
                  <ChevronDown size={11} />
                </button>
                {permissionOpen && (
                  <div className="permission-menu" role="menu">
                    {permissionOptions.map((option) => {
                      const Icon = option.icon
                      return (
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={option.id === permissionMode}
                          className={`permission-option ${option.id} ${
                            option.id === permissionMode ? 'active' : ''
                          }`}
                          key={option.id}
                          onClick={() => {
                            setPermissionOpen(false)
                            if (option.id !== permissionMode) {
                              choosePermissionFromMenu(option.id)
                            }
                          }}
                        >
                          <span className="permission-option-icon">
                            <Icon size={14} />
                          </span>
                          <span className="permission-option-copy">
                            <strong>{option.name}</strong>
                            <small>{option.description}</small>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
              {provider && (
                <label className="composer-model" title="当前会话模型">
                  <Bot size={12} />
                  <select
                    aria-label="对话模型"
                    value={currentModel}
                    disabled={!session || busy}
                    onChange={(event) => onModelChange(event.target.value)}
                  >
                    {modelOptions.size === 0 && (
                      <option value="">未配置模型</option>
                    )}
                    {[...modelOptions.entries()].map(([value, label]) => (
                      <option value={value} key={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {provider && (
                <label className="composer-model" title="思考档位由所选模型服务支持；默认不发送该参数">
                  <select
                    aria-label="思考档位"
                    value={reasoningEffort ?? ''}
                    disabled={!session || busy}
                    onChange={(event) =>
                      onReasoningEffortChange((event.target.value || null) as ReasoningEffort | null)
                    }
                  >
                    <option value="">默认思考</option>
                    <option value="none">不思考</option>
                    <option value="minimal">最少思考</option>
                    <option value="low">低思考</option>
                    <option value="medium">中思考</option>
                    <option value="high">高思考</option>
                    <option value="xhigh">更高思考</option>
                    <option value="max">最大思考</option>
                  </select>
                </label>
              )}
            </div>
            <div className="composer-toolbar-right">
              {session?.planMode && (
                <span className="composer-mode-note">只读</span>
              )}
              {busy ? (
                <button
                  type="button"
                  className="send-button stop"
                  onClick={onStop}
                  title="停止生成"
                >
                  <Square size={15} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="button"
                  className="send-button"
                  disabled={!canSend}
                  onClick={() => void submit()}
                  title="发送"
                >
                  <ArrowUp size={18} />
                </button>
              )}
            </div>
          </div>
          </div>
        </div>
        <div className="composer-hint">
          <div className="composer-hint-left">
            <span>
              <Command size={10} /> / 调用工具
            </span>
            <span>
              <AtSign size={10} /> @ 引用文件
            </span>
            <span>
              <ImageIcon size={10} /> Ctrl + V 粘贴图片/视频
            </span>
            <span>Enter 发送 · Shift + Enter 换行</span>
          </div>
          <span>{permission.description}</span>
        </div>
      </div>

      {videoProfileOpen && session && selectedAgent && (
        <div
          className="composer-dialog-backdrop"
          onPointerDown={() => setVideoProfileOpen(false)}
        >
          <div
            className="composer-dialog video-config-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="video-profile-dialog-title"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="composer-dialog-head">
              <span className="composer-dialog-icon">
                <SlidersHorizontal size={18} />
              </span>
              <div>
                <h2 id="video-profile-dialog-title">当前对话剪辑配置</h2>
                <p>
                  仅作用于这个 CutAgent 对话。未单独修改时继承
                  {selectedAgent.name} 的默认参数；Autovideo 仍会在生成计划前返回预览和费用。
                </p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="关闭剪辑配置"
                onClick={() => setVideoProfileOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="video-config-scroll">
              <VideoProfileEditor
                value={
                  videoProfileDraft ??
                  session.videoProfile ??
                  selectedAgent.videoProfile ??
                  createDefaultCutOutputProfile()
                }
                onChange={setVideoProfileDraft}
                disabled={videoProfileSaving}
                description="用于当前对话生成计划和返工；未单独修改时继承 CutAgent 默认值。"
              />
            </div>
            {videoProfileError && (
              <div className="form-message error">{videoProfileError}</div>
            )}
            <div className="composer-dialog-actions">
              <span>仅影响当前对话的后续计划，不会修改正在运行的任务</span>
              <button
                type="button"
                className="button subtle"
                disabled={videoProfileSaving}
                onClick={() => setVideoProfileOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="button primary"
                disabled={videoProfileSaving || !videoProfileDraft}
                onClick={() => void saveVideoProfile()}
              >
                {videoProfileSaving ? '保存中…' : '保存剪辑配置'}
              </button>
            </div>
          </div>
        </div>
      )}

      {trendlumeProfileOpen && session && isVideoCreatorAgent && (
        <div
          className="composer-dialog-backdrop"
          onPointerDown={() => setTrendlumeProfileOpen(false)}
        >
          <div
            className="composer-dialog video-config-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="trendlume-profile-dialog-title"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="composer-dialog-head">
              <span className="composer-dialog-icon">
                <Film size={18} />
              </span>
              <div>
                <h2 id="trendlume-profile-dialog-title">当前对话制作配置</h2>
                <p>
                  仅作用于这个 VideoCreatorAgent 对话后续创建的新任务。每个对话可以独立选择
                  LLM、检索、配音音色、图像/视频引擎和 ComfyUI 工作流。
                </p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="关闭制作配置"
                onClick={() => setTrendlumeProfileOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="video-config-scroll">
              <TrendlumeProfileEditor
                value={trendlumeProfileDraft}
                onChange={setTrendlumeProfileDraft}
                disabled={trendlumeProfileSaving}
              />
            </div>
            {trendlumeProfileError && (
              <div className="form-message error">{trendlumeProfileError}</div>
            )}
            <div className="composer-dialog-actions">
              <span>
                已创建的视频任务可在 Trendlume 任务页单独修改；正在运行的任务不受影响
              </span>
              <button
                type="button"
                className="button subtle"
                disabled={trendlumeProfileSaving}
                onClick={() => setTrendlumeProfileOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="button primary"
                disabled={trendlumeProfileSaving || !trendlumeProfileDraft}
                onClick={() => void saveTrendlumeProfile()}
              >
                {trendlumeProfileSaving ? '保存中…' : '保存制作配置'}
              </button>
            </div>
          </div>
        </div>
      )}

      {goalOpen && (
        <div
          className="composer-dialog-backdrop"
          onPointerDown={() => setGoalOpen(false)}
        >
          <div
            className="composer-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="goal-dialog-title"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="composer-dialog-head">
              <span className="composer-dialog-icon">
                <Target size={18} />
              </span>
              <div>
                <h2 id="goal-dialog-title">当前会话目标</h2>
                <p>目标会加入系统上下文，最多 4000 字。</p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="关闭目标设置"
                onClick={() => setGoalOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <textarea
              autoFocus
              value={goalDraft}
              maxLength={4_000}
              rows={6}
              placeholder="例如：把当前项目的登录流程改成支持邮箱验证码，并补齐测试。"
              onChange={(event) => setGoalDraft(event.target.value)}
            />
            <div className="composer-dialog-actions">
              <span>{goalDraft.length} / 4000</span>
              <button
                type="button"
                className="button subtle"
                disabled={goalSaving || !session?.goal}
                onClick={() => setGoalDraft('')}
              >
                清除目标
              </button>
              <button
                type="button"
                className="button primary"
                disabled={goalSaving}
                onClick={() => void saveGoal()}
              >
                {goalSaving ? '保存中…' : '保存目标'}
              </button>
            </div>
          </div>
        </div>
      )}

      {feedbackOpen && (
        <div
          className="composer-dialog-backdrop"
          onPointerDown={() => setFeedbackOpen(false)}
        >
          <div
            className="composer-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="feedback-dialog-title"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="composer-dialog-head">
              <span className="composer-dialog-icon">
                <MessageSquare size={18} />
              </span>
              <div>
                <h2 id="feedback-dialog-title">提交反馈</h2>
                <p>反馈仅保存在本机，不会上传对话、附件或密钥。</p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="关闭反馈"
                onClick={() => setFeedbackOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <textarea
              autoFocus
              value={feedbackDraft}
              maxLength={4_000}
              rows={6}
              placeholder="描述遇到的问题、期望的行为或改进建议…"
              onChange={(event) => setFeedbackDraft(event.target.value)}
            />
            <div className="composer-dialog-actions">
              <span>{feedbackDraft.length} / 4000</span>
              <button
                type="button"
                className="button subtle"
                onClick={() => setFeedbackOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="button primary"
                disabled={feedbackSaving}
                onClick={() => void saveFeedbackDraft()}
              >
                {feedbackSaving ? '保存中…' : '保存反馈'}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedTool && (
        <div
          className="composer-dialog-backdrop"
          onPointerDown={() => setSelectedTool(null)}
        >
          <div
            className="composer-dialog tool-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tool-dialog-title"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="composer-dialog-head">
              <span className="composer-dialog-icon">
                <Wrench size={18} />
              </span>
              <div>
                <h2 id="tool-dialog-title">{selectedTool.displayName}</h2>
                <p>
                  {selectedTool.description || '填写参数后直接执行当前会话工具。'}
                </p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="关闭工具参数"
                onClick={() => setSelectedTool(null)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="tool-form">
              {toolProperties(selectedTool).length === 0 ? (
                <label className="tool-field">
                  <span>JSON 参数</span>
                  <textarea
                    className="mono-input"
                    rows={6}
                    value={toolRawJson}
                    onChange={(event) => setToolRawJson(event.target.value)}
                  />
                </label>
              ) : (
                toolProperties(selectedTool).map(([key, property]) => {
                  const required = (
                    (selectedTool.inputSchema as ToolFormSchema).required ?? []
                  ).includes(key)
                  const value = toolValues[key] ?? ''
                  if (property.type === 'boolean') {
                    return (
                      <label className="tool-field checkbox" key={key}>
                        <input
                          type="checkbox"
                          checked={Boolean(value)}
                          onChange={(event) =>
                            setToolValues((current) => ({
                              ...current,
                              [key]: event.target.checked
                            }))
                          }
                        />
                        <span>{key}</span>
                        {property.description && (
                          <small>{property.description}</small>
                        )}
                      </label>
                    )
                  }
                  if (property.enum) {
                    return (
                      <label className="tool-field" key={key}>
                        <span>
                          {key}
                          {required ? ' *' : ''}
                        </span>
                        <select
                          value={String(value)}
                          onChange={(event) =>
                            setToolValues((current) => ({
                              ...current,
                              [key]: event.target.value
                            }))
                          }
                        >
                          <option value="">请选择</option>
                          {property.enum.map((option) => (
                            <option key={String(option)} value={String(option)}>
                              {String(option)}
                            </option>
                          ))}
                        </select>
                        {property.description && (
                          <small>{property.description}</small>
                        )}
                      </label>
                    )
                  }
                  if (
                    property.type === 'object' ||
                    property.type === 'array'
                  ) {
                    return (
                      <label className="tool-field" key={key}>
                        <span>
                          {key}
                          {required ? ' *' : ''}
                        </span>
                        <textarea
                          className="mono-input"
                          rows={4}
                          placeholder={
                            property.type === 'array'
                              ? 'JSON 数组，例如 []'
                              : 'JSON 对象，例如 {}'
                          }
                          value={String(value)}
                          onChange={(event) =>
                            setToolValues((current) => ({
                              ...current,
                              [key]: event.target.value
                            }))
                          }
                        />
                        {property.description && (
                          <small>{property.description}</small>
                        )}
                      </label>
                    )
                  }
                  return (
                    <label className="tool-field" key={key}>
                      <span>
                        {key}
                        {required ? ' *' : ''}
                      </span>
                      <input
                        type={
                          property.type === 'integer' ||
                          property.type === 'number'
                            ? 'number'
                            : 'text'
                        }
                        value={String(value)}
                        onChange={(event) =>
                          setToolValues((current) => ({
                            ...current,
                            [key]: event.target.value
                          }))
                        }
                      />
                      {property.description && (
                        <small>{property.description}</small>
                      )}
                    </label>
                  )
                })
              )}
              {toolError && <div className="form-message error">{toolError}</div>}
            </div>
            <div className="composer-dialog-actions">
              <span>工具调用会遵循当前权限与审批策略</span>
              <button
                type="button"
                className="button subtle"
                onClick={() => setSelectedTool(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="button primary"
                onClick={submitTool}
              >
                执行工具
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
