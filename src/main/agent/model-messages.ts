import type { ModelMessage } from 'ai'
import type { ChatMessage, MessagePart } from '@shared/contracts'

function textOf(parts: MessagePart[]): string {
  return parts
    .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n\n')
    .trim()
}

export function toModelMessages(messages: ChatMessage[]): ModelMessage[] {
  const result: ModelMessage[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      const content = textOf(message.parts)
      if (content) result.push({ role: 'user', content })
      continue
    }

    const assistantContent: Array<
      { type: 'text'; text: string } | {
        type: 'tool-call'
        toolCallId: string
        toolName: string
        input: unknown
      }
    > = []
    const toolContent: Array<{
      type: 'tool-result'
      toolCallId: string
      toolName: string
      output:
        | { type: 'text'; value: string }
        | { type: 'execution-denied'; reason?: string }
        | { type: 'error-text'; value: string }
    }> = []

    for (const part of message.parts) {
      if (part.type === 'text') {
        if (part.text) assistantContent.push({ type: 'text', text: part.text })
        continue
      }
      assistantContent.push({
        type: 'tool-call',
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input: part.input ?? {}
      })
      if (part.status === 'completed') {
        toolContent.push({
          type: 'tool-result',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: { type: 'text', value: (part.output ?? '').slice(0, 24_000) }
        })
      } else if (part.status === 'error') {
        toolContent.push({
          type: 'tool-result',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: { type: 'error-text', value: part.error ?? '工具执行失败' }
        })
      } else {
        toolContent.push({
          type: 'tool-result',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: {
            type: 'execution-denied',
            reason:
              part.status === 'denied'
                ? '用户拒绝了这次工具调用'
                : '工具调用未完成或已被取消'
          }
        })
      }
    }

    if (assistantContent.length > 0) {
      result.push({ role: 'assistant', content: assistantContent })
    }
    if (toolContent.length > 0) {
      result.push({ role: 'tool', content: toolContent })
    }
  }
  return result
}

export function messageToPromptText(message: ChatMessage): string {
  const pieces: string[] = []
  for (const part of message.parts) {
    if (part.type === 'text' && part.text.trim()) {
      pieces.push(part.text.trim())
    } else if (part.type === 'tool') {
      pieces.push(`[工具 ${part.displayName}: ${part.status}] ${part.output ?? part.error ?? ''}`.trim())
    }
  }
  return `${message.role === 'user' ? '用户' : '助手'}：${pieces.join('\n')}`
}
