import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { AttachmentService } from '../../src/main/attachments/attachment-service'
import { searchWorkspaceFiles } from '../../src/main/attachments/workspace-files'
import type { OfficeManager } from '../../src/main/office/office-manager'

const temporaryDirectories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'huiagent-attachments-'))
  temporaryDirectories.push(directory)
  return directory
}

function service(dataDir: string): AttachmentService {
  return new AttachmentService(dataDir, {} as OfficeManager)
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('AttachmentService', () => {
  it('stages, finalizes and removes text attachments', async () => {
    const directory = await temporaryDirectory()
    const source = join(directory, 'notes.txt')
    await writeFile(source, '第一行\n第二行', 'utf8')
    const attachments = service(directory)
    await attachments.initialize()

    const [staged] = await attachments.ingestPaths([source])
    expect(staged).toMatchObject({
      name: 'notes.txt',
      kind: 'text',
      mimeType: 'text/plain'
    })
    expect(staged?.text).toContain('第一行')

    const sessionId = randomUUID()
    const [stored] = await attachments.finalize([staged!.id], sessionId)
    expect(stored?.storageKey).toContain(sessionId)
    expect((await attachments.readStored(stored!)).toString('utf8')).toContain(
      '第二行'
    )
    await attachments.removeSession(sessionId)
    await expect(attachments.readStored(stored!)).rejects.toThrow()
  })

  it('clones finalized attachments into an independent session', async () => {
    const directory = await temporaryDirectory()
    const source = join(directory, 'branch-notes.txt')
    await writeFile(source, '分支附件内容', 'utf8')
    const attachments = service(directory)
    await attachments.initialize()

    const [staged] = await attachments.ingestPaths([source])
    const sourceSessionId = randomUUID()
    const targetSessionId = randomUUID()
    const [stored] = await attachments.finalize(
      [staged!.id],
      sourceSessionId
    )
    const cloned = await attachments.cloneForSession(
      sourceSessionId,
      targetSessionId,
      [stored!]
    )
    const copied = cloned.get(stored!.storageKey)
    expect(copied?.storageKey).toContain(targetSessionId)
    expect(copied?.storageKey).not.toBe(stored!.storageKey)

    await attachments.removeSession(sourceSessionId)
    expect((await attachments.readStored(copied!)).toString('utf8')).toBe(
      '分支附件内容'
    )
  })

  it('accepts more than five attachments and rejects unsupported file types', async () => {
    const directory = await temporaryDirectory()
    const attachments = service(directory)
    await attachments.initialize()
    const files: string[] = []
    for (let index = 0; index < 6; index += 1) {
      const file = join(directory, `file-${index}.md`)
      await writeFile(file, `# ${index}`)
      files.push(file)
    }
    const ingested = await attachments.ingestPaths(files)
    expect(ingested).toHaveLength(6)
    const stored = await attachments.finalize(
      ingested.map((attachment) => attachment.id),
      randomUUID()
    )
    expect(stored).toHaveLength(6)

    const unsupported = join(directory, 'program.exe')
    await writeFile(unsupported, 'binary')
    await expect(attachments.ingestPaths([unsupported])).rejects.toThrow(
      /暂不支持/
    )
  })

  it('references only files inside the current workspace', async () => {
    const directory = await temporaryDirectory()
    const workspace = join(directory, 'workspace')
    await mkdir(workspace, { recursive: true })
    await writeFile(join(workspace, 'README.md'), '# HuiAgent')
    await writeFile(join(directory, 'outside.txt'), 'outside')
    const attachments = service(directory)
    await attachments.initialize()

    const attachment = await attachments.ingestWorkspaceFile(
      workspace,
      'README.md'
    )
    expect(attachment.name).toBe('README.md')
    await expect(
      attachments.ingestWorkspaceFile(workspace, '../outside.txt')
    ).rejects.toThrow(/工作区/)
  })

  it('stages videos as original files and resolves them by session', async () => {
    const directory = await temporaryDirectory()
    const source = join(directory, 'clip.mp4')
    const bytes = Buffer.from('fake-mp4-payload')
    await writeFile(source, bytes)
    const attachments = service(directory)
    await attachments.initialize()

    const [staged] = await attachments.ingestPaths([source])
    expect(staged).toMatchObject({
      name: 'clip.mp4',
      kind: 'video',
      mimeType: 'video/mp4',
      size: bytes.length
    })
    expect(staged?.text).toBeUndefined()

    const sessionId = randomUUID()
    const [stored] = await attachments.finalize([staged!.id], sessionId)
    expect((await attachments.readStored(stored!)).equals(bytes)).toBe(true)

    const resolved = await attachments.resolveStored(sessionId, stored!.id)
    expect(resolved.attachment).toMatchObject({
      id: stored!.id,
      name: 'clip.mp4',
      kind: 'video',
      storageKey: stored!.storageKey
    })
    expect((await readFile(resolved.path)).equals(bytes)).toBe(true)
    await expect(
      attachments.resolveStored(randomUUID(), stored!.id)
    ).rejects.toThrow()
  })

  it('stages audio files as original attachments', async () => {
    const directory = await temporaryDirectory()
    const source = join(directory, 'voice.mp3')
    const bytes = Buffer.from('fake-mp3-payload')
    await writeFile(source, bytes)
    const attachments = service(directory)
    await attachments.initialize()

    const [staged] = await attachments.ingestPaths([source])
    expect(staged).toMatchObject({
      name: 'voice.mp3',
      kind: 'audio',
      mimeType: 'audio/mpeg',
      size: bytes.length
    })
    expect(staged?.text).toBeUndefined()
    expect((await attachments.readStored(staged!)).equals(bytes)).toBe(true)
  })

  it('keeps TypeScript files classified as text, not MPEG transport streams', async () => {
    const directory = await temporaryDirectory()
    const source = join(directory, 'module.ts')
    await writeFile(source, 'export const value: number = 1', 'utf8')
    const attachments = service(directory)
    await attachments.initialize()

    const [staged] = await attachments.ingestPaths([source])
    expect(staged).toMatchObject({
      name: 'module.ts',
      kind: 'text',
      mimeType: 'text/plain'
    })
    expect(staged?.text).toContain('export const value')
  })

  it('stages pasted video bytes without treating them as text', async () => {
    const directory = await temporaryDirectory()
    const attachments = service(directory)
    await attachments.initialize()

    const attachment = await attachments.ingestClipboardFile({
      name: 'pasted.mov',
      mimeType: 'video/quicktime',
      bytes: new Uint8Array([0, 1, 2, 3, 4])
    })

    expect(attachment).toMatchObject({
      name: 'pasted.mov',
      kind: 'video',
      mimeType: 'video/quicktime',
      size: 5
    })
    expect(attachment.text).toBeUndefined()
  })

  it('stages clipboard images as normalized attachments', async () => {
    const directory = await temporaryDirectory()
    const attachments = service(directory)
    await attachments.initialize()
    const png = await sharp({
      create: {
        width: 2,
        height: 3,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 1 }
      }
    })
      .png()
      .toBuffer()

    const attachment = await attachments.ingestClipboardImage({
      name: 'clipboard-shot.png',
      mimeType: 'image/png',
      bytes: new Uint8Array(png)
    })

    expect(attachment).toMatchObject({
      name: 'clipboard-shot.png',
      kind: 'image',
      mimeType: 'image/png',
      width: 2,
      height: 3
    })
    expect((await attachments.readStored(attachment)).length).toBeGreaterThan(0)
    const preview = await attachments.readImagePreview(attachment, 128)
    expect(preview).toMatchObject({
      mimeType: 'image/png',
      width: 2,
      height: 3
    })
    expect(Buffer.from(preview.data, 'base64').length).toBeGreaterThan(0)
    await expect(
      attachments.ingestClipboardImage({
        mimeType: 'image/gif',
        bytes: new Uint8Array(png)
      })
    ).rejects.toThrow(/PNG/)
  })

  it('searches workspace files while ignoring build and dependency folders', async () => {
    const directory = await temporaryDirectory()
    await mkdir(join(directory, 'src'), { recursive: true })
    await mkdir(join(directory, 'node_modules', 'pkg'), { recursive: true })
    await mkdir(join(directory, 'out'), { recursive: true })
    await writeFile(join(directory, 'src', 'README.md'), '# readme')
    await writeFile(join(directory, 'node_modules', 'pkg', 'README.md'), '# hidden')
    await writeFile(join(directory, 'out', 'README.md'), '# hidden')

    const matches = await searchWorkspaceFiles(directory, 'readme')
    expect(matches.map((match) => match.path)).toEqual(['src/README.md'])
  })

  it('discards staged files without leaving a session attachment', async () => {
    const directory = await temporaryDirectory()
    const source = join(directory, 'draft.md')
    await writeFile(source, 'draft')
    const attachments = service(directory)
    await attachments.initialize()
    const [staged] = await attachments.ingestPaths([source])
    await attachments.discardStaged(staged!.id)
    await expect(
      readFile(
        join(directory, 'attachments', '.staging', staged!.id, 'draft.md')
      )
    ).rejects.toThrow()
  })
})
