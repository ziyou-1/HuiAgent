import { extname } from 'node:path'
import type { AttachmentKind } from '@shared/contracts'

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])
const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.m4v',
  '.mov',
  '.webm',
  '.mkv',
  '.avi',
  '.wmv',
  '.flv',
  '.mpeg',
  '.mpg',
  '.m2ts',
  '.3gp'
])
const AUDIO_EXTENSIONS = new Set([
  '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wma'
])
const DOCUMENT_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.pptx'])
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.csv',
  '.tsv',
  '.log',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.less',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.py',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.go',
  '.rs',
  '.rb',
  '.php',
  '.sh',
  '.ps1',
  '.sql',
  '.bat',
  '.cmd',
  '.env',
  '.gitignore',
  '.dockerignore',
  '.editorconfig'
])

export function classifyAttachment(name: string): AttachmentKind | null {
  const extension = extname(name).toLowerCase()
  if (IMAGE_EXTENSIONS.has(extension)) return 'image'
  if (VIDEO_EXTENSIONS.has(extension)) return 'video'
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio'
  if (DOCUMENT_EXTENSIONS.has(extension)) return 'document'
  if (TEXT_EXTENSIONS.has(extension) || !extension) return 'text'
  return null
}

export function attachmentMimeType(
  name: string,
  kind: AttachmentKind
): string {
  const extension = extname(name).toLowerCase()
  if (kind === 'image') {
    if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg'
    if (extension === '.webp') return 'image/webp'
    return 'image/png'
  }
  if (kind === 'video') {
    if (extension === '.mov') return 'video/quicktime'
    if (extension === '.webm') return 'video/webm'
    if (extension === '.mkv') return 'video/x-matroska'
    if (extension === '.avi') return 'video/x-msvideo'
    if (extension === '.wmv') return 'video/x-ms-wmv'
    if (extension === '.flv') return 'video/x-flv'
    if (extension === '.mpeg' || extension === '.mpg') return 'video/mpeg'
    if (extension === '.m2ts') return 'video/mp2t'
    if (extension === '.3gp') return 'video/3gpp'
    return 'video/mp4'
  }
  if (kind === 'audio') {
    if (extension === '.wav') return 'audio/wav'
    if (extension === '.m4a') return 'audio/mp4'
    if (extension === '.aac') return 'audio/aac'
    if (extension === '.flac') return 'audio/flac'
    if (extension === '.ogg' || extension === '.oga') return 'audio/ogg'
    if (extension === '.opus') return 'audio/opus'
    if (extension === '.wma') return 'audio/x-ms-wma'
    return 'audio/mpeg'
  }
  if (extension === '.pdf') return 'application/pdf'
  if (extension === '.docx') {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  }
  if (extension === '.xlsx') {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  }
  if (extension === '.pptx') {
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  }
  if (extension === '.json' || extension === '.jsonc') return 'application/json'
  if (extension === '.csv') return 'text/csv'
  if (extension === '.xml' || extension === '.html' || extension === '.htm') {
    return 'text/html'
  }
  return 'text/plain'
}
