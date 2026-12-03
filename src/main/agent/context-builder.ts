import type { AgentSettings, ChatMessage, Session } from '@shared/contracts'
import {
  MAX_PROMPT_SUMMARY_CHARS,
  SUMMARY_KEEP_MESSAGES
} from '@shared/defaults'
import type { HuiDatabase } from '../db/database'
import type { MemoryService } from '../memory/memory-service'
import { toModelMessages } from './model-messages'

export function buildSystemPrompt(options: {
  settings: AgentSettings
  session: Session
  memorySection: string
}): string {
  const { settings, session, memorySection } = options
  const parts = [settings.systemPrompt.trim()]
  const summary = session.summary.trim().slice(0, MAX_PROMPT_SUMMARY_CHARS)
  if (summary) parts.push(`## 较早会话摘要\n${summary}`)
  if (memorySection) parts.push(memorySection)
  parts.push(
    `## 当前环境
- 当前时间：${new Date().toLocaleString('zh-CN', { hour12: false })}
- 工作区：${settings.workspacePath || '尚未选择（本地文件与命令工具不可用）'}
- 所有工具调用都会暂停并等待用户逐次批准。`
  )
  return parts.filter(Boolean).join('\n\n')
}

export class AgentContextBuilder {
  constructor(
    private readonly db: HuiDatabase,
    private readonly memory: MemoryService
  ) {}

  build(
    sessionId: string,
    currentUserText: string
  ): { system: string; messages: ReturnType<typeof toModelMessages>; settings: AgentSettings } {
    const session = this.db.getSession(sessionId)
    if (!session) throw new Error('会话不存在')
    const settings = this.db.getSettings()
    const memorySection = this.memory.buildPromptSection(
      currentUserText,
      settings.workspacePath
    )
    const recent: ChatMessage[] = this.db.getRecentMessages(sessionId, SUMMARY_KEEP_MESSAGES)
    return {
      system: buildSystemPrompt({ settings, session, memorySection }),
      messages: toModelMessages(recent),
      settings
    }
  }
}
