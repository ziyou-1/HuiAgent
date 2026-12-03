import { randomUUID } from 'node:crypto'
import {
  generateText,
  jsonSchema,
  streamText,
  tool,
  type JSONSchema7,
  type ToolSet
} from 'ai'
import type {
  ApprovalInput,
  ChatEvent,
  ChatSendInput,
  ChatSendResult,
  MessagePart,
  ToolPart
} from '@shared/contracts'
import {
  DEFAULT_SESSION_TITLE,
  MAX_AGENT_STEPS,
  MAX_PROMPT_SUMMARY_CHARS,
  SUMMARY_KEEP_MESSAGES,
  SUMMARY_TRIGGER_MESSAGES
} from '@shared/defaults'
import type { HuiDatabase } from '../db/database'
import type { McpManager } from '../mcp/mcp-manager'
import type { MemoryService } from '../memory/memory-service'
import { describeProviderError, type ProviderService } from '../providers/provider-service'
import { getLocalTools } from '../tools/local-tools'
import type { ToolSpec } from '../tools/types'
import { ApprovalManager } from './approval-manager'
import { AgentContextBuilder } from './context-builder'
import { messageToPromptText } from './model-messages'

interface ActiveRun {
  runId: string
  sessionId: string
  controller: AbortController
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && (error.name === 'AbortError' || error.message === 'Aborted')) ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

export class AgentRuntime {
  private readonly activeRuns = new Map<string, ActiveRun>()
  private readonly approvals = new ApprovalManager()
  private readonly contextBuilder: AgentContextBuilder

  constructor(
    private readonly db: HuiDatabase,
    private readonly providers: ProviderService,
    private readonly memory: MemoryService,
    private readonly mcp: McpManager,
    private readonly emit: (event: ChatEvent) => void
  ) {
    this.contextBuilder = new AgentContextBuilder(db, memory)
  }

  send(input: ChatSendInput): ChatSendResult {
    const text = input.text.trim()
    if (!text) throw new Error('消息不能为空')
    const session = this.db.getSession(input.sessionId)
    if (!session) throw new Error('会话不存在')
    this.providers.getDefaultRecord()
    for (const run of this.activeRuns.values()) {
      if (run.sessionId === session.id) throw new Error('当前会话正在生成回复，请先停止')
    }

    const userMessage = this.db.addMessage(session.id, 'user', [{ type: 'text', text }])
    if (session.title === DEFAULT_SESSION_TITLE) {
      this.db.renameSession(session.id, text.replace(/\s+/g, ' ').slice(0, 32))
    }

    const runId = randomUUID()
    const controller = new AbortController()
    this.activeRuns.set(runId, { runId, sessionId: session.id, controller })
    this.emit({
      type: 'run-start',
      runId,
      sessionId: session.id,
      userMessage
    })
    void this.execute(runId, session.id, text, controller).catch((error: unknown) => {
      this.activeRuns.delete(runId)
      if (isAbortError(error)) {
        this.emit({ type: 'run-cancelled', runId, sessionId: session.id })
      } else {
        this.emit({
          type: 'run-error',
          runId,
          sessionId: session.id,
          error: describeProviderError(error)
        })
      }
    })
    return { runId }
  }

  approve(input: ApprovalInput): void {
    const run = this.activeRuns.get(input.runId)
    if (!run) throw new Error('当前任务已结束')
    this.approvals.resolve(input.runId, input.toolCallId, input.decision)
  }

  stop(runId: string): void {
    const run = this.activeRuns.get(runId)
    if (!run) return
    this.approvals.cancelRun(runId)
    run.controller.abort()
  }

  stopAll(): void {
    for (const run of this.activeRuns.values()) {
      this.approvals.cancelRun(run.runId)
      run.controller.abort()
    }
    this.activeRuns.clear()
  }

  private async execute(
    runId: string,
    sessionId: string,
    currentUserText: string,
    controller: AbortController
  ): Promise<void> {
    const model = this.providers.getModel()
    let lastHadTools = false

    try {
      for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError')
        const context = this.contextBuilder.build(sessionId, currentUserText)
        const toolSpecs = this.collectTools(context.settings.workspacePath, sessionId)
        const toolMap = new Map(toolSpecs.map((spec) => [spec.name, spec]))
        const message = this.db.addMessage(sessionId, 'assistant', [])
        this.emit({ type: 'assistant-start', runId, sessionId, message })

        const aiTools = this.buildAiTools(toolSpecs)
        const result = streamText({
          model,
          system: context.system,
          messages: context.messages,
          tools: Object.keys(aiTools).length > 0 ? aiTools : undefined,
          temperature: 0.4,
          maxOutputTokens: 4096,
          maxRetries: 1,
          abortSignal: controller.signal
        })

        let text = ''
        for await (const part of result.fullStream) {
          if (part.type === 'text-delta') {
            text += part.text
            let textPart = message.parts.find(
              (item): item is Extract<MessagePart, { type: 'text' }> => item.type === 'text'
            )
            if (!textPart) {
              textPart = { type: 'text', text: '' }
              message.parts.push(textPart)
            }
            textPart.text = text
            this.emit({
              type: 'text-delta',
              runId,
              sessionId,
              messageId: message.id,
              delta: part.text
            })
            continue
          }
          if (part.type === 'tool-call') {
            const spec = toolMap.get(part.toolName)
            const toolPart: ToolPart = {
              type: 'tool',
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              displayName: spec?.displayName ?? part.toolName,
              source: spec?.source ?? 'local',
              risk: spec?.risk ?? 'read',
              input: part.input,
              status: 'pending'
            }
            message.parts.push(toolPart)
            message.content = text
            this.db.updateMessage(message)
            this.emit({ type: 'message-update', runId, sessionId, message: structuredClone(message) })
            continue
          }
          if (part.type === 'error') {
            throw part.error
          }
          if (part.type === 'abort') {
            throw new DOMException('Aborted', 'AbortError')
          }
        }

        message.content = text
        this.db.updateMessage(message)
        this.emit({ type: 'message-update', runId, sessionId, message: structuredClone(message) })

        const toolParts = message.parts.filter(
          (part): part is ToolPart => part.type === 'tool' && part.status === 'pending'
        )
        lastHadTools = toolParts.length > 0
        if (!lastHadTools) {
          this.db.touchSession(sessionId)
          await this.maybeSummarize(sessionId, model)
          this.activeRuns.delete(runId)
          this.emit({ type: 'run-complete', runId, sessionId })
          return
        }

        for (const toolPart of toolParts) {
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError')
          const allowed = await this.approvals.request(runId, toolPart.toolCallId, controller.signal)
          if (!allowed) {
            toolPart.status = controller.signal.aborted ? 'cancelled' : 'denied'
            toolPart.error = controller.signal.aborted
              ? '工具调用已取消'
              : '用户拒绝了这次工具调用'
            this.db.updateMessage(message)
            this.emit({ type: 'message-update', runId, sessionId, message: structuredClone(message) })
            if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError')
            continue
          }

          const spec = toolMap.get(toolPart.toolName)
          toolPart.status = 'running'
          this.emit({ type: 'message-update', runId, sessionId, message: structuredClone(message) })
          if (!spec) {
            toolPart.status = 'error'
            toolPart.error = '模型调用了不存在的工具'
          } else {
            try {
              toolPart.output = await spec.execute(toolPart.input)
              toolPart.status = 'completed'
            } catch (error) {
              toolPart.status = 'error'
              toolPart.error = error instanceof Error ? error.message : String(error)
            }
          }
          this.db.updateMessage(message)
          this.emit({ type: 'message-update', runId, sessionId, message: structuredClone(message) })
        }
      }

      if (lastHadTools) {
        throw new Error(`已达到单轮 ${MAX_AGENT_STEPS} 个工具步骤上限，请缩小任务范围后重试`)
      }
    } catch (error) {
      this.activeRuns.delete(runId)
      throw error
    }
  }

  private collectTools(workspacePath: string | null, sessionId: string): ToolSpec[] {
    return [
      ...getLocalTools(workspacePath),
      ...this.memory.getTools(workspacePath, sessionId),
      ...this.mcp.getToolSpecs()
    ]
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
    model: ReturnType<ProviderService['getModel']>
  ): Promise<void> {
    try {
      const session = this.db.getSession(sessionId)
      if (!session) return
      const total = this.db.countMessages(sessionId)
      if (total - session.summaryCursor <= SUMMARY_TRIGGER_MESSAGES) return
      const through = Math.max(session.summaryCursor, total - SUMMARY_KEEP_MESSAGES)
      const older = this.db.getMessagesBetween(sessionId, session.summaryCursor, through)
      if (older.length === 0) return
      const transcript = older.map(messageToPromptText).join('\n\n').slice(-40_000)
      const summaryResult = await generateText({
        model,
        system:
          '你负责压缩会话记忆。只保留用户偏好、重要事实、关键决定、未完成任务和必要上下文。不要编造，不要加入寒暄。',
        prompt: `已有摘要：\n${session.summary || '（无）'}\n\n需要合并的旧对话：\n${transcript}\n\n请输出更新后的中文摘要，控制在 800 字以内。`,
        temperature: 0.1,
        maxOutputTokens: 700,
        maxRetries: 1
      })
      const summary = summaryResult.text.trim().slice(0, MAX_PROMPT_SUMMARY_CHARS)
      if (summary) this.db.updateSessionSummary(sessionId, summary, through)
    } catch (error) {
      console.warn('HuiAgent summary failed:', error)
    }
  }
}
