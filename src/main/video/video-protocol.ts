import { protocol } from 'electron'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import {
  parseVideoArtifactUrl,
  VIDEO_ARTIFACT_SCHEME
} from '@shared/video-preview'
import type { HuiDatabase, VideoJobRecord } from '../db/database'

const CHUNK_END = 8 * 1024 * 1024

function contentType(path: string): string {
  const extension = extname(path).toLowerCase()
  if (extension === '.mp4' || extension === '.m4v') return 'video/mp4'
  if (extension === '.webm') return 'video/webm'
  if (extension === '.mov') return 'video/quicktime'
  if (extension === '.mkv') return 'video/x-matroska'
  if (extension === '.avi') return 'video/x-msvideo'
  return 'application/octet-stream'
}

function artifactPath(
  job: VideoJobRecord,
  variant: string
): string | null {
  const artifact = job.artifacts.find(
    (item) => item.variant === variant && item.localPath
  )
  if (artifact?.localPath) return artifact.localPath
  if (variant === 'final' && job.localOutputPath) return job.localOutputPath
  return null
}

function parseRange(
  header: string | null,
  size: number
): { start: number; end: number } | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const startText = match[1] ?? ''
  const endText = match[2] ?? ''
  if (!startText && !endText) return null

  if (!startText) {
    const suffixLength = Number(endText)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return null
    const start = Math.max(0, size - suffixLength)
    return { start, end: size - 1 }
  }

  const start = Number(startText)
  const requestedEnd = endText ? Number(endText) : null
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start >= size ||
    (requestedEnd !== null &&
      (!Number.isSafeInteger(requestedEnd) || requestedEnd < start))
  ) {
    return null
  }
  return {
    start,
    end:
      requestedEnd === null
        ? Math.min(size - 1, start + CHUNK_END - 1)
        : Math.min(size - 1, requestedEnd)
  }
}

export function registerVideoProtocolScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: VIDEO_ARTIFACT_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }
  ])
}

export function handleVideoProtocol(db: HuiDatabase): void {
  protocol.handle(VIDEO_ARTIFACT_SCHEME, async (request) => {
    const location = parseVideoArtifactUrl(request.url)
    if (!location) {
      return new Response('Not found', { status: 404 })
    }
    const job = db.getVideoJobByAutovideoId(location.jobId)
    const path = job ? artifactPath(job, location.variant) : null
    const info = path ? await stat(path).catch(() => null) : null
    if (!path || !info?.isFile()) {
      return new Response('Not found', { status: 404 })
    }

    const headers = {
      'accept-ranges': 'bytes',
      'access-control-allow-origin': '*',
      'access-control-expose-headers':
        'accept-ranges, content-length, content-range, content-type',
      'cache-control': 'no-store',
      'content-type': contentType(path)
    }
    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          ...headers,
          'content-length': String(info.size)
        }
      })
    }

    const rangeHeader = request.headers.get('range')
    const range = parseRange(rangeHeader, info.size)
    if (rangeHeader && !range) {
      return new Response(null, {
        status: 416,
        headers: {
          ...headers,
          'content-range': `bytes */${info.size}`
        }
      })
    }
    if (range) {
      const stream = createReadStream(path, {
        start: range.start,
        end: range.end
      })
      return new Response(
        Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>,
        {
          status: 206,
          headers: {
            ...headers,
            'content-length': String(range.end - range.start + 1),
            'content-range': `bytes ${range.start}-${range.end}/${info.size}`
          }
        }
      )
    }

    return new Response(
      Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>,
      {
        status: 200,
        headers: {
          ...headers,
          'content-length': String(info.size)
        }
      }
    )
  })
}
