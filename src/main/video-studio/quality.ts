import { stat } from 'node:fs/promises'
import sharp from 'sharp'
import {
  cadenceVariation,
  detectSceneCuts,
  detectSilenceSegments,
  extractFrame,
  frameSignature,
  meanAbsoluteDifference,
  measureLoudness,
  probeVideo
} from './media'
import type {
  AuditStatus,
  VideoAuditCheck,
  VideoAuditMetrics,
  VideoAuditResult
} from './types'

export interface QualityAuditOptions {
  filePath: string
  expectedAspectRatio?: string
  maxFrames?: number
  signal?: AbortSignal
}

export function compactVideoAudit(audit: VideoAuditResult) {
  const { frames, ...rest } = audit
  return { ...rest, frameCount: frames.length }
}

export async function auditVideoFile(
  options: QualityAuditOptions
): Promise<VideoAuditResult> {
  const info = await stat(options.filePath).catch(() => null)
  if (!info?.isFile() || info.size <= 0) {
    throw new Error('视频文件不存在或为空')
  }
  const probe = await probeVideo(options.filePath, options.signal)
  const checks: VideoAuditCheck[] = []
  const suggestions: string[] = []
  pushCheck(
    checks,
    'video-stream',
    '视频流',
    probe.hasVideo ? 'pass' : 'fail',
    probe.hasVideo ? `编码 ${probe.videoCodec ?? '未知'}` : '没有视频流'
  )
  pushCheck(
    checks,
    'audio-stream',
    '音频流',
    probe.hasAudio ? 'pass' : 'fail',
    probe.hasAudio ? `编码 ${probe.audioCodec ?? '未知'}` : '没有音频流'
  )
  pushCheck(
    checks,
    'duration',
    '时长',
    probe.durationSeconds > 0.5 ? 'pass' : 'fail',
    probe.durationSeconds > 0.5
      ? `${probe.durationSeconds.toFixed(2)} 秒`
      : '视频时长必须大于 0.5 秒'
  )
  if (options.expectedAspectRatio) {
    const aspect = checkAspectRatio(
      probe.width,
      probe.height,
      options.expectedAspectRatio
    )
    pushCheck(
      checks,
      'aspect-ratio',
      '画幅',
      aspect.pass ? 'pass' : 'fail',
      `${probe.width}x${probe.height}；${aspect.message}`
    )
  }
  if (probe.hasVideo && probe.durationSeconds > 0) {
    const durationMs = Math.round(probe.durationSeconds * 1000)
    const frameCount = Math.max(6, Math.min(48, options.maxFrames ?? 16))
    const times = sampleTimes(durationMs, frameCount)
    const signatures: Array<{ brightness: number; raw: Buffer }> = []
    const captured: Array<{
      atMs: number
      buffer: Buffer
      width: number
      height: number
    }> = []
    for (const atMs of times) {
      if (options.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const frame = await extractFrame(
        options.filePath,
        atMs / 1000,
        640,
        options.signal
      )
      signatures.push(await frameSignature(frame))
      const metadata = await sharp(frame).metadata()
      captured.push({
        atMs,
        buffer: frame,
        width: metadata.width ?? 0,
        height: metadata.height ?? 0
      })
    }
    const diffs: number[] = []
    let flickerCount = 0
    for (let index = 1; index < signatures.length; index += 1) {
      const previous = signatures[index - 1]
      const current = signatures[index]
      if (!previous || !current) continue
      diffs.push(meanAbsoluteDifference(previous.raw, current.raw))
      if (Math.abs(current.brightness - previous.brightness) > 35) {
        flickerCount += 1
      }
    }
    const blackFrameRatio =
      signatures.filter((signature) => signature.brightness < 12).length /
      Math.max(1, signatures.length)
    const frozenFrameRatio =
      diffs.length > 0
        ? diffs.filter((value) => value < 1.2).length / diffs.length
        : 0
    const motionIntensity =
      diffs.length > 0
        ? diffs.reduce((total, value) => total + value, 0) / diffs.length
        : 0
    const cutTimes = await detectSceneCuts(options.filePath, options.signal)
    const shotDurations = shotDurationsFromCuts(cutTimes, probe.durationSeconds)
    const cadence =
      shotDurations.length >= 2 ? cadenceVariation(shotDurations) : null
    const [loudness, silenceSegments] = await Promise.all([
      probe.hasAudio
        ? measureLoudness(options.filePath, options.signal)
        : Promise.resolve(null),
      probe.hasAudio
        ? detectSilenceSegments(options.filePath, options.signal)
        : Promise.resolve([])
    ])
    const silenceRatio =
      silenceSegments.reduce((total, segment) => total + segment.durationMs, 0) /
      Math.max(1, durationMs)
    addContentChecks({
      checks,
      suggestions,
      blackFrameRatio,
      frozenFrameRatio,
      flickerCount,
      motionIntensity,
      cutCount: cutTimes.length,
      cadence,
      loudness,
      silenceRatio
    })
    const selectedFrames = selectFrames(captured, 4)
    const metrics: VideoAuditMetrics = {
      durationMs,
      width: probe.width,
      height: probe.height,
      fps: Math.round(probe.fps * 100) / 100,
      sampledFrames: signatures.length,
      blackFrameRatio: round(blackFrameRatio, 3),
      frozenFrameRatio: round(frozenFrameRatio, 3),
      flickerCount,
      motionIntensity: round(motionIntensity, 1),
      sceneCutCount: cutTimes.length,
      cadenceVariation: cadence === null ? null : round(cadence, 3),
      meanDbfs: loudness?.meanDbfs ?? null,
      maxDbfs: loudness?.maxDbfs ?? null,
      silenceRatio: round(silenceRatio, 3)
    }
    return finalize(checks, metrics, suggestions, selectedFrames)
  }
  const metrics: VideoAuditMetrics = {
    durationMs: Math.round(probe.durationSeconds * 1000),
    width: probe.width,
    height: probe.height,
    fps: Math.round(probe.fps * 100) / 100,
    sampledFrames: 0,
    blackFrameRatio: 0,
    frozenFrameRatio: 0,
    flickerCount: 0,
    motionIntensity: 0,
    sceneCutCount: 0,
    cadenceVariation: null,
    meanDbfs: null,
    maxDbfs: null,
    silenceRatio: 0
  }
  return finalize(checks, metrics, suggestions, [])
}

function addContentChecks(input: {
  checks: VideoAuditCheck[]
  suggestions: string[]
  blackFrameRatio: number
  frozenFrameRatio: number
  flickerCount: number
  motionIntensity: number
  cutCount: number
  cadence: number | null
  loudness: { meanDbfs: number | null; maxDbfs: number | null } | null
  silenceRatio: number
}): void {
  const {
    checks,
    suggestions,
    blackFrameRatio,
    frozenFrameRatio,
    flickerCount,
    motionIntensity,
    cutCount,
    cadence,
    loudness,
    silenceRatio
  } = input
  const blackStatus: AuditStatus =
    blackFrameRatio > 0.2 ? 'fail' : blackFrameRatio > 0.05 ? 'warn' : 'pass'
  pushCheck(
    checks,
    'black-frames',
    '黑帧',
    blackStatus,
    `黑帧比例 ${(blackFrameRatio * 100).toFixed(1)}%`
  )
  if (blackStatus !== 'pass') {
    suggestions.push('黑帧比例偏高：检查转场、片尾或素材是否出现空画面。')
  }
  const frozenStatus: AuditStatus =
    frozenFrameRatio > 0.35
      ? 'fail'
      : frozenFrameRatio > 0.15
        ? 'warn'
        : 'pass'
  pushCheck(
    checks,
    'frozen-frames',
    '冻结画面',
    frozenStatus,
    `相邻采样差异过小的比例 ${(frozenFrameRatio * 100).toFixed(1)}%`
  )
  if (frozenStatus !== 'pass') {
    suggestions.push('冻结画面偏多：补充运动、镜头推进或缩短静止镜头。')
  }
  const flickerStatus: AuditStatus =
    flickerCount >= 8 ? 'fail' : flickerCount >= 3 ? 'warn' : 'pass'
  pushCheck(
    checks,
    'flicker',
    '亮度跳变',
    flickerStatus,
    `${flickerCount} 次明显亮度跳变`
  )
  if (flickerStatus !== 'pass') {
    suggestions.push('亮度跳变偏多：检查曝光、闪白转场或素材拼接。')
  }
  const motionStatus: AuditStatus =
    motionIntensity < 0.8 || motionIntensity > 90 ? 'warn' : 'pass'
  pushCheck(
    checks,
    'motion',
    '运动强度',
    motionStatus,
    `平均帧差 ${motionIntensity.toFixed(1)}`
  )
  if (motionIntensity < 0.8) {
    suggestions.push('画面运动过少：容易像 PPT，建议加入推拉、位移或元素动画。')
  } else if (motionIntensity > 90) {
    suggestions.push('画面运动过强：检查是否抖动、闪烁或切换过快。')
  }
  if (cutCount >= 3 && cadence !== null && cadence < 0.2) {
    pushCheck(
      checks,
      'cadence',
      '镜头节奏',
      'warn',
      `镜头长度变化系数 ${cadence.toFixed(2)}，节奏过于均匀`
    )
    suggestions.push('镜头长度过于均匀：制造长短差，避免机械节拍。')
  } else {
    pushCheck(
      checks,
      'cadence',
      '镜头节奏',
      'pass',
      cutCount === 0
        ? '未检测到切点'
        : `${cutCount} 个切点，变化系数 ${cadence?.toFixed(2) ?? '未知'}`
    )
  }
  if (loudness?.maxDbfs !== null && loudness?.maxDbfs !== undefined) {
    const clippingStatus: AuditStatus =
      loudness.maxDbfs >= 0 ? 'fail' : loudness.maxDbfs > -1 ? 'warn' : 'pass'
    pushCheck(
      checks,
      'audio-clipping',
      '音频削波',
      clippingStatus,
      `峰值 ${loudness.maxDbfs.toFixed(1)} dB`
    )
    if (clippingStatus !== 'pass') {
      suggestions.push('音频峰值接近 0 dB：降低音量或加限幅器。')
    }
  }
  const silenceStatus: AuditStatus =
    silenceRatio > 0.9 ? 'fail' : silenceRatio > 0.6 ? 'warn' : 'pass'
  pushCheck(
    checks,
    'audio-silence',
    '静音比例',
    silenceStatus,
    `静音占 ${(silenceRatio * 100).toFixed(1)}%`
  )
  if (silenceStatus !== 'pass') {
    suggestions.push('静音比例偏高：确认旁白/音乐是否缺失。')
  }
}

function finalize(
  checks: VideoAuditCheck[],
  metrics: VideoAuditMetrics,
  suggestions: string[],
  frames: Array<{
    atMs: number
    buffer: Buffer
    width: number
    height: number
  }>
): VideoAuditResult {
  const failCount = checks.filter((check) => check.status === 'fail').length
  const warnCount = checks.filter((check) => check.status === 'warn').length
  const status: AuditStatus =
    failCount > 0 ? 'fail' : warnCount > 0 ? 'warn' : 'pass'
  return {
    status,
    score: Math.max(0, Math.min(100, 100 - failCount * 25 - warnCount * 8)),
    checks,
    metrics,
    suggestions: [...new Set(suggestions)].slice(0, 12),
    frames
  }
}

function pushCheck(
  checks: VideoAuditCheck[],
  key: string,
  label: string,
  status: AuditStatus,
  message: string
): void {
  checks.push({ key, label, status, message: message.slice(0, 500) })
}

function checkAspectRatio(
  width: number,
  height: number,
  expected: string
): { pass: boolean; message: string } {
  if (width <= 0 || height <= 0) {
    return { pass: false, message: '无法读取有效宽高' }
  }
  const [left, right] = expected.split(':').map(Number)
  if (!left || !right || !Number.isFinite(left) || !Number.isFinite(right)) {
    return { pass: true, message: '画幅未知，已跳过匹配' }
  }
  const expectedRatio = left / right
  const actual = width / height
  const delta = Math.abs(actual - expectedRatio) / expectedRatio
  return {
    pass: delta <= 0.02,
    message: delta <= 0.02 ? `匹配 ${expected}` : `不匹配 ${expected}`
  }
}

function sampleTimes(durationMs: number, count: number): number[] {
  const safeCount = Math.max(2, count)
  return Array.from({ length: safeCount }, (_, index) =>
    Math.max(
      10,
      Math.min(
        Math.max(10, durationMs - 100),
        Math.round((durationMs * index) / Math.max(1, safeCount - 1))
      )
    )
  )
}

function shotDurationsFromCuts(cutTimes: number[], durationSeconds: number): number[] {
  const cuts = cutTimes
    .map((seconds) => seconds * 1000)
    .filter((atMs) => atMs > 120 && atMs < durationSeconds * 1000 - 120)
  const result: number[] = []
  let previous = 0
  for (const atMs of cuts) {
    result.push(atMs - previous)
    previous = atMs
  }
  result.push(durationSeconds * 1000 - previous)
  return result.filter((value) => value > 0)
}

function selectFrames<T>(frames: T[], count: number): T[] {
  if (frames.length <= count) return frames
  const result: T[] = []
  for (let index = 0; index < count; index += 1) {
    const at = Math.round((index * (frames.length - 1)) / Math.max(1, count - 1))
    const frame = frames[at]
    if (frame) result.push(frame)
  }
  return result
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
