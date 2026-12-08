import {
  cadenceVariation,
  detectBlackSegments,
  detectFreezeSegments,
  detectSceneCuts,
  detectSilenceSegments,
  estimateBpm,
  extractFrame,
  frameSignature,
  meanAbsoluteDifference,
  measureLoudness,
  probeVideo
} from './media'
import type { ReferenceAnalysis, ShotCut } from './types'

export interface ReferenceAnalysisOptions {
  filePath: string
  maxSamples?: number
  signal?: AbortSignal
}

export async function analyzeReferenceVideo(
  options: ReferenceAnalysisOptions
): Promise<ReferenceAnalysis> {
  const probe = await probeVideo(options.filePath, options.signal)
  if (!probe.hasVideo || probe.durationSeconds <= 0) {
    throw new Error('参考片没有可分析的视频流')
  }
  const durationMs = Math.round(probe.durationSeconds * 1000)
  const [cutTimes, blackSegments, freezeSegments, silenceSegments] =
    await Promise.all([
      detectSceneCuts(options.filePath, options.signal),
      detectBlackSegments(options.filePath, options.signal),
      detectFreezeSegments(options.filePath, options.signal),
      probe.hasAudio
        ? detectSilenceSegments(options.filePath, options.signal)
        : Promise.resolve([])
    ])
  const cuts = cutTimes
    .map((seconds) => Math.round(seconds * 1000))
    .filter((atMs) => atMs > 120 && atMs < durationMs - 120)
  const shots: ShotCut[] = []
  let fromMs = 0
  for (const atMs of cuts) {
    shots.push({
      atMs,
      fromMs,
      durationMs: Math.max(0, atMs - fromMs)
    })
    fromMs = atMs
  }
  shots.push({
    atMs: durationMs,
    fromMs,
    durationMs: Math.max(0, durationMs - fromMs)
  })
  const durations = shots.map((shot) => shot.durationMs).filter((value) => value > 0)
  const averageShotMs =
    durations.length > 0
      ? durations.reduce((total, value) => total + value, 0) / durations.length
      : durationMs
  const sampleCount = Math.max(8, Math.min(32, options.maxSamples ?? 16))
  const times = sampleTimes(durationMs, sampleCount)
  const signatures: Array<{ brightness: number; raw: Buffer }> = []
  for (const atMs of times) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    const frame = await extractFrame(
      options.filePath,
      atMs / 1000,
      480,
      options.signal
    )
    signatures.push(await frameSignature(frame))
  }
  const diffs: number[] = []
  for (let index = 1; index < signatures.length; index += 1) {
    const previous = signatures[index - 1]
    const current = signatures[index]
    if (!previous || !current) continue
    diffs.push(meanAbsoluteDifference(previous.raw, current.raw))
  }
  const stillnessRatio =
    diffs.length > 0
      ? diffs.filter((value) => value < 1.2).length / diffs.length
      : 0
  const motionIntensity =
    diffs.length > 0
      ? diffs.reduce((total, value) => total + value, 0) / diffs.length
      : 0
  const [loudness, bpm] = await Promise.all([
    probe.hasAudio ? measureLoudness(options.filePath, options.signal) : Promise.resolve(null),
    probe.hasAudio ? estimateBpm(options.filePath, options.signal) : Promise.resolve(null)
  ])
  const silenceRatio =
    silenceSegments.reduce((total, segment) => total + segment.durationMs, 0) /
    Math.max(1, durationMs)
  const cadence = cadenceVariation(durations)
  const recommendations: string[] = []
  if (cuts.length === 0) {
    recommendations.push('没有检测到切点：参考片可能是长镜头或一镜到底。')
  }
  if (averageShotMs < 1200) {
    recommendations.push('平均镜头短于 1.2 秒，节奏偏快，注意给关键信息留阅读时间。')
  } else if (averageShotMs > 6000) {
    recommendations.push('平均镜头长于 6 秒，节奏偏慢，前 3 秒需要更强钩子。')
  }
  if (durations.length >= 3 && cadence < 0.2) {
    recommendations.push('镜头长度过于均匀，建议制造明显长短差，避免机械节拍。')
  }
  if (stillnessRatio < 0.08) {
    recommendations.push('几乎没有静止段，建议在关键信息处停住半拍。')
  }
  if (blackSegments.length > 0) {
    recommendations.push(`检测到 ${blackSegments.length} 段黑场，确认是否有意保留。`)
  }
  if (freezeSegments.length > 0) {
    recommendations.push(`检测到 ${freezeSegments.length} 段冻结画面，检查是否为卡帧。`)
  }
  if (!probe.hasAudio) {
    recommendations.push('参考片没有音轨，无法分析配乐和卡点。')
  }
  if (bpm) {
    recommendations.push(`估计 BPM 约 ${bpm.bpm}，可按 1/2/4 小节安排切点。`)
  }
  const styleBrief = [
    `${probe.width}x${probe.height} @ ${probe.fps.toFixed(2)}fps，${(durationMs / 1000).toFixed(1)} 秒`,
    `${cuts.length} 个切点，平均 ${(averageShotMs / 1000).toFixed(2)} 秒/镜`,
    `静止比例 ${(stillnessRatio * 100).toFixed(0)}%，运动强度 ${motionIntensity.toFixed(1)}`,
    bpm ? `BPM 约 ${bpm.bpm}` : '无可靠 BPM'
  ].join('；')
  return {
    probe: {
      durationMs,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      hasAudio: probe.hasAudio,
      videoCodec: probe.videoCodec,
      audioCodec: probe.audioCodec
    },
    shots,
    cutCount: cuts.length,
    averageShotMs: Math.round(averageShotMs),
    shortestShotMs: durations.length > 0 ? Math.round(Math.min(...durations)) : durationMs,
    longestShotMs: durations.length > 0 ? Math.round(Math.max(...durations)) : durationMs,
    cadenceVariation: Math.round(cadence * 1000) / 1000,
    stillnessRatio: Math.round(stillnessRatio * 1000) / 1000,
    motionIntensity: Math.round(motionIntensity * 10) / 10,
    blackSegments,
    freezeSegments,
    loudness,
    silenceRatio: Math.round(silenceRatio * 1000) / 1000,
    estimatedBpm: bpm?.bpm ?? null,
    beatConfidence: bpm?.confidence ?? null,
    styleBrief,
    recommendations
  }
}

function sampleTimes(durationMs: number, count: number): number[] {
  if (durationMs <= 0) return [0]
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
