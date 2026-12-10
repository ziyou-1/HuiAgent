import { createHash, randomUUID } from 'node:crypto'
import {
  generateText,
  jsonSchema,
  streamText,
  tool,
  type JSONSchema7,
  type ToolSet
} from 'ai'
import type {
  AgentProfile,
  AgentToolOption,
  ApprovalDecision,
  ApprovalInput,
  ChatEvent,
  ChatDirectToolInput,
  ChatMessage,
  ChatSendInput,
  ChatSendResult,
  CutOutputProfileSettings,
  DelegationRef,
  MessagePart,
  PermissionMode,
  Session,
  TrendlumeGenerationProfile,
  ToolPart,
  UserQuestion,
  UserQuestionAnswerInput
} from '@shared/contracts'
import {
  DEFAULT_SESSION_TITLE,
  MAX_AGENT_MODEL_STEPS,
  MAX_AGENT_RUN_MS,
  MAX_PROMPT_SUMMARY_CHARS,
  SUMMARY_KEEP_MESSAGES,
  SUMMARY_TRIGGER_MESSAGES
} from '@shared/defaults'
import type { ComputerManager } from '../computer/computer-manager'
import {
  countEffectiveComputerActions,
  parseComputerActInput
} from '../computer/computer-actions'
import type { AttachmentService } from '../attachments/attachment-service'
import type { BrowserManager } from '../browser/browser-manager'
import type { HuiDatabase } from '../db/database'
import type { GitManager } from '../git/git-manager'
import type { ImageManager } from '../images/image-manager'
import type { LspManager } from '../lsp/lsp-manager'
import type { McpManager } from '../mcp/mcp-manager'
import type { MemoryService } from '../memory/memory-service'
import type { OfficeManager } from '../office/office-manager'
import type { PluginManager } from '../plugins/plugin-manager'
import {
  describeProviderError,
  type ProviderService
} from '../providers/provider-service'
import type { SkillManager } from '../skills/skill-manager'
import type { TerminalManager } from '../terminal/terminal-manager'
import { getComputerTools } from '../tools/computer-tools'
import { ToolExecutionError } from '../tools/errors'
import { getLocalTools } from '../tools/local-tools'
import { getAudioTools } from '../tools/audio-tools'
import type { ToolExecutionContext, ToolSpec } from '../tools/types'
import { AgentProfileService } from './agent-profile-service'
import { ApprovalManager } from './approval-manager'
import { CommandAuditService } from './command-audit'
import { QuestionManager } from './question-manager'
import {
  AgentContextBuilder,
  estimateMessageTokens,
  type AgentContextConfig
} from './context-builder'
import { messageToPromptText } from './model-messages'
import { toolNeedsApproval } from './permission-policy'
import { normalizeToolInput, toolInputProblem } from './tool-input'
import { isToolAllowedInPlanMode } from './plan-mode'
import { isToolAllowed, toToolOption, toolAccessKey } from './tool-access'
import {
  REPEATED_TOOL_CALL_LIMIT,
  ToolLoopGuard
} from './tool-loop-guard'
import type { WebService } from '../web/web-service'
import type { VideoRuntime } from '../video/video-runtime'
import { CUT_AGENT_NAME } from '../video/tool-keys'
import type { TrendlumeRuntime } from '../trendlume/trendlume-runtime'
import { getVideoStudioTools } from '../video-studio/tools'
import {
  VIDEO_CREATOR_AGENT_NAME,
  VIDEO_CREATOR_VOICE_GUIDANCE
} from '../trendlume/tool-keys'

const COMPUTER_GRANT_IDLE_MS = 5 * 60_000
const COMPUTER_GRANT_MAX_MS = 15 * 60_000
const SUMMARY_TOKEN_TRIGGER = 30_000
const RUN_SUMMARY_INTERVAL_STEPS = 20

const GUI_COMMAND_PATTERN =
  /\b(SendKeys|mouse_event|SetCursorPos|SetForegroundWindow|CopyFromScreen|UIAutomation|pyautogui|AutoIt|nircmd)\b|Add-Type[\s\S]{0,400}user32/i

interface ActiveRun {
  runId: string
  rootRunId: string
  parentRunId: string | null
  rootSessionId: string
  sessionId: string
  agentProfileId: string | null
  agentName: string
  permissionMode: PermissionMode
  isRoot: boolean
  isDelegated: boolean
  controller: AbortController
  loopGuard: ToolLoopGuard
  delegationCount: number
  taskMessage?: ChatMessage
}

interface ComputerTaskGrant {
  runId: string
  sessionId: string
  target: 'host' | 'agent'
  windowId: string | null
  pid: number | null
  expiresAt: number
  absoluteExpiresAt: number
}

interface ComputerRunGuard {
  lastFingerprint: string
  repeated: number
}

interface AgentExecutionConfig {
  agentProfileId: string | null
  agentName: string
  systemPrompt: string
  workspacePath: string | null
  isRoot: boolean
  isDelegated: boolean
  canDelegate: boolean
  ownerAgentId: string | null
  allowedTools: string[] | null
  permissionMode: PermissionMode
  planMode: boolean
  videoProfile: CutOutputProfileSettings | null
  trendlumeProfile: TrendlumeGenerationProfile | null
  model: ReturnType<ProviderService['getModel']>
  maxOutputTokens?: number
}

type ChatEventPayload =
  | { type: 'run-start'; userMessage: ChatMessage }
  | { type: 'run-progress'; step: number }
  | { type: 'assistant-start'; message: ChatMessage }
  | { type: 'text-delta'; messageId: string; delta: string }
  | { type: 'message-update'; message: ChatMessage }
  | { type: 'message-appended'; message: ChatMessage }
  | { type: 'run-complete' }
  | { type: 'run-cancelled' }
  | { type: 'run-error'; error: string }
  | {
      type: 'computer-grant'
      target: 'host' | 'agent'
      windowId: string
      expiresAt: string
    }
  | { type: 'computer-grant-revoked'; target: 'host' | 'agent' }

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error &&
      (error.name === 'AbortError' || error.message === 'Aborted')) ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

function describeRunError(error: unknown): string {
  const message = describeProviderError(error)
  if (/input_audio|audio media type|音频输入|audio input/i.test(message)) {
    return `当前模型不支持直接音频输入。请改用 audio_analyze 工具识别音频；如工具不可用，请检查本机音频运行时。${message}`
  }
  if (/image|vision|multimodal|screenshot|图片|视觉|多模态/i.test(message)) {
    return `当前模型不支持或拒绝图片输入。请在当前会话切换到支持视觉输入的模型后重试。${message}`
  }
  return message
}

function inputRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('委派参数必须是对象')
  }
  return input as Record<string, unknown>
}

function inputText(
  input: Record<string, unknown>,
  key: string,
  maxLength: number
): string {
  const value = input[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少 ${key}`)
  const text = value.trim()
  if (text.length > maxLength) throw new Error(`${key} 不能超过 ${maxLength} 字符`)
  return text
}

export class AgentRuntime {
  private readonly activeRuns = new Map<string, ActiveRun>()
  private readonly approvals = new ApprovalManager()
  private readonly questions = new QuestionManager()
  private readonly computerGrants = new Map<string, ComputerTaskGrant>()
  private readonly runGuards = new Map<string, ComputerRunGuard>()
  private readonly contextBuilder: AgentContextBuilder
  private readonly commandAudit: CommandAuditService
  private readonly commandAuditDir: string

  constructor(
    private readonly db: HuiDatabase,
    private readonly providers: ProviderService,
    private readonly attachments: AttachmentService,
    private readonly memory: MemoryService,
    private readonly mcp: McpManager,
    private readonly plugins: PluginManager,
    private readonly skills: SkillManager,
    private readonly computer: ComputerManager,
    private readonly agentProfiles: AgentProfileService,
    private readonly browser: BrowserManager,
    private readonly web: WebService,
    private readonly images: ImageManager,
    private readonly lsp: LspManager,
    private readonly office: OfficeManager,
    private readonly terminal: TerminalManager,
    private readonly git: GitManager,
    private readonly video: VideoRuntime,
    private readonly trendlume: TrendlumeRuntime,
    private readonly emit: (event: ChatEvent) => void
  ) {
    this.contextBuilder = new AgentContextBuilder(
      db,
      memory,
      plugins,
      skills,
      attachments
    )
    this.commandAuditDir =
      process.env.HUIAGENT_DATA_DIR?.trim() || 'D:\\HuiAgent\\Data'
    this.commandAudit = new CommandAuditService(this.commandAuditDir)
  }

  async send(input: ChatSendInput): Promise<ChatSendResult> {
    const text = input.text.trim()
    if (!text && !(input.attachmentIds?.length ?? 0)) {
      throw new Error('消息不能为空')
    }
    const session = this.db.getSession(input.sessionId)
    if (!session) throw new Error('会话不存在')
    const execution = this.resolveExecution(session)
    for (const run of this.activeRuns.values()) {
      if (run.sessionId === session.id) {
        throw new Error('当前会话正在生成回复，请先停止')
      }
    }
    this.cancelStalePendingApprovals(session.id)

    const attachments = await this.attachments.finalize(
      input.attachmentIds ?? [],
      session.id
    )
    const parts: MessagePart[] = []
    if (text) parts.push({ type: 'text', text })
    for (const attachment of attachments) {
      parts.push({ type: 'attachment', attachment })
    }
    const userMessage = this.db.addMessage(session.id, 'user', parts)
    if (session.title === DEFAULT_SESSION_TITLE) {
      const titleSource = text || attachments.map((item) => item.name).join('、')
      this.db.renameSession(
        session.id,
        titleSource.replace(/\s+/g, ' ').slice(0, 32)
      )
    }

    const runId = randomUUID()
    const run: ActiveRun = {
      runId,
      rootRunId: runId,
      parentRunId: null,
      rootSessionId: session.id,
      sessionId: session.id,
      agentProfileId: session.agentProfileId,
      agentName: execution.agentName,
      permissionMode: execution.permissionMode,
      isRoot: execution.isRoot,
      isDelegated: false,
      controller: new AbortController(),
      loopGuard: new ToolLoopGuard(),
      delegationCount: 0,
      taskMessage: userMessage
    }
    this.activeRuns.set(runId, run)
    this.runGuards.set(runId, {
      lastFingerprint: '',
      repeated: 0
    })
    this.db.startSessionRun(run.sessionId)
    this.emitRun(run, {
      type: 'run-start',
      userMessage
    })
    const contextText =
      text ||
      attachments
        .map((item) => `${item.name}\n${item.text ?? ''}`)
        .join('\n\n')
        .slice(0, 4_000)
    void this.runRoot(run, contextText, execution)
    return { runId }
  }

  approve(input: ApprovalInput): void {
    if (!this.activeRuns.has(input.runId)) throw new Error('当前任务已结束')
    this.approvals.resolve(input.runId, input.toolCallId, input.decision)
  }

  answerQuestion(input: UserQuestionAnswerInput): void {
    if (!this.activeRuns.has(input.runId)) throw new Error('当前任务已结束')
    this.questions.resolve(input.runId, input.toolCallId, input.answer)
  }

  async runTool(input: ChatDirectToolInput): Promise<ChatSendResult> {
    const session = this.db.getSession(input.sessionId)
    if (!session) throw new Error('会话不存在')
    if (this.isSessionActive(session.id)) {
      throw new Error('当前会话正在运行，请先停止')
    }
    this.cancelStalePendingApprovals(session.id)
    const execution = this.resolveExecution(session)
    const runId = randomUUID()
    const run: ActiveRun = {
      runId,
      rootRunId: runId,
      parentRunId: null,
      rootSessionId: session.id,
      sessionId: session.id,
      agentProfileId: session.agentProfileId,
      agentName: execution.agentName,
      permissionMode: execution.permissionMode,
      isRoot: execution.isRoot,
      isDelegated: false,
      controller: new AbortController(),
      loopGuard: new ToolLoopGuard(),
      delegationCount: 0
    }
    const spec = this.collectTools(run, '', execution).find(
      (item) => toolAccessKey(item) === input.toolKey
    )
    if (!spec || spec.source === 'agent') {
      throw new Error('工具不可用或未被当前会话授权')
    }
    if (execution.planMode && !isToolAllowedInPlanMode(spec)) {
      throw new Error('计划模式为只读，不能执行该工具')
    }
    const inputText = `直接调用工具：${spec.displayName}`
    const userMessage = this.db.addMessage(session.id, 'user', [
      { type: 'text', text: inputText }
    ])
    const toolCallId = randomUUID()
    const toolPart: ToolPart = {
      type: 'tool',
      toolCallId,
      toolName: spec.name,
      displayName: spec.displayName,
      source: spec.source,
      risk: spec.risk,
      input: input.input,
      summary: spec.describeInput?.(input.input),
      target: spec.target,
      status: 'pending'
    }
    const message = this.db.addMessage(session.id, 'assistant', [toolPart])
    this.activeRuns.set(runId, run)
    this.runGuards.set(runId, {
      lastFingerprint: '',
      repeated: 0
    })
    this.db.startSessionRun(run.sessionId)
    this.emitRun(run, {
      type: 'run-start',
      userMessage
    })
    this.emitRun(run, { type: 'assistant-start', message })

    try {
      await this.executeDirectTool(run, execution, message, toolPart, spec)
      this.db.touchSession(session.id)
      this.db.finishSessionRun(session.id, 'completed')
      this.emitRun(run, { type: 'run-complete' })
    } catch (error) {
      if (isAbortError(error)) {
        this.db.finishSessionRun(session.id, 'cancelled')
        this.emitRun(run, { type: 'run-cancelled' })
      } else {
        toolPart.status = 'error'
        toolPart.error = describeRunError(error)
        this.db.updateMessage(message)
        this.db.finishSessionRun(session.id, 'error', toolPart.error)
        this.emitRun(run, {
          type: 'message-update',
          message: structuredClone(message)
        })
        this.emitRun(run, { type: 'run-error', error: toolPart.error })
      }
    } finally {
      this.revokeComputerGrant(run.runId)
      this.runGuards.delete(run.runId)
      this.activeRuns.delete(run.runId)
    }
    return { runId }
  }

  async compact(sessionId: string): Promise<Session> {
    const session = this.db.getSession(sessionId)
    if (!session) throw new Error('会话不存在')
    if (this.isSessionActive(sessionId)) {
      throw new Error('当前会话正在运行，请先停止后再压缩')
    }
    const execution = this.resolveExecution(session)
    await this.summarizeSession(sessionId, execution.model, true)
    const updated = this.db.getSession(sessionId)
    if (!updated) throw new Error('会话不存在')
    return updated
  }

  isSessionActive(sessionId: string): boolean {
    for (const run of this.activeRuns.values()) {
      if (run.sessionId === sessionId || run.rootSessionId === sessionId) {
        return true
      }
    }
    return false
  }

  private cancelStalePendingApprovals(sessionId: string): void {
    for (const message of this.db.getMessages(sessionId)) {
      let changed = false
      for (const part of message.parts) {
        if (
          part.type === 'tool' &&
          part.status === 'pending' &&
          part.awaitingApproval
        ) {
          part.status = 'cancelled'
          part.awaitingApproval = false
          part.error = '审批请求已失效：该任务已结束或 HuiAgent 已重启'
          changed = true
        }
        if (
          part.type === 'tool' &&
          part.status === 'running' &&
          part.awaitingQuestion
        ) {
          part.status = 'cancelled'
          delete part.awaitingQuestion
          part.error = '提问已失效：该任务已结束或 HuiAgent 已重启'
          changed = true
        }
      }
      if (changed) this.db.updateMessage(message)
    }
  }

  revokeComputerGrant(runId: string): void {
    const grant = this.computerGrants.get(runId)
    if (!grant) return
    this.computerGrants.delete(runId)
    const active = this.activeRuns.get(runId)
    this.emit({
      type: 'computer-grant-revoked',
      target: grant.target,
      runId,
      sessionId: grant.sessionId,
      rootSessionId: active?.rootSessionId ?? grant.sessionId,
      rootRunId: active?.rootRunId ?? runId,
      parentRunId: active?.parentRunId ?? null,
      agentProfileId: active?.agentProfileId ?? null,
      agentName: active?.agentName ?? ''
    })
  }

  async revokeComputerGrantsForSession(sessionId: string): Promise<void> {
    for (const [runId, grant] of this.computerGrants) {
      if (grant.sessionId === sessionId) this.revokeComputerGrant(runId)
    }
  }

  stop(runId: string): void {
    const target = this.activeRuns.get(runId)
    if (!target) return
    for (const run of this.activeRuns.values()) {
      if (run.runId !== runId && !(target.isRoot && run.rootRunId === runId)) {
        continue
      }
      this.approvals.cancelRun(run.runId)
      this.questions.cancelRun(run.runId)
      this.revokeComputerGrant(run.runId)
      run.controller.abort()
    }
  }

  stopAll(): void {
    for (const run of this.activeRuns.values()) {
      this.approvals.cancelRun(run.runId)
      this.questions.cancelRun(run.runId)
      this.revokeComputerGrant(run.runId)
      run.controller.abort()
    }
    this.activeRuns.clear()
  }

  getToolCatalog(workspacePath: string | null = null): AgentToolOption[] {
    const catalogWorkspace =
      workspacePath ?? '__huiagent_tool_catalog__'
    const specs = [
      ...getLocalTools(catalogWorkspace),
      ...this.memory.getTools(catalogWorkspace, '', null),
      ...this.mcp.getToolSpecs(),
      ...this.plugins.getToolSpecs(),
      ...this.browser.getTools(workspacePath ?? null, '__catalog__'),
      ...this.web.getTools(),
      ...this.images.getTools(workspacePath ?? null, 'ask'),
      ...this.lsp.getTools(workspacePath ?? null),
      ...this.office.getTools(workspacePath ?? null, 'ask'),
      ...this.terminal.getTools(workspacePath ?? null, 'ask', '__catalog__'),
      ...this.git.getTools(workspacePath ?? null, 'ask'),
      ...getComputerTools(this.computer, ''),
      ...this.video.getTools(workspacePath, '__tool_catalog__'),
      ...this.trendlume.getTools(workspacePath, '__tool_catalog__'),
      ...getVideoStudioTools({
        workspacePath,
        previewDir: this.video.previewDir,
        remotionProjectRoot: this.video.manager.getSettings().remotionProjectRoot,
        reviewDir: this.trendlume.reviewDir,
        trendlumeOutputDir: this.trendlume.getSettings().outputWorkspace
      })
    ]
    const seen = new Set<string>()
    return specs
      .filter((spec) => {
        const key = toolAccessKey(spec)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .map(toToolOption)
      .sort(
        (left, right) =>
          left.source.localeCompare(right.source) ||
          left.displayName.localeCompare(right.displayName)
      )
  }

  getSessionWorkspace(sessionId: string): string | null {
    const session = this.db.getSession(sessionId)
    if (!session) throw new Error('会话不存在')
    if (session.agentProfileId) {
      const profile = this.agentProfiles.get(session.agentProfileId)
      return session.workspacePath ?? profile?.workspacePath ?? null
    }
    return session.workspacePath ?? this.db.getSettings().workspacePath
  }

  getSessionTools(sessionId: string): AgentToolOption[] {
    const session = this.db.getSession(sessionId)
    if (!session) throw new Error('会话不存在')
    const execution = this.resolveExecution(session)
    const run: ActiveRun = {
      runId: 'tool-catalog',
      rootRunId: 'tool-catalog',
      parentRunId: null,
      rootSessionId: session.id,
      sessionId: session.id,
      agentProfileId: session.agentProfileId,
      agentName: execution.agentName,
      permissionMode: execution.permissionMode,
      isRoot: execution.isRoot,
      isDelegated: execution.isDelegated,
      controller: new AbortController(),
      loopGuard: new ToolLoopGuard(),
      delegationCount: 0
    }
    return this.collectTools(run, '', execution)
      .filter((spec) => spec.source !== 'agent')
      .map(toToolOption)
      .sort(
        (left, right) =>
          left.source.localeCompare(right.source) ||
          left.displayName.localeCompare(right.displayName)
      )
  }

  private emitRun(run: ActiveRun, payload: ChatEventPayload): void {
    this.emit({
      ...payload,
      runId: run.runId,
      sessionId: run.sessionId,
      rootSessionId: run.rootSessionId,
      rootRunId: run.rootRunId,
      parentRunId: run.parentRunId,
      agentProfileId: run.agentProfileId,
      agentName: run.agentName
    } as ChatEvent)
  }

  private async runRoot(
    run: ActiveRun,
    text: string,
    execution: AgentExecutionConfig
  ): Promise<void> {
    try {
      await this.execute(run, text, execution)
      this.db.touchSession(run.sessionId)
      await this.maybeSummarize(
        run.sessionId,
        execution.model,
        run.controller.signal
      )
      this.db.finishSessionRun(run.sessionId, 'completed')
      this.emitRun(run, { type: 'run-complete' })
    } catch (error) {
      if (isAbortError(error)) {
        this.db.finishSessionRun(run.sessionId, 'cancelled')
        this.emitRun(run, { type: 'run-cancelled' })
      } else {
        const message = describeRunError(error)
        this.db.finishSessionRun(run.sessionId, 'error', message)
        this.emitRun(run, {
          type: 'run-error',
          error: message
        })
      }
    } finally {
      this.revokeComputerGrant(run.runId)
      this.runGuards.delete(run.runId)
      this.activeRuns.delete(run.runId)
    }
  }

  private async execute(
    run: ActiveRun,
    currentUserText: string,
    execution: AgentExecutionConfig
  ): Promise<string> {
    const session = this.db.getSession(run.sessionId)
    if (!session) throw new Error('会话不存在')

    let step = 0
    const runStartedAt = Date.now()
    while (true) {
      step += 1
      if (run.controller.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      if (step > MAX_AGENT_MODEL_STEPS) {
        throw new Error(
          `单次运行已超过 ${MAX_AGENT_MODEL_STEPS} 个模型步骤的安全熔断阈值。任务可能仍在循环或范围过大；请缩小任务、补充明确阶段目标后重新开始。`
        )
      }
      if (Date.now() - runStartedAt > MAX_AGENT_RUN_MS) {
        throw new Error(
          `单次运行已超过 ${Math.round(MAX_AGENT_RUN_MS / 60_000)} 分钟的安全熔断阈值。请检查任务是否停滞，缩小范围后重新开始。`
        )
      }
      this.db.updateSessionRunProgress(run.sessionId, step)
      this.emitRun(run, {
        type: 'run-progress',
        step
      })
      const contextConfig: AgentContextConfig = {
        agentName: execution.agentName,
        systemPrompt: execution.systemPrompt,
        workspacePath: execution.workspacePath,
        isRoot: run.isRoot,
        isDelegated: run.isDelegated,
        canDelegate: execution.canDelegate,
        ownerAgentId: execution.ownerAgentId,
        activeTask: run.taskMessage
      }
      const context = await this.contextBuilder.build(
        run.sessionId,
        currentUserText,
        contextConfig
      )
      const toolSpecs = this.collectTools(run, currentUserText, execution)
      const toolMap = new Map(toolSpecs.map((spec) => [spec.name, spec]))
      const message = this.db.addMessage(run.sessionId, 'assistant', [])
      this.emitRun(run, { type: 'assistant-start', message })

      const aiTools = this.buildAiTools(toolSpecs)
      const result = streamText({
        model: execution.model,
        system: context.system,
        messages: context.messages,
        tools: Object.keys(aiTools).length > 0 ? aiTools : undefined,
        temperature: session.reasoningEffort === null
          ? (session.computerTarget === 'host' ? 0.2 : 0.4)
          : undefined,
        providerOptions: session.reasoningEffort === null
          ? undefined
          : { openaiCompatible: { reasoningEffort: session.reasoningEffort } },
        maxOutputTokens: execution.maxOutputTokens,
        maxRetries: 1,
        abortSignal: run.controller.signal
      })

      let text = ''
      let finishReason: string | undefined
      for await (const part of result.fullStream) {
        if (part.type === 'text-delta') {
          text += part.text
          let textPart = message.parts.find(
            (item): item is Extract<MessagePart, { type: 'text' }> =>
              item.type === 'text'
          )
          if (!textPart) {
            textPart = { type: 'text', text: '' }
            message.parts.push(textPart)
          }
          textPart.text = text
          this.emitRun(run, {
            type: 'text-delta',
            messageId: message.id,
            delta: part.text
          })
          continue
        }
        if (part.type === 'tool-call') {
          const spec = toolMap.get(part.toolName)
          const input = normalizeToolInput(part.input)
          const inputProblem = toolInputProblem(input)
          const toolPart: ToolPart = {
            type: 'tool',
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            displayName: spec?.displayName ?? part.toolName,
            source: spec?.source ?? 'local',
            risk: spec?.risk ?? 'read',
            input,
            summary: inputProblem ? undefined : spec?.describeInput?.(input),
            target: spec?.target,
            status: 'pending'
          }
          message.parts.push(toolPart)
          message.content = text
          this.db.updateMessage(message)
          this.emitRun(run, {
            type: 'message-update',
            message: structuredClone(message)
          })
          continue
        }
        if (part.type === 'error') throw part.error
        if (part.type === 'abort') {
          throw new DOMException('Aborted', 'AbortError')
        }
        if (part.type === 'finish') {
          finishReason = part.finishReason
        }
      }
      message.content = text
      this.db.updateMessage(message)
      this.emitRun(run, {
        type: 'message-update',
        message: structuredClone(message)
      })

      const toolParts = message.parts.filter(
        (part): part is ToolPart =>
          part.type === 'tool' && part.status === 'pending'
      )
      if (toolParts.length === 0) {
        if (!text.trim()) {
          throw new Error(
            `模型未返回回答或工具调用（结束原因：${finishReason ?? '未知'}）。请重试或切换模型。`
          )
        }
        return text
      }

      for (const toolPart of toolParts) {
        if (run.controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError')
        }
        const spec = toolMap.get(toolPart.toolName)
        if (!spec) {
          toolPart.status = 'error'
          toolPart.error = '模型调用了不存在的工具'
          this.db.updateMessage(message)
          this.emitRun(run, {
            type: 'message-update',
            message: structuredClone(message)
          })
          continue
        }
        const inputProblem = toolInputProblem(toolPart.input)
        if (inputProblem) {
          toolPart.status = 'error'
          toolPart.error = inputProblem
          this.db.updateMessage(message)
          this.emitRun(run, {
            type: 'message-update',
            message: structuredClone(message)
          })
          continue
        }

        const risk =
          spec.name === 'computer_act'
            ? this.computer.risk(toolPart.input, run.sessionId)
            : null
        if (risk) toolPart.approvalRisk = risk.risk

        if (run.isRoot && spec.name === 'run_command') {
          const command = this.commandText(toolPart.input)
          if (GUI_COMMAND_PATTERN.test(command)) {
            toolPart.status = 'error'
            toolPart.error =
              '已拒绝：run_command 不能在 GUI 任务中调用鼠标、键盘、屏幕捕获或 UIA 自动化原语。请使用 computer_observe / computer_act。'
            this.db.updateMessage(message)
            this.emitRun(run, {
              type: 'message-update',
              message: structuredClone(message)
            })
            continue
          }
        }

        if (spec.source === 'computer') {
          this.enforceComputerGuard(run, spec.name, toolPart.input)
        }

        if (risk && risk.risk !== 'safe') {
          const parsed = parseComputerActInput(toolPart.input)
          if (countEffectiveComputerActions(parsed.actions) > 1) {
            throw new Error(
              `风险等级为 ${risk.risk} 的电脑动作必须单步执行。请只提交一个动作，确认后再继续。`
            )
          }
        }

        const persistedSession = this.db.getSession(run.sessionId)
        if (!persistedSession) throw new Error('会话不存在')
        const needsApproval = await toolNeedsApproval(
          spec,
          execution.permissionMode,
          toolPart.input,
          risk?.risk ?? null
        )
        let decision: ApprovalDecision = 'allow'
        let grantUsed = false
        if (needsApproval) {
          const grant = this.usableComputerGrant(
            run,
            persistedSession,
            risk?.risk ?? null,
            spec.name
          )
          if (grant) {
            grantUsed = true
            grant.expiresAt = Math.min(
              Date.now() + COMPUTER_GRANT_IDLE_MS,
              grant.absoluteExpiresAt
            )
          } else {
            toolPart.awaitingApproval = true
            this.db.updateMessage(message)
            this.emitRun(run, {
              type: 'message-update',
              message: structuredClone(message)
            })
            try {
              decision = await this.approvals.request(
                run.runId,
                toolPart.toolCallId,
                run.controller.signal
              )
            } finally {
              toolPart.awaitingApproval = false
            }
            if (decision === 'allow-task') {
              const granted =
                spec.name === 'computer_act' &&
                risk?.risk === 'safe' &&
                this.createComputerGrant(run, persistedSession)
              if (!granted) {
                decision = 'allow'
              }
            }
          }
        }
        if (decision === 'deny') {
          toolPart.status = run.controller.signal.aborted
            ? 'cancelled'
            : 'denied'
          toolPart.error = run.controller.signal.aborted
            ? '工具调用已取消'
            : '用户拒绝了这次工具调用'
          this.db.updateMessage(message)
          this.emitRun(run, {
            type: 'message-update',
            message: structuredClone(message)
          })
          if (run.controller.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError')
          }
          continue
        }
        if (grantUsed || decision === 'allow-task') {
          toolPart.approvalScope = 'task'
        }
        if (spec.name === 'computer_act') {
          this.computer.setApprovalDecision(
            run.sessionId,
            grantUsed ? 'allow-task' : decision
          )
        }

        toolPart.status = 'running'
        this.emitRun(run, {
          type: 'message-update',
          message: structuredClone(message)
        })
        try {
          const result = await spec.execute(toolPart.input, {
            signal: run.controller.signal,
            toolCallId: toolPart.toolCallId,
            permissionMode: execution.permissionMode,
            approved: decision === 'allow' || decision === 'allow-task',
            sessionId: run.sessionId,
            runId: run.runId,
            auditCommand: this.commandAuditHandler(run),
            onDelegation: (delegation) => {
              toolPart.delegation = delegation
              this.db.updateMessage(message)
              this.emitRun(run, {
                type: 'message-update',
                message: structuredClone(message)
              })
            },
            onQuestion: this.questionHandler(run, message, toolPart)
          })
          if (typeof result === 'string') {
            toolPart.output = result
          } else {
            toolPart.output = result.output
            toolPart.attachments = result.attachments
            if (result.summary) toolPart.summary = result.summary
            if (result.target) toolPart.target = result.target
            if (result.videoJob) toolPart.videoJob = result.videoJob
          }
          toolPart.status = 'completed'
        } catch (error) {
          toolPart.status = 'error'
          toolPart.error = error instanceof Error ? error.message : String(error)
          if (error instanceof ToolExecutionError && error.attachments) {
            toolPart.attachments = error.attachments
          }
        }
        this.db.updateMessage(message)
        this.emitRun(run, {
          type: 'message-update',
          message: structuredClone(message)
        })
        this.enforceToolLoopGuard(run, toolPart)
      }
      if (step % RUN_SUMMARY_INTERVAL_STEPS === 0) {
        await this.maybeSummarize(
          run.sessionId,
          execution.model,
          run.controller.signal
        )
      }
    }
  }

  private enforceToolLoopGuard(run: ActiveRun, toolPart: ToolPart): void {
    const detection = run.loopGuard.record({
      toolName: toolPart.toolName,
      input: toolPart.input,
      status: toolPart.status,
      risk: toolPart.risk,
      output: toolPart.output,
      error: toolPart.error,
      attachments: toolPart.attachments
    })
    if (!detection) return
    if (detection.kind === 'unchanged-result') {
      throw new Error(
        `检测到 ${detection.repeats} 次无进展的工具结果（${toolPart.displayName}）：输入文件名或坐标在变化，但返回内容没有变化。任务已熔断，请换一种验证方式或先向用户报告失败。`
      )
    }
    throw new Error(
      `检测到连续 ${REPEATED_TOOL_CALL_LIMIT} 次完全相同的工具调用（${toolPart.displayName}），参数和结果均未变化。任务已停止，请调整执行方式后重试。`
    )
  }

  private commandAuditHandler(
    run: ActiveRun
  ): NonNullable<ToolExecutionContext['auditCommand']> {
    return async (entry) => {
      try {
        const summary = CommandAuditService.summarize(entry.command)
        await this.commandAudit.record({
          sessionId: run.sessionId,
          runId: run.runId,
          toolCallId: null,
          permissionMode: entry.permissionMode,
          workspace: entry.workspace,
          command: entry.command,
          destructive: summary.destructive,
          patterns: summary.patterns,
          exitCode: entry.exitCode,
          timedOut: entry.timedOut,
          outputChars: entry.outputChars,
          error: entry.error
        })
      } catch {
        // Audit failures must never block the tool call itself.
      }
    }
  }

  private questionHandler(
    run: ActiveRun,
    message: ChatMessage,
    toolPart: ToolPart
  ): (question: UserQuestion) => Promise<string | null> {
    return async (question) => {
      toolPart.awaitingQuestion = question
      this.db.updateMessage(message)
      this.emitRun(run, {
        type: 'message-update',
        message: structuredClone(message)
      })
      try {
        return await this.questions.request(
          run.runId,
          toolPart.toolCallId,
          question,
          run.controller.signal
        )
      } finally {
        delete toolPart.awaitingQuestion
        this.db.updateMessage(message)
        this.emitRun(run, {
          type: 'message-update',
          message: structuredClone(message)
        })
      }
    }
  }

  private async executeDirectTool(
    run: ActiveRun,
    execution: AgentExecutionConfig,
    message: ChatMessage,
    toolPart: ToolPart,
    spec: ToolSpec
  ): Promise<void> {
    const risk =
      spec.name === 'computer_act'
        ? this.computer.risk(toolPart.input, run.sessionId)
        : null
    if (risk) toolPart.approvalRisk = risk.risk

    if (run.isRoot && spec.name === 'run_command') {
      const command = this.commandText(toolPart.input)
      if (GUI_COMMAND_PATTERN.test(command)) {
        toolPart.status = 'error'
        toolPart.error =
          '已拒绝：run_command 不能在 GUI 任务中调用鼠标、键盘、屏幕捕获或 UIA 自动化原语。请使用 computer_observe / computer_act。'
        this.db.updateMessage(message)
        this.emitRun(run, {
          type: 'message-update',
          message: structuredClone(message)
        })
        return
      }
    }

    if (spec.source === 'computer') {
      this.enforceComputerGuard(run, spec.name, toolPart.input)
    }
    if (risk && risk.risk !== 'safe') {
      const parsed = parseComputerActInput(toolPart.input)
      if (countEffectiveComputerActions(parsed.actions) > 1) {
        throw new Error(
          `风险等级为 ${risk.risk} 的电脑动作必须单步执行。请只提交一个动作，确认后再继续。`
        )
      }
    }

    const persistedSession = this.db.getSession(run.sessionId)
    if (!persistedSession) throw new Error('会话不存在')
    const needsApproval = await toolNeedsApproval(
      spec,
      execution.permissionMode,
      toolPart.input,
      risk?.risk ?? null
    )
    let decision: ApprovalDecision = 'allow'
    let grantUsed = false
    if (needsApproval) {
      const grant = this.usableComputerGrant(
        run,
        persistedSession,
        risk?.risk ?? null,
        spec.name
      )
      if (grant) {
        grantUsed = true
        grant.expiresAt = Math.min(
          Date.now() + COMPUTER_GRANT_IDLE_MS,
          grant.absoluteExpiresAt
        )
      } else {
        toolPart.awaitingApproval = true
        this.db.updateMessage(message)
        this.emitRun(run, {
          type: 'message-update',
          message: structuredClone(message)
        })
        try {
          decision = await this.approvals.request(
            run.runId,
            toolPart.toolCallId,
            run.controller.signal
          )
        } finally {
          toolPart.awaitingApproval = false
        }
        if (decision === 'allow-task') {
          const granted =
            spec.name === 'computer_act' &&
            risk?.risk === 'safe' &&
            this.createComputerGrant(run, persistedSession)
          if (!granted) decision = 'allow'
        }
      }
    }
    if (decision === 'deny') {
      toolPart.status = run.controller.signal.aborted ? 'cancelled' : 'denied'
      toolPart.error = run.controller.signal.aborted
        ? '工具调用已取消'
        : '用户拒绝了这次工具调用'
      this.db.updateMessage(message)
      this.emitRun(run, {
        type: 'message-update',
        message: structuredClone(message)
      })
      if (run.controller.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      return
    }
    if (grantUsed || decision === 'allow-task') {
      toolPart.approvalScope = 'task'
    }

    toolPart.status = 'running'
    this.emitRun(run, {
      type: 'message-update',
      message: structuredClone(message)
    })
    try {
      const result = await spec.execute(toolPart.input, {
        signal: run.controller.signal,
        toolCallId: toolPart.toolCallId,
        permissionMode: execution.permissionMode,
        approved: decision === 'allow' || decision === 'allow-task',
        onQuestion: this.questionHandler(run, message, toolPart)
      })
      if (typeof result === 'string') {
        toolPart.output = result
      } else {
        toolPart.output = result.output
        toolPart.attachments = result.attachments
        if (result.summary) toolPart.summary = result.summary
        if (result.target) toolPart.target = result.target
        if (result.videoJob) toolPart.videoJob = result.videoJob
      }
      toolPart.status = 'completed'
    } catch (error) {
      toolPart.status = 'error'
      toolPart.error = error instanceof Error ? error.message : String(error)
      if (error instanceof ToolExecutionError && error.attachments) {
        toolPart.attachments = error.attachments
      }
    }
    this.db.updateMessage(message)
    this.emitRun(run, {
      type: 'message-update',
      message: structuredClone(message)
    })
  }

  private resolveExecution(session: Session): AgentExecutionConfig {
    if (session.agentProfileId) {
      const profile = this.agentProfiles.getEnabled(session.agentProfileId)
      const provider = this.providers.getRecordById(profile.providerId)
      const modelId = session.model ?? profile.model
      return {
        agentProfileId: profile.id,
        agentName: profile.name,
        systemPrompt:
          profile.name === VIDEO_CREATOR_AGENT_NAME
            ? `${profile.systemPrompt}\n\n${VIDEO_CREATOR_VOICE_GUIDANCE}`
            : profile.systemPrompt,
        workspacePath: session.workspacePath ?? profile.workspacePath,
        isRoot: false,
        isDelegated: session.kind === 'delegated',
        canDelegate: false,
        ownerAgentId: profile.id,
        allowedTools: profile.allowedTools,
        permissionMode: session.permissionMode,
        planMode: session.planMode,
        videoProfile: session.videoProfile ?? profile.videoProfile ?? null,
        trendlumeProfile: session.trendlumeProfile,
        model: this.providers.getModel(provider, modelId),
        maxOutputTokens: this.providers.getModelMaxOutputTokens(
          provider,
          modelId
        )
      }
    }

    const settings = this.db.getSettings()
    const provider = this.providers.getDefaultRecord()
    return {
      agentProfileId: null,
      agentName: 'HuiAgent',
      systemPrompt: settings.systemPrompt,
      workspacePath: session.workspacePath ?? settings.workspacePath,
      isRoot: true,
      isDelegated: false,
      // The built-in CutAgent is always advertised and created on demand, so
      // root sessions can delegate even before any sub-agent profile exists.
      canDelegate: true,
      ownerAgentId: null,
      allowedTools: null,
      permissionMode: session.permissionMode,
      planMode: session.planMode,
      videoProfile: null,
      trendlumeProfile: null,
      model: this.providers.getModel(provider, session.model),
      maxOutputTokens: this.providers.getModelMaxOutputTokens(
        provider,
        session.model
      )
    }
  }

  private collectTools(
    run: ActiveRun,
    currentUserText: string,
    execution: AgentExecutionConfig
  ): ToolSpec[] {
    const specs = [
      ...getLocalTools(execution.workspacePath, execution.permissionMode),
      ...this.audioTools(run),
      ...this.memory.getTools(
        execution.workspacePath,
        run.sessionId,
        execution.ownerAgentId
      ),
      ...this.mcp.getToolSpecs(),
      ...this.plugins.getToolSpecs(),
      ...this.browser.getTools(execution.workspacePath, run.sessionId),
      ...this.web.getTools(),
      ...this.images.getTools(execution.workspacePath, execution.permissionMode),
      ...this.lsp.getTools(execution.workspacePath),
      ...this.office.getTools(
        execution.workspacePath,
        execution.permissionMode
      ),
      ...this.terminal.getTools(
        execution.workspacePath,
        execution.permissionMode,
        run.sessionId
      ),
      ...this.git.getTools(
        execution.workspacePath,
        execution.permissionMode
      ),
      ...getComputerTools(this.computer, run.sessionId)
    ]
    if (!run.isRoot) {
      specs.push(
        ...this.video.getTools(
          execution.workspacePath,
          run.sessionId,
          execution.videoProfile
        )
      )
      specs.push(
        ...this.trendlume.getTools(
          execution.workspacePath,
          run.sessionId,
          () =>
            this.db.getSession(run.sessionId)?.trendlumeProfile ?? null
        )
      )
      specs.push(
        ...getVideoStudioTools({
          workspacePath: execution.workspacePath,
          previewDir: this.video.previewDir,
          remotionProjectRoot: this.video.manager.getSettings().remotionProjectRoot,
          reviewDir: this.trendlume.reviewDir,
          trendlumeOutputDir: this.trendlume.getSettings().outputWorkspace,
          resolveAttachment: async (attachmentId) => {
            let lastError: unknown
            let candidateId: string | null = run.sessionId
            const visited = new Set<string>()
            while (candidateId && !visited.has(candidateId)) {
              visited.add(candidateId)
              try {
                const stored = await this.attachments.resolveStored(candidateId, attachmentId)
                if (stored.attachment.kind !== 'video') throw new Error('附件必须是视频')
                return stored.path
              } catch (error) {
                lastError = error
              }
              candidateId = this.db.getSession(candidateId)?.parentSessionId ?? null
            }
            throw lastError instanceof Error ? lastError : new Error('当前会话及父会话中找不到视频附件')
          }
        })
      )
    }
    const permissionFiltered =
      execution.allowedTools === null
        ? specs
        : specs.filter((spec) =>
            isToolAllowed(spec, execution.allowedTools ?? [])
          )
    const skillTools = this.skills
      .getToolSpecs()
      .filter(
        (spec) =>
          execution.allowedTools === null ||
          isToolAllowed(spec, execution.allowedTools)
      )
    const filtered = execution.planMode
      ? [...permissionFiltered, ...skillTools].filter(isToolAllowedInPlanMode)
      : [...permissionFiltered, ...skillTools]
    if (!run.isRoot) return filtered
    if (execution.planMode) return filtered
    const delegation = this.createDelegationTool(run, execution)
    return delegation
      ? [...filtered, delegation]
      : filtered
  }

  private audioTools(run: ActiveRun): ToolSpec[] {
    return getAudioTools({
      workspacePath: this.getSessionWorkspace(run.sessionId),
      permissionMode: run.permissionMode,
      resolveAttachment: async (attachmentId) => {
        let candidateId: string | null = run.sessionId
        const visited = new Set<string>()
        while (candidateId && !visited.has(candidateId)) {
          visited.add(candidateId)
          if (attachmentId) {
            const stored = await this.attachments
              .resolveStored(candidateId, attachmentId)
              .catch(() => null)
            if (stored) {
              if (stored.attachment.kind !== 'audio') {
                throw new Error(`附件“${stored.attachment.name}”不是音频`)
              }
              return {
                path: stored.path,
                attachment: stored.attachment,
                sessionId: candidateId
              }
            }
            candidateId = this.db.getSession(candidateId)?.parentSessionId ?? null
            continue
          }
          const messages = this.db.getMessages(candidateId)
          for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
            const parts = messages[messageIndex]?.parts ?? []
            for (let partIndex = parts.length - 1; partIndex >= 0; partIndex -= 1) {
              const part = parts[partIndex]
              if (part?.type !== 'attachment' || part.attachment.kind !== 'audio') {
                continue
              }
              const stored = await this.attachments
                .resolveStored(candidateId, part.attachment.id)
                .catch(() => null)
              if (stored) {
                return {
                  path: stored.path,
                  attachment: stored.attachment,
                  sessionId: candidateId
                }
              }
            }
          }
          candidateId = this.db.getSession(candidateId)?.parentSessionId ?? null
        }
        throw new Error(
          attachmentId
            ? `当前会话及父会话中找不到音频附件：${attachmentId}`
            : '当前会话及父会话中没有音频附件。请先上传音频，或改用 path 参数指定工作区文件。'
        )
      }
    })
  }

  private createDelegationTool(
    run: ActiveRun,
    execution: AgentExecutionConfig
  ): ToolSpec | null {
    const profiles = this.agentProfiles.list().filter((profile) => profile.enabled)
    const builtins = [
      {
        name: CUT_AGENT_NAME,
        description: '内置视频剪辑 Agent，首次委派时自动创建'
      },
      {
        name: VIDEO_CREATOR_AGENT_NAME,
        description: '内置视频创作 Agent，首次委派时自动创建'
      }
    ].filter(
      (builtin) =>
        !profiles.some(
          (profile) =>
            profile.name.toLowerCase() === builtin.name.toLowerCase()
        )
    )
    const names = [
      ...profiles.map((profile) => profile.name),
      ...builtins.map((builtin) => builtin.name)
    ]
    if (names.length === 0) return null
    return {
      name: 'delegate_to_agent',
      accessKey: 'agent:delegate',
      displayName: '委派子 Agent',
      description: `把边界独立的子任务委派给已启用的子 Agent。可用 Agent：${[
        ...profiles.map(
          (profile) =>
            `${profile.name}${profile.description ? `（${profile.description}）` : ''}`
        ),
        ...builtins.map(
          (builtin) => `${builtin.name}（${builtin.description}）`
        )
      ].join('；')}。委派任务必须自包含，子 Agent 看不到当前会话历史。`,
      source: 'agent',
      risk: 'execute',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          agentName: {
            type: 'string',
            enum: names,
            description: '要调用的子 Agent 名称'
          },
          task: {
            type: 'string',
            description: '完整、自包含的任务简报'
          },
          expectedOutput: {
            type: 'string',
            description: '期望子 Agent 返回的结果格式或验收标准'
          }
        },
        required: ['agentName', 'task'],
        additionalProperties: false
      },
      describeInput: (input) => {
        const object = inputRecord(input)
        const agentName =
          typeof object.agentName === 'string' ? object.agentName : '未知 Agent'
        const task =
          typeof object.task === 'string'
            ? object.task.replace(/\s+/g, ' ').slice(0, 120)
            : ''
        return `委派给 ${agentName}：${task}`
      },
      execute: async (input, context) =>
        this.runDelegated(run, input, context, execution)
    }
  }

  private async runDelegated(
    parent: ActiveRun,
    input: unknown,
    context?: ToolExecutionContext,
    parentExecution?: AgentExecutionConfig
  ): Promise<string> {
    if (!parent.isRoot || parent.parentRunId) {
      throw new Error('只有根 Agent 可以委派子 Agent')
    }
    if (!context?.toolCallId) throw new Error('委派缺少工具调用标识')
    const object = inputRecord(input)
    const agentName = inputText(object, 'agentName', 80)
    const task = inputText(object, 'task', 12_000)
    const expectedOutput =
      typeof object.expectedOutput === 'string'
        ? object.expectedOutput.trim().slice(0, 4_000)
        : ''
    const profile = this.resolveDelegationProfile(
      agentName,
      parentExecution?.workspacePath ?? null
    )
    if (!profile.enabled) {
      throw new Error(`子 Agent“${profile.name}”已停用`)
    }
    parent.delegationCount += 1

    const title = `${profile.name} · ${task.replace(/\s+/g, ' ').slice(0, 28)}`
    const childSession = this.db.createDelegatedSession({
      agentProfileId: profile.id,
      title,
      parentSessionId: parent.sessionId,
      parentRunId: parent.runId,
      delegationToolCallId: context.toolCallId,
      permissionMode: parent.permissionMode
    })
    const execution = this.resolveExecution(childSession)
    const childRunId = randomUUID()
    const childRun: ActiveRun = {
      runId: childRunId,
      rootRunId: parent.rootRunId,
      parentRunId: parent.runId,
      rootSessionId: parent.rootSessionId,
      sessionId: childSession.id,
      agentProfileId: profile.id,
      agentName: profile.name,
      permissionMode: childSession.permissionMode,
      isRoot: false,
      isDelegated: true,
      controller: new AbortController(),
      loopGuard: new ToolLoopGuard(),
      delegationCount: 0
    }
    this.activeRuns.set(childRunId, childRun)
    const delegation: DelegationRef = {
      agentProfileId: profile.id,
      agentName: profile.name,
      childSessionId: childSession.id,
      childRunId
    }
    context.onDelegation?.(delegation)

    const brief = [
      '你收到一条来自 HuiAgent 根 Agent 的独立委派任务。',
      `## 任务目标\n${task}`,
      expectedOutput ? `## 期望输出\n${expectedOutput}` : '',
      profile.name.toLowerCase() === CUT_AGENT_NAME.toLowerCase()
        ? this.inheritedAttachmentBrief(parent.sessionId)
        : ''
    ]
      .filter(Boolean)
      .join('\n\n')
    const userMessage = this.db.addMessage(childSession.id, 'user', [
      { type: 'text', text: brief }
    ])
    childRun.taskMessage = userMessage
    this.db.startSessionRun(childSession.id)
    this.emitRun(childRun, {
      type: 'run-start',
      userMessage
    })

    try {
      const finalText = await this.execute(childRun, brief, execution)
      this.db.touchSession(childSession.id)
      await this.maybeSummarize(
        childSession.id,
        execution.model,
        childRun.controller.signal
      )
      this.db.finishSessionRun(childSession.id, 'completed')
      this.emitRun(childRun, { type: 'run-complete' })
      return finalText.trim() || '子 Agent 已完成，但没有返回文本。'
    } catch (error) {
      if (isAbortError(error)) {
        this.db.finishSessionRun(childSession.id, 'cancelled')
        this.emitRun(childRun, { type: 'run-cancelled' })
      } else {
        const message = describeRunError(error)
        this.db.finishSessionRun(childSession.id, 'error', message)
        this.emitRun(childRun, {
          type: 'run-error',
          error: message
        })
      }
      throw new Error(
        `子 Agent“${profile.name}”执行失败：${describeRunError(error)}`,
        { cause: error }
      )
    } finally {
      this.revokeComputerGrant(childRunId)
      this.runGuards.delete(childRunId)
      this.activeRuns.delete(childRunId)
    }
  }

  private resolveDelegationProfile(
    agentName: string,
    workspacePath: string | null
  ): AgentProfile {
    if (this.db.getAgentProfileByName(agentName)) {
      return this.agentProfiles.getEnabledByName(agentName)
    }
    if (agentName.toLowerCase() === CUT_AGENT_NAME.toLowerCase()) {
      return this.agentProfiles.ensureCutAgent(workspacePath)
    }
    if (agentName.toLowerCase() === VIDEO_CREATOR_AGENT_NAME.toLowerCase()) {
      return this.agentProfiles.ensureVideoCreatorAgent()
    }
    throw new Error(`子 Agent“${agentName}”不存在`)
  }

  private inheritedAttachmentBrief(sessionId: string): string {
    const messages = this.db.getMessages(sessionId)
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (!message || message.role !== 'user') continue
      const attachments = message.parts
        .filter(
          (part): part is Extract<MessagePart, { type: 'attachment' }> =>
            part.type === 'attachment'
        )
        .map((part) => part.attachment)
        .filter(
          (attachment) =>
            attachment.kind === 'image' || attachment.kind === 'video'
        )
        .slice(0, 20)
      if (attachments.length === 0) continue
      return [
        '## 用户在当前会话提供的附件',
        ...attachments.map(
          (attachment) =>
            `- ${attachment.name}（${attachment.kind}，attachmentId=${attachment.id}）`
        ),
        '需要剪辑这些素材时，调用 cut_import_assets 并把这些 attachmentId 放入 attachmentIds，不要把内部绝对路径写入分镜。'
      ].join('\n')
    }
    return ''
  }

  private commandText(input: unknown): string {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return ''
    const command = (input as Record<string, unknown>).command
    return typeof command === 'string' ? command : ''
  }

  private computerGuard(run: ActiveRun): ComputerRunGuard {
    let guard = this.runGuards.get(run.runId)
    if (!guard) {
      guard = {
        lastFingerprint: '',
        repeated: 0
      }
      this.runGuards.set(run.runId, guard)
    }
    return guard
  }

  private enforceComputerGuard(
    run: ActiveRun,
    toolName: string,
    input: unknown
  ): void {
    const guard = this.computerGuard(run)
    if (toolName !== 'computer_act') return

    const window = this.computer.currentWindow(run.sessionId)
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(input))
      .update('|')
      .update(window?.windowId ?? 'none')
      .update('|')
      .update(this.computer.currentCaptureHash(run.sessionId) ?? 'none')
      .digest('hex')
    if (fingerprint === guard.lastFingerprint) {
      guard.repeated += 1
    } else {
      guard.lastFingerprint = fingerprint
      guard.repeated = 0
    }
    if (guard.repeated >= 1) {
      throw new Error(
        '检测到重复动作：动作、目标窗口和当前截图均未变化。请重新观察并换一种操作路径。'
      )
    }
  }

  private usableComputerGrant(
    run: ActiveRun,
    session: Session,
    risk: 'safe' | 'submit' | 'unknown' | null,
    toolName: string
  ): ComputerTaskGrant | null {
    if (toolName !== 'computer_act' || risk !== 'safe') return null
    const grant = this.computerGrants.get(run.runId)
    if (!grant) return null
    const now = Date.now()
    const window = this.computer.currentWindow(run.sessionId)
    const invalid =
      grant.sessionId !== run.sessionId ||
      grant.target !== session.computerTarget ||
      grant.target !== this.computer.getTarget(run.sessionId) ||
      !window ||
      grant.windowId !== window.windowId ||
      grant.pid !== window.processId ||
      now >= grant.expiresAt ||
      now >= grant.absoluteExpiresAt
    if (invalid) {
      this.revokeComputerGrant(run.runId)
      return null
    }
    return grant
  }

  private createComputerGrant(run: ActiveRun, session: Session): boolean {
    const window = this.computer.currentWindow(run.sessionId)
    if (!window) return false
    const now = Date.now()
    const grant: ComputerTaskGrant = {
      runId: run.runId,
      sessionId: run.sessionId,
      target: session.computerTarget,
      windowId: window.windowId,
      pid: window.processId,
      expiresAt: Math.min(now + COMPUTER_GRANT_IDLE_MS, now + COMPUTER_GRANT_MAX_MS),
      absoluteExpiresAt: now + COMPUTER_GRANT_MAX_MS
    }
    this.computerGrants.set(run.runId, grant)
    this.emitRun(run, {
      type: 'computer-grant',
      target: grant.target,
      windowId: window.windowId,
      expiresAt: new Date(grant.expiresAt).toISOString()
    })
    return true
  }

  private buildAiTools(specs: ToolSpec[]): ToolSet {
    const tools: ToolSet = {}
    for (const spec of specs) {
      tools[spec.name] = tool({
        description: spec.description,
        inputSchema: jsonSchema(spec.inputSchema as JSONSchema7)
      })
    }
    return tools
  }

  private async maybeSummarize(
    sessionId: string,
    model: ReturnType<ProviderService['getModel']>,
    signal?: AbortSignal
  ): Promise<void> {
    await this.summarizeSession(sessionId, model, false, signal)
  }

  private async summarizeSession(
    sessionId: string,
    model: ReturnType<ProviderService['getModel']>,
    force: boolean,
    signal?: AbortSignal
  ): Promise<void> {
    try {
      const session = this.db.getSession(sessionId)
      if (!session) return
      const total = this.db.countMessages(sessionId)
      const recent = this.db.getRecentMessagesAfter(
        sessionId,
        session.summaryCursor,
        SUMMARY_TRIGGER_MESSAGES
      )
      const recentTokens = recent.reduce(
        (sum, message) => sum + estimateMessageTokens(message),
        0
      )
      const tokenTriggered = recentTokens > SUMMARY_TOKEN_TRIGGER
      if (
        !force &&
        total - session.summaryCursor <= SUMMARY_TRIGGER_MESSAGES &&
        !tokenTriggered
      ) {
        return
      }
      if (force && total === 0) throw new Error('当前会话还没有可压缩的消息')
      const through = force
        ? total
        : Math.max(
            session.summaryCursor,
            total - (tokenTriggered ? 4 : SUMMARY_KEEP_MESSAGES)
          )
      const older = this.db.getMessagesBetween(
        sessionId,
        session.summaryCursor,
        through
      )
      if (older.length === 0) return
      const transcript = older
        .map(messageToPromptText)
        .join('\n\n')
        .slice(-40_000)
      const summaryResult = await generateText({
        model,
        system:
          '你负责压缩会话记忆。只保留用户偏好、重要事实、关键决定、未完成任务和必要上下文。必须保留用户原始任务或请求的原句、已确认的目标对象与参数、失败原因、已完成步骤，以及下一步需要执行的动作。不要编造，不要加入寒暄。',
        prompt: `已有摘要：\n${session.summary || '（无）'}\n\n需要合并的旧对话：\n${transcript}\n\n请输出更新后的中文摘要，控制在 800 字以内。`,
        temperature: 0.1,
        maxOutputTokens: 700,
        maxRetries: 1,
        abortSignal: signal
      })
      const summary = summaryResult.text
        .trim()
        .slice(0, MAX_PROMPT_SUMMARY_CHARS)
      if (summary) this.db.updateSessionSummary(sessionId, summary, through)
    } catch (error) {
      if (force) throw error
      console.warn('HuiAgent summary failed:', error)
    }
  }
}
