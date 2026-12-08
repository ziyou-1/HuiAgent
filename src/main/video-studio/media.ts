import { execFile } from 'node:child_process'
import sharp from 'sharp'

export interface VideoProbe {
  durationSeconds: number
  width: number
  height: number
  fps: number
  hasVideo: boolean
  hasAudio: boolean
  videoCodec: string | null
  audioCodec: string | null
  formatName: string | null
  sizeBytes: number
}

export interface FrameSignature {
  brightness: number
  raw: Buffer
}

export interface Loudness {
  meanDbfs: number | null
  maxDbfs: number | null
}

interface RunOptions {
  timeoutMs: number
  signal?: AbortSignal
  maxBytes: number
}

const FFMPEG = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH?.trim() || 'ffprobe'

export function runBinary(
  command: string,
  args: string[],
  options: RunOptions
): Promise<Buffer> {
  return runBinaryResult(command, args, options).then((result) => result.stdout)
}

export function runBinaryResult(
  command: string,
  args: string[],
  options: RunOptions
): Promise<{ stdout: Buffer; stderr: Buffer }> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      windowsHide: true,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBytes,
      signal: options.signal,
      encoding: 'buffer'
    })
    const chunks: Buffer[] = []
    const errorChunks: Buffer[] = []
    let bytes = 0
    let errorBytes = 0
    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > options.maxBytes) {
        child.kill()
        reject(new Error('媒体命令输出超过大小限制'))
        return
      }
      chunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      errorBytes += chunk.length
      if (errorBytes > options.maxBytes) {
        child.kill()
        reject(new Error('媒体命令错误输出超过大小限制'))
        return
      }
      errorChunks.push(chunk)
    })
    child.once('error', (error) => reject(error))
    child.once('close', (code) => {
      if (code === 0) {
        resolve({
          stdout: Buffer.concat(chunks),
          stderr: Buffer.concat(errorChunks)
        })
        return
      }
      reject(new Error(`${command} 执行失败（退出码 ${code ?? 'unknown'}）`))
    })
  })
}

export async function probeVideo(
  filePath: string,
  signal?: AbortSignal
): Promise<VideoProbe> {
  const output = await runBinary(
    FFPROBE,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath
    ],
    { timeoutMs: 60_000, signal, maxBytes: 8 * 1024 * 1024 }
  )
  const parsed = JSON.parse(output.toString('utf8')) as {
    streams?: Array<{
      codec_type?: string
      codec_name?: string
      width?: number
      height?: number
      r_frame_rate?: string
      avg_frame_rate?: string
      duration?: string
    }>
    format?: { duration?: string; format_name?: string; size?: string }
  }
  const video = parsed.streams?.find((stream) => stream.codec_type === 'video')
  const audio = parsed.streams?.find((stream) => stream.codec_type === 'audio')
  return {
    durationSeconds: Number(
      parsed.format?.duration ?? video?.duration ?? audio?.duration ?? 0
    ),
    width: Number(video?.width ?? 0),
    height: Number(video?.height ?? 0),
    fps: parseRate(video?.r_frame_rate) ?? parseRate(video?.avg_frame_rate) ?? 0,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    formatName: parsed.format?.format_name ?? null,
    sizeBytes: Number(parsed.format?.size ?? 0)
  }
}

function parseRate(value: string | undefined): number | null {
  if (!value) return null
  const [left, right] = value.split('/').map(Number)
  if (!left || !right || !Number.isFinite(left) || !Number.isFinite(right)) {
    return null
  }
  return left / right
}

export async function detectSceneCuts(
  filePath: string,
  signal?: AbortSignal,
  threshold = 0.28
): Promise<number[]> {
  try {
    const result = await runBinaryResult(
      FFMPEG,
      [
        '-hide_banner',
        '-i',
        filePath,
        '-vf',
        `select='gt(scene,${threshold})',showinfo`,
        '-an',
        '-f',
        'null',
        '-'
      ],
      { timeoutMs: 120_000, signal, maxBytes: 16 * 1024 * 1024 }
    )
    const lines = result.stderr.toString('utf8').split(/\r?\n/)
    const times: number[] = []
    for (const line of lines) {
      const match = line.match(/pts_time:([0-9]+(?:\.[0-9]+)?)/)
      if (!match?.[1]) continue
      const seconds = Number(match[1])
      if (!Number.isFinite(seconds) || seconds < 0.05) continue
      if (times.some((value) => Math.abs(value - seconds) < 0.05)) continue
      times.push(seconds)
    }
    return times.sort((left, right) => left - right)
  } catch {
    return []
  }
}

export async function detectBlackSegments(
  filePath: string,
  signal?: AbortSignal
) {
  return detectSegments(filePath, 'black', signal)
}

export async function detectFreezeSegments(
  filePath: string,
  signal?: AbortSignal
) {
  return detectSegments(filePath, 'freeze', signal)
}

export async function detectSilenceSegments(
  filePath: string,
  signal?: AbortSignal
) {
  return detectSegments(filePath, 'silence', signal)
}

async function detectSegments(
  filePath: string,
  kind: 'black' | 'freeze' | 'silence',
  signal?: AbortSignal
) {
  const args =
    kind === 'black'
      ? ['-vf', 'blackdetect=d=0.1:pix_th=0.10']
      : kind === 'freeze'
        ? ['-vf', 'freezedetect=n=-60dB:d=0.4']
        : ['-af', 'silencedetect=noise=-50dB:d=0.4']
  try {
    const result = await runBinaryResult(
      FFMPEG,
      ['-hide_banner', '-i', filePath, ...args, '-f', 'null', '-'],
      { timeoutMs: 120_000, signal, maxBytes: 16 * 1024 * 1024 }
    )
    const text = result.stderr.toString('utf8')
    const segments: Array<{ startMs: number; endMs: number; durationMs: number }> = []
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes(`${kind}_start`)) continue
      const start = numberAfter(line, `${kind}_start`)
      const end = numberAfter(line, `${kind}_end`)
      const duration = numberAfter(line, `${kind}_duration`)
      if (start === null) continue
      const startMs = Math.round(start * 1000)
      const endMs = end === null ? startMs : Math.round(end * 1000)
      segments.push({
        startMs,
        endMs,
        durationMs:
          duration === null
            ? Math.max(0, endMs - startMs)
            : Math.round(duration * 1000)
      })
    }
    return segments
  } catch {
    return []
  }
}

function numberAfter(line: string, key: string): number | null {
  const match = line.match(new RegExp(`${key}:\\s*([0-9]+(?:\\.[0-9]+)?)`))
  if (!match?.[1]) return null
  const value = Number(match[1])
  return Number.isFinite(value) ? value : null
}

export async function measureLoudness(
  filePath: string,
  signal?: AbortSignal
): Promise<Loudness | null> {
  try {
    const result = await runBinaryResult(
      FFMPEG,
      [
        '-hide_banner',
        '-i',
        filePath,
        '-map',
        '0:a:0',
        '-af',
        'volumedetect',
        '-f',
        'null',
        '-'
      ],
      { timeoutMs: 120_000, signal, maxBytes: 8 * 1024 * 1024 }
    )
    const text = result.stderr.toString('utf8')
    const mean = text.match(/mean_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB/i)
    const max = text.match(/max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB/i)
    return {
      meanDbfs: parseDbfs(mean?.[1]),
      maxDbfs: parseDbfs(max?.[1])
    }
  } catch {
    return null
  }
}

function parseDbfs(value: string | undefined): number | null {
  if (!value) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export async function extractFrame(
  filePath: string,
  atSeconds: number,
  width = 640,
  signal?: AbortSignal
): Promise<Buffer> {
  return runBinary(
    FFMPEG,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      Math.max(0, atSeconds).toFixed(3),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-vf',
      `scale=${Math.max(64, Math.round(width))}:-2`,
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      'pipe:1'
    ],
    { timeoutMs: 60_000, signal, maxBytes: 30 * 1024 * 1024 }
  )
}

export async function frameSignature(frame: Buffer): Promise<FrameSignature> {
  const { data } = await sharp(frame)
    .resize({ width: 96, height: 54, fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true })
  let total = 0
  for (const value of data) total += value
  return {
    brightness: data.length > 0 ? total / data.length : 0,
    raw: data
  }
}

export function meanAbsoluteDifference(left: Buffer, right: Buffer): number {
  const length = Math.min(left.length, right.length)
  if (length === 0) return 0
  let total = 0
  for (let index = 0; index < length; index += 1) {
    total += Math.abs((left[index] ?? 0) - (right[index] ?? 0))
  }
  return total / length
}

export async function estimateBpm(
  filePath: string,
  signal?: AbortSignal
): Promise<{ bpm: number; confidence: number } | null> {
  try {
    const pcm = await runBinary(
      FFMPEG,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        filePath,
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        '11025',
        '-f',
        's16le',
        'pipe:1'
      ],
      { timeoutMs: 120_000, signal, maxBytes: 64 * 1024 * 1024 }
    )
    const samples = new Int16Array(
      pcm.buffer,
      pcm.byteOffset,
      Math.floor(pcm.length / 2)
    )
    const window = 512
    const frameRate = 11025 / window
    const energies: number[] = []
    for (let start = 0; start + window <= samples.length; start += window) {
      let sum = 0
      for (let index = 0; index < window; index += 1) {
        const value = (samples[start + index] ?? 0) / 32768
        sum += value * value
      }
      energies.push(Math.sqrt(sum / window))
    }
    if (energies.length < 32) return null
    const peak = Math.max(...energies)
    if (peak <= 0.0001) return null
    const onsets = energies.map((value, index) =>
      index === 0
        ? 0
        : Math.max(0, value - (energies[index - 1] ?? 0)) / peak
    )
    const minLag = Math.max(4, Math.round((frameRate * 60) / 180))
    const maxLag = Math.min(
      onsets.length - 2,
      Math.round((frameRate * 60) / 60)
    )
    let bestLag = 0
    let bestScore = 0
    let totalScore = 0
    let count = 0
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let score = 0
      for (let index = 0; index + lag < onsets.length; index += 1) {
        score += (onsets[index] ?? 0) * (onsets[index + lag] ?? 0)
      }
      totalScore += score
      count += 1
      if (score > bestScore) {
        bestScore = score
        bestLag = lag
      }
    }
    if (bestLag === 0) return null
    const confidence = bestScore / (totalScore / Math.max(1, count) + 1e-9)
    if (confidence < 1.15) return null
    let bpm = (60 * frameRate) / bestLag
    while (bpm < 70) bpm *= 2
    while (bpm > 180) bpm /= 2
    return {
      bpm: Math.round(bpm),
      confidence: Math.round(confidence * 100) / 100
    }
  } catch {
    return null
  }
}

export function cadenceVariation(shotDurationsMs: number[]): number {
  if (shotDurationsMs.length < 2) return 0
  const mean =
    shotDurationsMs.reduce((total, value) => total + value, 0) /
    shotDurationsMs.length
  if (mean <= 0) return 0
  const variance =
    shotDurationsMs.reduce(
      (total, value) => total + (value - mean) * (value - mean),
      0
    ) / shotDurationsMs.length
  return Math.sqrt(variance) / mean
}
