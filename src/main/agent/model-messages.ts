import type { ModelMessage } from 'ai'
import type {
  ChatMessage,
  FileAttachment,
  MessagePart
} from '@shared/contracts'

function textOf(parts: MessagePart[]): string {
  return parts
    .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n\n')
    .trim()
}

function attachmentText(parts: MessagePart[]): string {
  return parts
    .filter(
      (part): part is Extract<MessagePart, { type: 'attachment' }> =>
        part.type === 'attachment'
    )
    .map((part) => {
      const attachment = part.attachment
      if (attachment.text) {
        return `<attachment name="${attachment.name}">\n${attachment.text}\n</attachment>`
      }
      return `[附件：${attachment.name}，${attachment.mimeType}，${attachment.size} 字节]`
    })
    .join('\n\n')
}

function recentAttachmentImageIds(messages: ChatMessage[]): Set<string> {
  const result = new Set<string>()
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex]
    if (!message) continue
    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = message.parts[partIndex]
      if (part?.type === 'attachment' && part.attachment.kind === 'image') {
        result.add(part.attachment.id)
        if (result.size >= 4) return result
      }
    }
  }
  return result
}

export type AttachmentImageResolver = (
  attachment: FileAttachment
) => Promise<{ data: string; mimeType: string }>

function recentImageCallIds(messages: ChatMessage[]): Set<string> {
  const result = new Set<string>()
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex]
    if (!message) continue
    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = message.parts[partIndex]
      if (
        part?.type === 'tool' &&
        part.attachments?.some(
          (attachment) =>
            attachment.type === 'screenshot' || attachment.type === 'image'
        )
      ) {
        result.add(part.toolCallId)
        if (result.size >= 2) return result
      }
    }
  }
  return result
}

export async function toModelMessages(
  messages: ChatMessage[],
  resolveImage?: AttachmentImageResolver
): Promise<ModelMessage[]> {
  const result: ModelMessage[] = []
  const imagesInContext = recentImageCallIds(messages)
  const attachmentImagesInContext = recentAttachmentImageIds(messages)
  for (const message of messages) {
    if (message.role === 'user') {
      const content = [textOf(message.parts), attachmentText(message.parts)]
        .filter(Boolean)
        .join('\n\n')
      const images = message.parts
        .filter(
          (part): part is Extract<MessagePart, { type: 'attachment' }> =>
            part.type === 'attachment' &&
            part.attachment.kind === 'image' &&
            attachmentImagesInContext.has(part.attachment.id)
        )
        .map((part) => part.attachment)
      if (resolveImage && images.length > 0) {
        const files = await Promise.all(images.map((attachment) => resolveImage(attachment)))
        result.push({
          role: 'user',
          content: [
            {
              type: 'text',
              text: content || '请查看本轮附件。'
            },
            ...files.map((file) => ({
              type: 'file' as const,
              mediaType: file.mimeType,
              data: { type: 'data' as const, data: file.data }
            }))
          ]
        })
      } else if (content) {
        result.push({ role: 'user', content })
      }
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
        | {
            type: 'content'
            value: Array<
              | { type: 'text'; text: string }
              | {
                  type: 'file'
                  mediaType: string
                  data: { type: 'data'; data: string }
                }
            >
          }
    }> = []

    for (const part of message.parts) {
      if (part.type === 'text') {
        if (part.text) assistantContent.push({ type: 'text', text: part.text })
        continue
      }
      if (part.type === 'attachment') continue
      assistantContent.push({
        type: 'tool-call',
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input: part.input ?? {}
      })
      if (part.status === 'completed') {
        const text = (part.output ?? '').slice(0, 24_000)
        const images =
          imagesInContext.has(part.toolCallId) &&
          part.attachments?.filter(
            (attachment) =>
              attachment.type === 'screenshot' || attachment.type === 'image'
          )
        if (images && images.length > 0) {
          toolContent.push({
            type: 'tool-result',
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            output: {
              type: 'content',
              value: [
                { type: 'text', text },
                ...images.slice(-2).map((attachment) => ({
                  type: 'file' as const,
                  mediaType: attachment.mimeType,
                  data: { type: 'data' as const, data: attachment.data }
                }))
              ]
            }
          })
        } else {
          toolContent.push({
            type: 'tool-result',
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            output: { type: 'text', value: text }
          })
        }
      } else if (part.status === 'error') {
        const images =
          imagesInContext.has(part.toolCallId) &&
          part.attachments?.filter(
            (attachment) =>
              attachment.type === 'screenshot' || attachment.type === 'image'
          )
        if (images && images.length > 0) {
          toolContent.push({
            type: 'tool-result',
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            output: {
              type: 'content',
              value: [
                { type: 'text', text: `工具执行失败：${part.error ?? '未知错误'}` },
                ...images.slice(-2).map((attachment) => ({
                  type: 'file' as const,
                  mediaType: attachment.mimeType,
                  data: { type: 'data' as const, data: attachment.data }
                }))
              ]
            }
          })
        } else {
          toolContent.push({
            type: 'tool-result',
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            output: { type: 'error-text', value: part.error ?? '工具执行失败' }
          })
        }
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
    } else if (part.type === 'attachment') {
      const attachment = part.attachment
      pieces.push(
        `[附件 ${attachment.name}]${attachment.text ? `\n${attachment.text}` : ''}`
      )
    } else if (part.type === 'tool') {
      pieces.push(`[工具 ${part.displayName}: ${part.status}] ${part.output ?? part.error ?? ''}`.trim())
    }
  }
  return `${message.role === 'user' ? '用户' : '助手'}：${pieces.join('\n')}`
}
