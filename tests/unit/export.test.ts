import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentService } from '../../src/main/attachments/attachment-service'
import { HuiDatabase } from '../../src/main/db/database'
import { exportSessionZip } from '../../src/main/export/session-export'
import { FeedbackService } from '../../src/main/feedback/feedback-service'
import type { OfficeManager } from '../../src/main/office/office-manager'

const temporaryDirectories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'huiagent-export-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('session export and feedback', () => {
  it('exports session metadata, messages, markdown and attachments as ZIP', async () => {
    const directory = await temporaryDirectory()
    const db = new HuiDatabase(join(directory, 'huiagent.db'))
    const attachments = new AttachmentService(
      directory,
      {} as OfficeManager
    )
    await attachments.initialize()
    try {
      const session = db.createSession('导出测试')
      const source = join(directory, 'notes.txt')
      await writeFile(source, '需要导出的内容', 'utf8')
      const [staged] = await attachments.ingestPaths([source])
      const [attachment] = await attachments.finalize(
        [staged!.id],
        session.id
      )
      db.addMessage(session.id, 'user', [
        { type: 'text', text: '查看附件' },
        { type: 'attachment', attachment: attachment! }
      ])
      db.addMessage(session.id, 'assistant', [
        { type: 'text', text: '已收到' }
      ])
      const destination = join(directory, 'session.zip')
      await exportSessionZip({
        db,
        attachments,
        sessionId: session.id,
        destination
      })

      const zip = await JSZip.loadAsync(await readFile(destination))
      expect(zip.file('session.json')).toBeTruthy()
      expect(zip.file('messages.json')).toBeTruthy()
      expect(zip.file('conversation.md')).toBeTruthy()
      const attachmentFiles = Object.keys(zip.files).filter((name) =>
        name.startsWith('attachments/') && !name.endsWith('/')
      )
      expect(attachmentFiles).toHaveLength(1)
      const conversation = await zip.file('conversation.md')!.async('string')
      expect(conversation).toContain('查看附件')
      expect(conversation).toContain('已收到')
      const attachmentText = await zip
        .file(attachmentFiles[0]!)!
        .async('string')
      expect(attachmentText).toContain('需要导出的内容')
    } finally {
      db.close()
    }
  })

  it('saves feedback as local JSON without conversation content', async () => {
    const directory = await temporaryDirectory()
    const feedback = new FeedbackService(directory)
    const path = await feedback.save({
      sessionId: 'session-1',
      text: '希望增加快捷操作'
    })
    const saved = JSON.parse(await readFile(path, 'utf8')) as Record<
      string,
      unknown
    >
    expect(saved.text).toBe('希望增加快捷操作')
    expect(saved.sessionId).toBe('session-1')
    expect(saved).not.toHaveProperty('messages')
    expect(saved).not.toHaveProperty('apiKey')
  })
})
