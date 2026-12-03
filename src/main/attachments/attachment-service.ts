import { randomUUID } from 'node:crypto'
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import {
  basename,
  extname,
  isAbsolute,
  join,
  relative,
  resolve
} from 'node:path'
import sharp from 'sharp'
import type { FileAttachment } from '@shared/contracts'
import type { OfficeManager } from '../office/office-manager'
import { resolveToolPath } from '../tools/workspace'
import {
  attachmentMimeType,
  classifyAttachment
} from './attachment-types'

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
const MAX_TEXT_BYTES = 256 * 1024
const MAX_DOCUMENT_CHARS = 100_000
const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000

export const MAX_ATTACHMENTS_PER_MESSAGE = 5
export const MAX_ATTACHMENTS_TOTAL_BYTES = 50 * 1024 * 1024

interface StagedAttachment {
  attachment: FileAttachment
  originalPath: string
}

function safeName(name: string): string {
  const cleaned = Array.from(basename(name))
    .map((character) =>
      character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character)
        ? '_'
        : character
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
  return cleaned || 'attachment'
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function normalizeText(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
}

export class AttachmentService {
  private readonly root: string
  private readonly stagingRoot: string

  constructor(
    dataDir: string,
    private readonly office: OfficeManager
  ) {
    this.root = join(dataDir, 'attachments')
    this.stagingRoot = join(this.root, '.staging')
  }

  async initialize(): Promise<void> {
    await mkdir(this.stagingRoot, { recursive: true })
    const entries = await readdir(this.stagingRoot, { withFileTypes: true })
    const cutoff = Date.now() - STAGING_MAX_AGE_MS
    await Promise.all(
      entries.map(async (entry) => {
        if (!entry.isDirectory()) return
        const path = join(this.stagingRoot, entry.name)
        try {
          const info = await stat(path)
          if (info.mtimeMs < cutoff) {
            await rm(path, { recursive: true, force: true })
          }
        } catch {
          // A concurrent cleanup can remove the directory first.
        }
      })
    )
  }

  async ingestPaths(paths: string[]): Promise<FileAttachment[]> {
    const unique = [...new Set(paths.map((path) => resolve(path)))]
    if (unique.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new Error(`单条消息最多添加 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`)
    }
    let total = 0
    for (const path of unique) {
      const info = await stat(path)
      if (!info.isFile()) throw new Error(`不是普通文件：${basename(path)}`)
      if (info.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`文件超过 20 MB：${basename(path)}`)
      }
      total += info.size
    }
    if (total > MAX_ATTACHMENTS_TOTAL_BYTES) {
      throw new Error('附件总大小不能超过 50 MB')
    }
    const attachments: FileAttachment[] = []
    for (const path of unique) {
      attachments.push(await this.ingestPath(path))
    }
    return attachments
  }

  async ingestWorkspaceFile(
    workspacePath: string | null,
    relativePath: string
  ): Promise<FileAttachment> {
    const resolved = await resolveToolPath(workspacePath, relativePath, {
      fullAccess: false,
      allowExternal: false,
      forWrite: false
    })
    if (resolved.external) throw new Error('引用文件必须位于当前工作区')
    const info = await stat(resolved.target)
    if (!info.isFile()) throw new Error('引用目标不是文件')
    return this.ingestPath(resolved.target, relativePath)
  }

  async ingestClipboardImage(input: {
    name?: string
    mimeType: string
    bytes: Uint8Array
  }): Promise<FileAttachment> {
    const mimeType = input.mimeType.toLowerCase()
    const extension =
      mimeType === 'image/png'
        ? '.png'
        : mimeType === 'image/jpeg' || mimeType === 'image/jpg'
          ? '.jpg'
          : mimeType === 'image/webp'
            ? '.webp'
            : null
    if (!extension) {
      throw new Error('剪贴板图片格式不受支持，仅支持 PNG、JPEG 和 WebP')
    }
    const bytes = Buffer.from(input.bytes)
    if (bytes.length === 0) throw new Error('剪贴板图片为空')
    if (bytes.length > MAX_ATTACHMENT_BYTES) {
      throw new Error('剪贴板图片超过 20 MB')
    }

    const temporaryDirectory = join(
      this.stagingRoot,
      `.clipboard-${randomUUID()}`
    )
    await mkdir(temporaryDirectory, { recursive: true })
    try {
      const requestedBase = input.name
        ? basename(input.name, extname(input.name))
        : `粘贴图片-${new Date()
            .toISOString()
            .replace(/[-:TZ.]/g, '')
            .slice(0, 14)}`
      const displayName = `${safeName(requestedBase)}${extension}`
      const sourcePath = join(temporaryDirectory, `source${extension}`)
      await writeFile(sourcePath, bytes)
      return await this.ingestPath(sourcePath, displayName)
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true })
    }
  }

  async finalize(
    attachmentIds: string[],
    sessionId: string
  ): Promise<FileAttachment[]> {
    const ids = [...new Set(attachmentIds)]
    if (ids.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new Error(`单条消息最多添加 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`)
    }
    const result: FileAttachment[] = []
    for (const id of ids) {
      const staged = await this.readStaged(id)
      const targetRoot = join(this.root, sessionId)
      const targetDir = join(targetRoot, id)
      await mkdir(targetRoot, { recursive: true })
      await rename(join(this.stagingRoot, id), targetDir)
      const storedName = basename(staged.originalPath)
      result.push({
        ...staged.attachment,
        storageKey: join(sessionId, id, storedName).split('\\').join('/')
      })
    }
    return result
  }

  async discardStaged(id: string): Promise<void> {
    this.assertId(id)
    await rm(join(this.stagingRoot, id), { recursive: true, force: true })
  }

  async removeSession(sessionId: string): Promise<void> {
    this.assertId(sessionId)
    await rm(join(this.root, sessionId), { recursive: true, force: true })
  }

  async readImage(
    attachment: FileAttachment
  ): Promise<{ data: string; mimeType: string }> {
    const bytes = await readFile(this.resolveStorageKey(attachment.storageKey))
    return {
      data: bytes.toString('base64'),
      mimeType: attachment.mimeType
    }
  }

  async readImagePreview(
    attachment: FileAttachment,
    maxDimension = 480
  ): Promise<{
    data: string
    mimeType: 'image/png'
    width: number
    height: number
  }> {
    if (attachment.kind !== 'image' || !attachment.mimeType.startsWith('image/')) {
      throw new Error('该附件不是图片')
    }
    const dimension = Math.min(
      1024,
      Math.max(64, Math.floor(Number(maxDimension) || 480))
    )
    const bytes = await readFile(this.resolveStorageKey(attachment.storageKey))
    const preview = await sharp(bytes)
      .rotate()
      .resize({
        width: dimension,
        height: dimension,
        fit: 'inside',
        withoutEnlargement: true
      })
      .png({ compressionLevel: 8 })
      .toBuffer({ resolveWithObject: true })
    return {
      data: preview.data.toString('base64'),
      mimeType: 'image/png',
      width: preview.info.width,
      height: preview.info.height
    }
  }

  async readStored(attachment: FileAttachment): Promise<Buffer> {
    return readFile(this.resolveStorageKey(attachment.storageKey))
  }

  private async ingestPath(
    sourcePath: string,
    displayName = basename(sourcePath)
  ): Promise<FileAttachment> {
    const kind = classifyAttachment(displayName)
    if (!kind) {
      throw new Error(
        `暂不支持该文件类型：${displayName}。支持文本/代码、图片、PDF、DOCX、XLSX 和 PPTX。`
      )
    }
    const id = randomUUID()
    const directory = join(this.stagingRoot, id)
    await mkdir(directory, { recursive: true })
    const storedName = safeName(displayName)
    let targetPath = join(directory, storedName)
    await copyFile(sourcePath, targetPath)
    let mimeType = attachmentMimeType(displayName, kind)
    let text: string | undefined
    let width: number | undefined
    let height: number | undefined

    if (kind === 'text') {
      const info = await stat(targetPath)
      const bytes = await readFile(targetPath)
      text = normalizeText(
        bytes.subarray(0, Math.min(bytes.length, MAX_TEXT_BYTES)).toString('utf8')
      )
      if (info.size > MAX_TEXT_BYTES) {
        text += '\n\n[内容已截断]'
      }
    } else if (kind === 'image') {
      const imagePath = join(directory, 'image.png')
      const metadata = await sharp(sourcePath)
        .rotate()
        .resize({
          width: 2048,
          height: 2048,
          fit: 'inside',
          withoutEnlargement: true
        })
        .png({ compressionLevel: 8 })
        .toFile(imagePath)
      if (targetPath !== imagePath) await rm(targetPath, { force: true })
      targetPath = imagePath
      mimeType = 'image/png'
      width = metadata.width
      height = metadata.height
    } else {
      const extracted = await this.office.extractText(
        targetPath,
        MAX_DOCUMENT_CHARS
      )
      text = normalizeText(extracted).slice(0, MAX_DOCUMENT_CHARS)
      if (extracted.length > MAX_DOCUMENT_CHARS) {
        text += '\n\n[内容已截断]'
      }
    }

    const info = await stat(targetPath)
    const attachment: FileAttachment = {
      id,
      name: displayName,
      mimeType,
      size: info.size,
      kind,
      storageKey: relative(this.root, targetPath).split('\\').join('/'),
      ...(text ? { text } : {}),
      ...(width && height ? { width, height } : {})
    }
    await writeFile(
      join(directory, '.huiagent-attachment.json'),
      JSON.stringify({
        attachment,
        originalPath: targetPath
      } satisfies StagedAttachment),
      'utf8'
    )
    return attachment
  }

  private async readStaged(id: string): Promise<StagedAttachment> {
    this.assertId(id)
    const raw = await readFile(
      join(this.stagingRoot, id, '.huiagent-attachment.json'),
      'utf8'
    )
    const staged = JSON.parse(raw) as StagedAttachment
    if (!staged.attachment || staged.attachment.id !== id) {
      throw new Error('附件暂存记录无效')
    }
    return staged
  }

  private resolveStorageKey(storageKey: string): string {
    const target = resolve(this.root, storageKey)
    if (!isInside(this.root, target)) throw new Error('附件路径越界')
    return target
  }

  private assertId(id: string): void {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('附件标识无效')
  }
}
