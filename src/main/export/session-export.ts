import { writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import JSZip from 'jszip'
import type { ChatMessage, FileAttachment } from '@shared/contracts'
import type { AttachmentService } from '../attachments/attachment-service'
import type { HuiDatabase } from '../db/database'

function safeFileName(value: string): string {
  const cleaned = Array.from(basename(value))
    .map((character) =>
      character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character)
        ? '_'
        : character
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || 'attachment'
}

function describeMessage(message: ChatMessage): string {
  const pieces: string[] = []
  for (const part of message.parts) {
    if (part.type === 'text') {
      if (part.text.trim()) pieces.push(part.text.trim())
      continue
    }
    if (part.type === 'attachment') {
      pieces.push(`[附件：${part.attachment.name}]`)
      continue
    }
    const detail = part.output ?? part.error ?? part.summary ?? ''
    pieces.push(
      `[工具：${part.displayName} · ${part.status}]${
        detail ? `\n${detail}` : ''
      }`
    )
  }
  return pieces.join('\n\n') || '（无文本内容）'
}

function conversationMarkdown(input: {
  title: string
  agentName: string
  createdAt: string
  messages: ChatMessage[]
}): string {
  const sections = [
    `# ${input.title}`,
    `- Agent：${input.agentName}`,
    `- 创建时间：${input.createdAt}`,
    '',
    ...input.messages.flatMap((message) => [
      `## ${message.role === 'user' ? '用户' : '助手'} · ${message.createdAt}`,
      '',
      describeMessage(message),
      ''
    ])
  ]
  return sections.join('\n')
}

export async function exportSessionZip(input: {
  db: HuiDatabase
  attachments: AttachmentService
  sessionId: string
  destination: string
}): Promise<string> {
  const session = input.db.getSession(input.sessionId)
  if (!session) throw new Error('会话不存在')
  const messages = input.db.getMessages(session.id)
  const agentName =
    input.db.listAgentProfiles().find((profile) => profile.id === session.agentProfileId)
      ?.name ?? 'HuiAgent'
  const zip = new JSZip()

  zip.file(
    'session.json',
    JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        session,
        agentName
      },
      null,
      2
    )
  )
  zip.file('messages.json', JSON.stringify(messages, null, 2))
  zip.file(
    'conversation.md',
    conversationMarkdown({
      title: session.title,
      agentName,
      createdAt: session.createdAt,
      messages
    })
  )

  const exported = new Set<string>()
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== 'attachment') continue
      const attachment: FileAttachment = part.attachment
      if (exported.has(attachment.id)) continue
      exported.add(attachment.id)
      try {
        const bytes = await input.attachments.readStored(attachment)
        zip.file(
          `attachments/${attachment.id}-${safeFileName(attachment.name)}`,
          bytes
        )
      } catch {
        // Keep the message record even if an attachment file was removed manually.
      }
    }
  }

  const archive = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  })
  await writeFile(input.destination, archive)
  return input.destination
}
