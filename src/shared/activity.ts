import type { ChatMessage, ToolPart } from './contracts'

export interface ConversationTurn {
  id: string
  user: ChatMessage | null
  assistantMessages: ChatMessage[]
}

export interface DelegationMessageState {
  messages: ChatMessage[]
  runId: string | null
}

export interface PendingApproval {
  part: ToolPart
  runId: string
  origin: 'root' | 'child'
}

export interface ActivitySummary {
  status: ToolPart['status']
  text: string
  count: number
  failedCount: number
}

export function groupConversationTurns(
  messages: ChatMessage[]
): ConversationTurn[] {
  const turns: ConversationTurn[] = []
  let current: ConversationTurn | null = null

  for (const message of messages) {
    if (message.role === 'user') {
      current = {
        id: `user:${message.id}`,
        user: message,
        assistantMessages: []
      }
      turns.push(current)
      continue
    }
    if (!current) {
      current = {
        id: `assistant:${message.id}`,
        user: null,
        assistantMessages: []
      }
      turns.push(current)
    }
    current.assistantMessages.push(message)
  }

  return turns
}

export function isRichToolPart(part: ToolPart): boolean {
  return (
    part.source === 'agent' ||
    Boolean(part.delegation) ||
    Boolean(part.videoJob) ||
    Boolean(part.attachments?.length)
  )
}

export function activityPartsForTurn(turn: ConversationTurn): ToolPart[] {
  return turn.assistantMessages.flatMap((message) =>
    message.parts.filter(
      (part): part is ToolPart =>
        part.type === 'tool' &&
        part.source !== 'agent' &&
        !part.videoJob
    )
  )
}

function toolCategory(part: ToolPart): string {
  if (part.source === 'computer') return '操作了电脑'
  if (part.source === 'browser') return '浏览了网页'
  if (part.source === 'web') return '访问了网络'
  if (part.source === 'agent') return '委派了子任务'
  if (/search|glob|grep/i.test(part.toolName)) return '搜索了内容'
  if (part.source === 'lsp') return '分析了代码'
  if (part.source === 'office') return '处理了文档'
  if (part.source === 'image') return '处理了图片'
  if (part.source === 'video') return '处理了视频'
  if (part.source === 'terminal') return '使用了终端'
  if (part.source === 'git') return '执行了 Git 操作'
  if (part.source === 'skill') return '运行了技能'
  if (part.source === 'plugin') return '调用了插件'
  if (part.source === 'mcp') return '调用了 MCP'
  if (part.risk === 'write') return '编辑了文件'
  if (part.risk === 'execute') return '运行了命令'
  if (part.risk === 'network') return '访问了网络'
  return '读取了文件'
}

export function summarizeActivity(parts: ToolPart[]): ActivitySummary {
  const failedCount = parts.filter((part) => part.status === 'error').length
  const stoppedCount = parts.filter(
    (part) => part.status === 'denied' || part.status === 'cancelled'
  ).length
  const categories = [...new Set(parts.map(toolCategory))]
  const categoryText =
    categories.length > 0
      ? categories.join(' · ')
      : parts.length > 0
        ? '执行了工具'
        : ''

  const pendingApproval = parts.find(
    (part) => part.status === 'pending' && part.awaitingApproval
  )
  if (pendingApproval) {
    return {
      status: 'pending',
      text: `等待批准：${pendingApproval.displayName}`,
      count: parts.length,
      failedCount
    }
  }

  const preparing = parts.find((part) => part.status === 'pending')
  if (preparing) {
    return {
      status: 'pending',
      text: `准备执行：${preparing.displayName}`,
      count: parts.length,
      failedCount
    }
  }

  const running = [...parts]
    .reverse()
    .find((part) => part.status === 'running')
  if (running) {
    const completedCount = parts.filter(
      (part) => part.status === 'completed'
    ).length
    return {
      status: 'running',
      text:
        completedCount > 0
          ? `${categoryText} · 正在执行：${running.displayName}`
          : `正在执行：${running.displayName}`,
      count: parts.length,
      failedCount
    }
  }

  const details = [categoryText]
  if (failedCount > 0) details.push(`${failedCount} 项失败`)
  if (stoppedCount > 0) details.push(`${stoppedCount} 项未执行`)

  return {
    status:
      failedCount > 0
        ? 'error'
        : stoppedCount > 0
          ? 'denied'
          : 'completed',
    text: details.join(' · '),
    count: parts.length,
    failedCount
  }
}

export function collectPendingApprovals(
  messages: ChatMessage[],
  activeRunId: string | null,
  delegations: Record<string, DelegationMessageState>
): PendingApproval[] {
  const pending: PendingApproval[] = []

  const latestTurnMessages = (items: ChatMessage[]): ChatMessage[] => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (items[index]?.role === 'user') return items.slice(index)
    }
    return items
  }

  if (activeRunId) {
    for (const message of latestTurnMessages(messages)) {
      for (const part of message.parts) {
        if (
          part.type === 'tool' &&
          part.status === 'pending' &&
          part.awaitingApproval
        ) {
          pending.push({ part, runId: activeRunId, origin: 'root' })
        }
      }
    }
  }

  for (const state of Object.values(delegations)) {
    if (!state.runId) continue
    for (const message of latestTurnMessages(state.messages)) {
      for (const part of message.parts) {
        if (
          part.type === 'tool' &&
          part.status === 'pending' &&
          part.awaitingApproval
        ) {
          pending.push({ part, runId: state.runId, origin: 'child' })
        }
      }
    }
  }

  return pending
}
