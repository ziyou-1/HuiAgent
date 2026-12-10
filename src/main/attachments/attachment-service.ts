import { randomUUID } from 'node:crypto'
import {
  cp,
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
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024
const MAX_AUDIO_BYTES = 256 * 1024 * 1024
const MAX_VIDEO_BUFFER_BYTES = 256 * 1024 * 1024
const MAX_TEXT_BYTES = 256 * 1024
const MAX_DOCUMENT_CHARS = 100_000
const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000

export const MAX_ATTACHMENTS_TOTAL_BYTES = 2 * 1024 * 1024 * 1024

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

function extensionForVideoMime(
  name: string | undefined,
  mimeType: string
): string | null {
  const namedExtension = name ? extname(name).toLowerCase() : ''
  if (classifyAttachment(name ?? '') === 'video' && namedExtension) {
    return namedExtension
  }
  switch (mimeType.toLowerCase()) {
    case 'video/mp4':
      return '.mp4'
    case 'video/quicktime':
      return '.mov'
    case 'video/webm':
      return '.webm'
    case 'video/x-matroska':
      return '.mkv'
    case 'video/x-msvideo':
      return '.avi'
    case 'video/x-ms-wmv':
      return '.wmv'
    case 'video/x-flv':
      return '.flv'
    case 'video/mpeg':
      return '.mpg'
    case 'video/mp2t':
      return '.m2ts'
    case 'video/3gpp':
      return '.3gp'
    default:
      return null
  }
}

function extensionForAudioMime(
  name: string | undefined,
  mimeType: string
): string | null {
  const namedExtension = name ? extname(name).toLowerCase() : ''
  if (classifyAttachment(name ?? '') === 'audio' && namedExtension) {
    return namedExtension
  }
  return {
    'audio/mpeg': '.mp3',
    'audio/mp3': '.mp3',
    'audio/wav': '.wav',
    'audio/x-wav': '.wav',
    'audio/mp4': '.m4a',
    'audio/aac': '.aac',
    'audio/flac': '.flac',
    'audio/ogg': '.ogg',
    'audio/opus': '.opus',
    'audio/x-ms-wma': '.wma'
  }[mimeType.toLowerCase()] ?? null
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
    let total = 0
    for (const path of unique) {
      const info = await stat(path)
      if (!info.isFile()) throw new Error(`不是普通文件：${basename(path)}`)
      const kind = classifyAttachment(basename(path))
      if (!kind) {
        throw new Error(
          `暂不支持该文件类型：${basename(path)}。支持文本/代码、图片、音频、视频、PDF、DOCX、XLSX 和 PPTX。`
        )
      }
      const limit = kind === 'video'
        ? MAX_VIDEO_BYTES
        : kind === 'audio'
          ? MAX_AUDIO_BYTES
          : MAX_ATTACHMENT_BYTES
      if (info.size > limit) {
        throw new Error(
          `${kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '文件'}超过 ${
            kind === 'video' ? '1 GB' : kind === 'audio' ? '256 MB' : '20 MB'
          }：${basename(path)}`
        )
      }
      total += info.size
    }
    if (total > MAX_ATTACHMENTS_TOTAL_BYTES) {
      throw new Error('附件总大小不能超过 2 GB')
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

  async ingestClipboardFile(input: {
    name?: string
    mimeType: string
    bytes: Uint8Array
  }): Promise<FileAttachment> {
    if (input.mimeType.toLowerCase().startsWith('image/')) {
      return this.ingestClipboardImage(input)
    }
    const extension = extensionForVideoMime(input.name, input.mimeType) ??
      extensionForAudioMime(input.name, input.mimeType)
    if (!extension) {
      throw new Error(
        '剪贴板文件格式不受支持，仅支持图片、MP3、WAV、M4A、FLAC、OGG、OPUS 或常见视频'
      )
    }
    const bytes = Buffer.from(input.bytes)
    const isAudio = extensionForAudioMime(input.name, input.mimeType) !== null
    if (bytes.length === 0) throw new Error(`剪贴板${isAudio ? '音频' : '视频'}为空`)
    const maxBufferBytes = isAudio ? MAX_AUDIO_BYTES : MAX_VIDEO_BUFFER_BYTES
    if (bytes.length > maxBufferBytes) {
      throw new Error(
        `无法读取该${isAudio ? '音频' : '视频'}的本地路径，且文件超过 256 MB。请使用“添加文件”或直接拖拽文件。`
      )
    }
    const temporaryDirectory = join(
      this.stagingRoot,
      `.clipboard-${randomUUID()}`
    )
    await mkdir(temporaryDirectory, { recursive: true })
    try {
      const requestedName = input.name?.trim()
        ? safeName(input.name)
        : `粘贴视频-${new Date()
            .toISOString()
            .replace(/[-:TZ.]/g, '')
            .slice(0, 14)}${extension}`
      const displayName = extname(requestedName)
        ? requestedName
        : `${requestedName}${extension}`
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

  async cloneForSession(
    sourceSessionId: string,
    targetSessionId: string,
    values: FileAttachment[]
  ): Promise<Map<string, FileAttachment>> {
    this.assertId(sourceSessionId)
    this.assertId(targetSessionId)
    const cloned = new Map<string, FileAttachment>()
    const prefix = `${sourceSessionId}/`
    for (const attachment of values) {
      if (cloned.has(attachment.storageKey)) continue
      if (!attachment.storageKey.startsWith(prefix)) {
        throw new Error('附件不属于源会话，无法创建分支')
      }
      const [, attachmentId] = attachment.storageKey.split('/')
      if (!attachmentId) throw new Error('附件存储路径无效')
      this.assertId(attachmentId)
      const sourceDirectory = join(this.root, sourceSessionId, attachmentId)
      const targetDirectory = join(this.root, targetSessionId, attachmentId)
      await mkdir(join(this.root, targetSessionId), { recursive: true })
      await cp(sourceDirectory, targetDirectory, {
        recursive: true,
        errorOnExist: true,
        force: false
      })
      const metadataPath = join(
        targetDirectory,
        '.huiagent-attachment.json'
      )
      const staged = JSON.parse(
        await readFile(metadataPath, 'utf8')
      ) as StagedAttachment
      if (!staged.attachment || staged.attachment.id !== attachmentId) {
        throw new Error('附件记录无效')
      }
      const targetPath = join(targetDirectory, basename(staged.originalPath))
      const updated: FileAttachment = {
        ...staged.attachment,
        storageKey: relative(this.root, targetPath).split('\\').join('/')
      }
      await writeFile(
        metadataPath,
        JSON.stringify({
          attachment: updated,
          originalPath: targetPath
        } satisfies StagedAttachment),
        'utf8'
      )
      cloned.set(attachment.storageKey, updated)
    }
    return cloned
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

  async resolveStored(
    sessionId: string,
    attachmentId: string
  ): Promise<{ attachment: FileAttachment; path: string }> {
    this.assertId(sessionId)
    this.assertId(attachmentId)
    const directory = join(this.root, sessionId, attachmentId)
    const raw = await readFile(
      join(directory, '.huiagent-attachment.json'),
      'utf8'
    )
    const staged = JSON.parse(raw) as StagedAttachment
    if (!staged.attachment || staged.attachment.id !== attachmentId) {
      throw new Error('附件记录无效')
    }
    const target = join(directory, basename(staged.originalPath))
    const info = await stat(target)
    if (!info.isFile()) throw new Error('附件文件不存在')
    const storageKey = relative(this.root, target).split('\\').join('/')
    return {
      attachment: { ...staged.attachment, storageKey },
      path: target
    }
  }

  private async ingestPath(
    sourcePath: string,
    displayName = basename(sourcePath)
  ): Promise<FileAttachment> {
    const kind = classifyAttachment(displayName)
    if (!kind) {
      throw new Error(
        `暂不支持该文件类型：${displayName}。支持文本/代码、图片、音频、视频、PDF、DOCX、XLSX 和 PPTX。`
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
    } else if (kind === 'document') {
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
