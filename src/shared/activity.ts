import type { ChatMessage, ToolPart, VideoJobStatus } from './contracts'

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

export interface PendingQuestion {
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

const TERMINAL_VIDEO_JOB_STATUSES = new Set<VideoJobStatus>([
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
  'TIMEOUT'
])

export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  if (totalSeconds === 0) return '不到 1 秒'
  if (totalSeconds < 60) return `${totalSeconds} 秒`

  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`
  }
  return seconds > 0 ? `${minutes} 分钟 ${seconds} 秒` : `${minutes} 分钟`
}

export interface VideoJobCardSelection {
  part: ToolPart
  count: number
  terminal: boolean
}

export function videoJobKey(part: ToolPart): string | null {
  if (!part.videoJob) return null
  return (
    part.videoJob.autovideoJobId ||
    part.videoJob.id ||
    part.toolCallId
  )
}

export function isTerminalVideoJob(part: ToolPart): boolean {
  return Boolean(
    part.videoJob &&
      TERMINAL_VIDEO_JOB_STATUSES.has(part.videoJob.status)
  )
}

export function shouldExpandVideoJobCard(
  selection: VideoJobCardSelection
): boolean {
  return selection.terminal || selection.part.status === 'error'
}

/**
 * 同一视频任务的多次轮询只保留一张卡：
 * 有终态时优先显示最后一次终态，否则显示最后一次进度。
 */
export function selectVideoJobCards(
  parts: ToolPart[]
): Map<string, VideoJobCardSelection> {
  const jobs = new Map<string, ToolPart[]>()
  for (const part of parts) {
    const key = videoJobKey(part)
    if (!key) continue
    const list = jobs.get(key)
    if (list) list.push(part)
    else jobs.set(key, [part])
  }

  const selected = new Map<string, VideoJobCardSelection>()
  for (const [key, list] of jobs) {
    let part = list.at(-1)!
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (isTerminalVideoJob(list[index]!)) {
        part = list[index]!
        break
      }
    }
    selected.set(key, {
      part,
      count: list.length,
      terminal: isTerminalVideoJob(part)
    })
  }
  return selected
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

export function hasVisibleAssistantContent(
  message: ChatMessage,
  options: {
    selectedVideoJobCallIds: ReadonlySet<string>
    activityRendered: boolean
  }
): boolean {
  return message.parts.some((part) => {
    if (part.type === 'text') return part.text.trim().length > 0
    if (part.type === 'attachment') return false
    if (part.status === 'pending') return false
    if (part.source === 'agent') return true
    if (part.videoJob) {
      return options.selectedVideoJobCallIds.has(part.toolCallId)
    }
    return !options.activityRendered
  })
}

export interface ActivityGroup {
  key: string
  category: string
  label: string
  parts: ToolPart[]
  hasImages: boolean
  status: ToolPart['status']
}

interface ActivityCategory {
  key: string
  label: string
}

function activityCategory(part: ToolPart): ActivityCategory {
  if (part.attachments?.length) return { key: 'images', label: '查看了图片' }
  if (part.toolName === 'ask_user_question') {
    return { key: 'question', label: '询问了用户' }
  }
  if (part.source === 'computer') return { key: 'computer', label: '操作了电脑' }
  if (part.source === 'browser') return { key: 'browser', label: '浏览了网页' }
  if (part.source === 'web') return { key: 'web', label: '访问了网络' }
  if (part.source === 'agent') return { key: 'agent', label: '委派了子任务' }
  if (/search|glob|grep/i.test(part.toolName)) {
    return { key: 'search', label: '搜索了内容' }
  }
  if (part.source === 'lsp') return { key: 'lsp', label: '分析了代码' }
  if (part.source === 'office') return { key: 'office', label: '处理了文档' }
  if (part.source === 'image') return { key: 'image', label: '处理了图片' }
  if (part.source === 'video') return { key: 'video', label: '处理了视频' }
  if (part.source === 'terminal') return { key: 'terminal', label: '使用了终端' }
  if (part.source === 'git') return { key: 'git', label: '执行了 Git 操作' }
  if (part.source === 'skill') return { key: 'skill', label: '运行了技能' }
  if (part.source === 'plugin') return { key: 'plugin', label: '调用了插件' }
  if (part.source === 'mcp') return { key: 'mcp', label: '调用了 MCP' }
  if (part.risk === 'write') return { key: 'write', label: '编辑了文件' }
  if (part.risk === 'execute') return { key: 'execute', label: '运行了命令' }
  if (part.risk === 'network') return { key: 'network', label: '访问了网络' }
  return { key: 'read', label: '读取了文件' }
}

function groupStatus(parts: ToolPart[]): ToolPart['status'] {
  if (parts.some((part) => part.status === 'error')) return 'error'
  if (parts.some((part) => part.status === 'denied' || part.status === 'cancelled')) {
    return 'denied'
  }
  if (parts.some((part) => part.status === 'running')) return 'running'
  if (parts.some((part) => part.status === 'pending')) return 'pending'
  return 'completed'
}

/**
 * 按执行顺序把连续同类工具合并成紧凑活动组。
 * 图片组保留附件，供界面直接显示缩略图。
 */
export function groupActivityParts(parts: ToolPart[]): ActivityGroup[] {
  const groups: ActivityGroup[] = []
  for (const part of parts) {
    const category = activityCategory(part)
    const last = groups.at(-1)
    if (last?.category === category.key) {
      last.parts.push(part)
    } else {
      groups.push({
        key: `group:${groups.length}`,
        category: category.key,
        label: category.label,
        parts: [part],
        hasImages: false,
        status: part.status
      })
    }
  }
  for (const group of groups) {
    group.hasImages = group.parts.some(
      (part) => Boolean(part.attachments?.length)
    )
    group.status = groupStatus(group.parts)
  }
  return groups
}

function toolCategory(part: ToolPart): string {
  if (part.toolName === 'ask_user_question') return '询问了用户'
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

  const pendingQuestion = parts.find(
    (part) => part.status === 'running' && part.awaitingQuestion
  )
  if (pendingQuestion) {
    return {
      status: 'pending',
      text: `等待回答：${pendingQuestion.displayName}`,
      count: parts.length,
      failedCount
    }
  }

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

export function collectPendingQuestions(
  messages: ChatMessage[],
  activeRunId: string | null,
  delegations: Record<string, DelegationMessageState>
): PendingQuestion[] {
  const pending: PendingQuestion[] = []

  const latestTurnMessages = (items: ChatMessage[]): ChatMessage[] => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (items[index]?.role === 'user') return items.slice(index)
    }
    return items
  }

  if (activeRunId) {
    for (const message of latestTurnMessages(messages)) {
      for (const part of message.parts) {
        if (part.type === 'tool' && part.awaitingQuestion) {
          pending.push({ part, runId: activeRunId, origin: 'root' })
        }
      }
    }
  }

  for (const state of Object.values(delegations)) {
    if (!state.runId) continue
    for (const message of latestTurnMessages(state.messages)) {
      for (const part of message.parts) {
        if (part.type === 'tool' && part.awaitingQuestion) {
          pending.push({ part, runId: state.runId, origin: 'child' })
        }
      }
    }
  }

  return pending
}
