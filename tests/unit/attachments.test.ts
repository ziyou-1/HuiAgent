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

  it('enforces attachment count and supported file types', async () => {
    const directory = await temporaryDirectory()
    const attachments = service(directory)
    await attachments.initialize()
    const files: string[] = []
    for (let index = 0; index < 6; index += 1) {
      const file = join(directory, `file-${index}.md`)
      await writeFile(file, `# ${index}`)
      files.push(file)
    }
    await expect(attachments.ingestPaths(files)).rejects.toThrow(/最多.*5/)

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
