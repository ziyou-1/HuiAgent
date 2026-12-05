import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import type { ToolAttachment } from '@shared/contracts'
import sharp from 'sharp'
import type {
  TrendlumeArtifact,
  TrendlumeJob,
  TrendlumeProduct,
  TrendlumeProject,
  TrendlumeReadiness,
  TrendlumeScene,
  TrendlumeTask
} from './trendlume-types'

export interface QualityCheck {
  key: string
  label: string
  status: 'pass' | 'fail'
  message: string
}

export interface VideoProbe {
  durationSeconds: number
  width: number
  height: number
  hasVideo: boolean
  hasAudio: boolean
  videoCodec: string | null
  audioCodec: string | null
  formatName: string | null
  sizeBytes: number
}

export interface TechnicalCheckResult {
  status: 'passed' | 'failed'
  checks: QualityCheck[]
  probe: VideoProbe | null
  attachments: ToolAttachment[]
  frameCount: number
}

export interface AudioLevel {
  meanDbfs: number | null
  maxDbfs: number | null
}

export interface ArtifactCheckOptions {
  filePath: string
  artifact: TrendlumeArtifact
  expectedAspectRatio: string
  signal?: AbortSignal
  probe?: (filePath: string, signal?: AbortSignal) => Promise<VideoProbe>
  extractFrames?: (
    filePath: string,
    durationSeconds: number,
    signal?: AbortSignal
  ) => Promise<ToolAttachment[]>
  measureAudio?: (
    filePath: string,
    signal?: AbortSignal
  ) => Promise<AudioLevel>
}

export async function checkArtifactTechnical(
  options: ArtifactCheckOptions
): Promise<TechnicalCheckResult> {
  const checks: QualityCheck[] = []
  let probe: VideoProbe | null = null
  let attachments: ToolAttachment[] = []
  const info = await stat(options.filePath).catch(() => null)
  addCheck(
    checks,
    'file',
    '成片文件',
    Boolean(info?.isFile() && info.size > 0),
    info?.isFile()
      ? `文件大小 ${formatBytes(info.size)}`
      : '成片文件不存在或不是普通文件'
  )
  if (!info?.isFile() || info.size <= 0) {
    return { status: 'failed', checks, probe, attachments, frameCount: 0 }
  }

  try {
    probe = await (options.probe ?? probeVideo)(options.filePath, options.signal)
  } catch (error) {
    addCheck(
      checks,
      'ffprobe',
      '视频解析',
      false,
      error instanceof Error ? error.message : String(error)
    )
    return { status: 'failed', checks, probe, attachments, frameCount: 0 }
  }

  addCheck(checks, 'video-stream', '视频流', probe.hasVideo, probe.hasVideo ? `编码 ${probe.videoCodec ?? '未知'}` : '没有视频流')
  addCheck(checks, 'audio-stream', '音频流', probe.hasAudio, probe.hasAudio ? `编码 ${probe.audioCodec ?? '未知'}` : '没有音频流')
  if (probe.hasAudio) {
    try {
      const level = await (options.measureAudio ?? measureAudioLevel)(
        options.filePath,
        options.signal
      )
      const maxDbfs = level.maxDbfs
      const audible =
        maxDbfs !== null && Number.isFinite(maxDbfs) && maxDbfs > -45
      addCheck(
        checks,
        'audio-signal',
        '音频响度',
        audible,
        maxDbfs === null
          ? '无法读取成片音量'
          : audible
            ? `峰值 ${maxDbfs.toFixed(1)} dB${
                level.meanDbfs !== null
                  ? `，平均 ${level.meanDbfs.toFixed(1)} dB`
                  : ''
              }`
            : '音轨没有可听见的信号，可能为静音成片'
      )
    } catch (error) {
      addCheck(
        checks,
        'audio-signal',
        '音频响度',
        false,
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  addCheck(
    checks,
    'duration',
    '时长',
    probe.durationSeconds > 0.5,
    probe.durationSeconds > 0.5
      ? `${probe.durationSeconds.toFixed(2)} 秒`
      : '视频时长必须大于 0.5 秒'
  )
  const ratioCheck = checkAspectRatio(
    probe.width,
    probe.height,
    options.expectedAspectRatio
  )
  addCheck(
    checks,
    'aspect-ratio',
    '画幅',
    ratioCheck.pass,
    `${probe.width}×${probe.height}；${ratioCheck.message}`
  )
  addCheck(
    checks,
    'declared-size',
    '产物完整性',
    options.artifact.size_bytes <= 0 ||
      Math.abs(options.artifact.size_bytes - info.size) <=
        Math.max(64 * 1024, options.artifact.size_bytes * 0.02),
    options.artifact.size_bytes <= 0
      ? 'Trendlume 未提供文件大小，已按实际文件检查'
      : `声明 ${formatBytes(options.artifact.size_bytes)}，实际 ${formatBytes(info.size)}`
  )

  if (probe.durationSeconds > 0.5) {
    try {
      attachments = await (options.extractFrames ?? extractVideoFrames)(
        options.filePath,
        probe.durationSeconds,
        options.signal
      )
      addCheck(
        checks,
        'frames',
        '关键帧',
        attachments.length >= 3,
        `已抽取 ${attachments.length} 张关键帧`
      )
    } catch (error) {
      addCheck(
        checks,
        'frames',
        '关键帧',
        false,
        error instanceof Error ? error.message : String(error)
      )
    }
  }

  return {
    status: checks.every((check) => check.status === 'pass')
      ? 'passed'
      : 'failed',
    checks,
    probe,
    attachments,
    frameCount: attachments.length
  }
}

export interface ContentCheckInput {
  project: TrendlumeProject
  task: TrendlumeTask
  readiness: TrendlumeReadiness
  job: TrendlumeJob
  artifact: TrendlumeArtifact
  product: TrendlumeProduct | null
}

export interface ContentCheckResult {
  status: 'passed' | 'failed'
  checks: QualityCheck[]
  mode: string
}

const EXAGGERATED_MARKETING_TERMS = [
  '最好',
  '第一',
  '顶级',
  '国家级',
  '绝对',
  '百分之百',
  '100%',
  '零风险',
  '无副作用',
  '永久有效',
  '保证治愈',
  '立竿见影'
]

export function checkContentCompliance(
  input: ContentCheckInput
): ContentCheckResult {
  const { project, task, readiness, job, artifact, product } = input
  const checks: QualityCheck[] = []
  const scenes = Array.isArray(task.scenes) ? task.scenes : []
  const detailType = textValue(task.detail.type)
  addCheck(
    checks,
    'mode-match',
    '任务类型',
    Boolean(detailType) && detailType === project.mode,
    `项目 ${project.mode}；任务 ${detailType || '未知'}`
  )
  addCheck(
    checks,
    'editorial-approval',
    '内容审批',
    task.editorial_status === 'approved',
    task.editorial_status === 'approved' ? '任务已审批' : '任务仍未审批'
  )
  addCheck(
    checks,
    'job-completed',
    '生产完成',
    job.status === 'completed',
    job.status === 'completed' ? 'WorkflowJob 已完成' : `WorkflowJob 状态为 ${job.status}`
  )
  addCheck(
    checks,
    'final-artifact',
    '最终成片',
    artifact.kind === 'final_video' && artifact.task_id === task.id && artifact.job_id === job.id,
    artifact.kind === 'final_video'
      ? `成片 ${artifact.id}`
      : `产物类型不是 final_video：${artifact.kind}`
  )
  const failedReadiness = readiness.checks.filter(
    (check) => check.status !== 'pass'
  )
  addCheck(
    checks,
    'readiness',
    '生产就绪',
    readiness.ready && failedReadiness.length === 0,
    failedReadiness.length === 0
      ? '所有生产前置检查通过'
      : failedReadiness.map((check) => `${check.label}：${check.message}`).join('；')
  )
  addCheck(
    checks,
    'scenes',
    '分镜完整性',
    scenes.length > 0 && scenes.every((scene) => scene.narration_text.trim()),
    scenes.length === 0
      ? '任务没有分镜'
      : `共 ${scenes.length} 个分镜`
  )

  if (project.mode === 'knowledge') {
    checkKnowledge(checks, task, scenes)
  } else if (project.mode === 'commerce') {
    checkCommerce(checks, task, product, scenes)
  } else if (project.mode === 'drama') {
    checkDrama(checks, task)
  } else {
    addCheck(checks, 'mode-supported', '内容模式', false, `不支持的模式：${project.mode}`)
  }

  return {
    status: checks.every((check) => check.status === 'pass')
      ? 'passed'
      : 'failed',
    checks,
    mode: project.mode
  }
}

function checkKnowledge(
  checks: QualityCheck[],
  task: TrendlumeTask,
  scenes: TrendlumeScene[]
): void {
  const detail = task.detail
  const topic = textValue(detail.topic)
  addCheck(checks, 'knowledge-topic', '知识主题', Boolean(topic), topic || '缺少知识主题')
  const claims = arrayValue(detail.claims)
  const sources = arrayValue(detail.sources)
  addCheck(
    checks,
    'knowledge-sources',
    '事实依据',
    claims.length === 0 || sources.length > 0,
    claims.length === 0
      ? '没有声明外部事实'
      : sources.length > 0
        ? `已提供 ${sources.length} 条来源`
        : `存在 ${claims.length} 条事实声明，但没有来源`
  )
  const claimRefs = new Set(
    scenes.flatMap((scene) => (Array.isArray(scene.claim_refs) ? scene.claim_refs : []))
  )
  const sourcedScenes = scenes.filter(
    (scene) => Array.isArray(scene.source_refs) && scene.source_refs.length > 0
  ).length
  addCheck(
    checks,
    'knowledge-scene-sources',
    '分镜来源',
    claimRefs.size === 0 || sourcedScenes === scenes.length,
    claimRefs.size === 0
      ? '分镜没有绑定事实引用'
      : `${sourcedScenes}/${scenes.length} 个分镜带有来源引用`
  )
}

function checkCommerce(
  checks: QualityCheck[],
  task: TrendlumeTask,
  product: TrendlumeProduct | null,
  scenes: TrendlumeScene[]
): void {
  addCheck(
    checks,
    'commerce-product',
    '主商品',
    Boolean(product?.title.trim()),
    product?.title || '项目没有配置唯一主商品'
  )
  addCheck(
    checks,
    'commerce-assets',
    '商品素材',
    (product?.assets ?? []).some((asset) => Boolean(asset.asset_id)),
    `已绑定 ${(product?.assets ?? []).filter((asset) => Boolean(asset.asset_id)).length} 个真实商品素材`
  )
  const unresolved = product?.truth_sheet.unresolved_fields ?? []
  addCheck(
    checks,
    'commerce-unresolved',
    '待确认事实',
    unresolved.length === 0,
    unresolved.length === 0
      ? '没有待确认字段'
      : `待确认：${unresolved.join('、')}`
  )
  const uncertainClaims = [
    ...(product?.truth_sheet.selling_points ?? []),
    ...(product?.truth_sheet.numerical_claims ?? [])
  ].filter(
    (claim) =>
      textValue(claim.certainty) === 'uncertain' ||
      arrayValue(claim.evidence_refs).length === 0
  )
  addCheck(
    checks,
    'commerce-claims',
    '商品声明',
    uncertainClaims.length === 0,
    uncertainClaims.length === 0
      ? '商品声明均有依据'
      : `${uncertainClaims.length} 条商品声明缺少依据或被标记为不确定`
  )
  const text = [
    task.title,
    task.description,
    product?.title ?? '',
    product?.description ?? '',
    ...scenes.map((scene) => `${scene.narration_text}\n${scene.visual_prompt}`)
  ].join('\n')
  const found = EXAGGERATED_MARKETING_TERMS.filter((term) => text.includes(term))
  addCheck(
    checks,
    'commerce-marketing',
    '营销合规',
    found.length === 0,
    found.length === 0
      ? '未发现待确认的绝对化营销用语'
      : `发现待人工确认的用语：${found.join('、')}`
  )
}

function checkDrama(checks: QualityCheck[], task: TrendlumeTask): void {
  const episode = Number(task.detail.episode_number)
  addCheck(
    checks,
    'drama-episode',
    '剧集编号',
    Number.isInteger(episode) && episode >= 1,
    Number.isInteger(episode) && episode >= 1
      ? `第 ${episode} 集`
      : '剧集编号无效'
  )
  const synopsis = textValue(task.detail.synopsis)
  addCheck(
    checks,
    'drama-synopsis',
    '剧情梗概',
    Boolean(synopsis),
    synopsis || '缺少剧情梗概'
  )
}

function addCheck(
  checks: QualityCheck[],
  key: string,
  label: string,
  pass: boolean,
  message: string
): void {
  checks.push({
    key,
    label,
    status: pass ? 'pass' : 'fail',
    message: message.slice(0, 1_000)
  })
}

function checkAspectRatio(
  width: number,
  height: number,
  expected: string
): { pass: boolean; message: string } {
  if (width <= 0 || height <= 0) {
    return { pass: false, message: '无法读取有效宽高' }
  }
  const expectedRatio = parseAspectRatio(expected)
  const actual = width / height
  if (!expectedRatio) {
    return { pass: true, message: '项目画幅未知，已跳过画幅匹配' }
  }
  const delta = Math.abs(actual - expectedRatio) / expectedRatio
  return {
    pass: delta <= 0.02,
    message: delta <= 0.02
      ? `画幅匹配 ${expected}`
      : `画幅不匹配 ${expected}（实际 ${actual.toFixed(3)}）`
  }
}

function parseAspectRatio(value: string): number | null {
  const [left, right] = value.split(':').map(Number)
  if (!left || !right || !Number.isFinite(left) || !Number.isFinite(right)) {
    return null
  }
  return left / right
}

async function probeVideo(
  filePath: string,
  signal?: AbortSignal
): Promise<VideoProbe> {
  const output = await runBinary(
    process.env.FFPROBE_PATH?.trim() || 'ffprobe',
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
  let parsed: {
    streams?: Array<{
      codec_type?: string
      codec_name?: string
      width?: number
      height?: number
      duration?: string
    }>
    format?: { duration?: string; format_name?: string; size?: string }
  }
  try {
    parsed = JSON.parse(output.toString('utf8')) as typeof parsed
  } catch {
    throw new Error('ffprobe 返回了无法解析的结果')
  }
  const video = parsed.streams?.find((stream) => stream.codec_type === 'video')
  const audio = parsed.streams?.find((stream) => stream.codec_type === 'audio')
  return {
    durationSeconds: Number(parsed.format?.duration ?? video?.duration ?? 0),
    width: Number(video?.width ?? 0),
    height: Number(video?.height ?? 0),
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    formatName: parsed.format?.format_name ?? null,
    sizeBytes: Number(parsed.format?.size ?? 0)
  }
}

async function extractVideoFrames(
  filePath: string,
  durationSeconds: number,
  signal?: AbortSignal
): Promise<ToolAttachment[]> {
  const seconds = [
    Math.max(0.05, durationSeconds * 0.1),
    Math.max(0.05, durationSeconds * 0.5),
    Math.max(0.05, durationSeconds * 0.9)
  ]
  const frames: ToolAttachment[] = []
  for (const at of seconds) {
    const raw = await runBinary(
      process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        at.toFixed(3),
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        'scale=960:-2',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        'pipe:1'
      ],
      { timeoutMs: 60_000, signal, maxBytes: 30 * 1024 * 1024 }
    )
    if (raw.length === 0) throw new Error(`无法在 ${at.toFixed(2)} 秒抽取关键帧`)
    const normalized = await sharp(raw)
      .resize({
        width: 960,
        height: 960,
        fit: 'inside',
        withoutEnlargement: true
      })
      .png()
      .toBuffer({ resolveWithObject: true })
    frames.push({
      type: 'image',
      mimeType: 'image/png',
      data: normalized.data.toString('base64'),
      width: normalized.info.width,
      height: normalized.info.height
    })
  }
  return frames
}

async function measureAudioLevel(
  filePath: string,
  signal?: AbortSignal
): Promise<AudioLevel> {
  const result = await runBinaryResult(
    process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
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
  const output = result.stderr.toString('utf8')
  const mean = output.match(/mean_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB/i)
  const max = output.match(/max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB/i)
  return {
    meanDbfs: parseDbfs(mean?.[1]),
    maxDbfs: parseDbfs(max?.[1])
  }
}

function parseDbfs(value: string | undefined): number | null {
  if (!value) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function runBinary(
  command: string,
  args: string[],
  options: {
    timeoutMs: number
    signal?: AbortSignal
    maxBytes: number
  }
): Promise<Buffer> {
  return runBinaryResult(command, args, options).then(
    (result) => result.stdout
  )
}

function runBinaryResult(
  command: string,
  args: string[],
  options: {
    timeoutMs: number
    signal?: AbortSignal
    maxBytes: number
  }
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
        reject(new Error('媒体检查输出超过大小限制'))
        return
      }
      chunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      errorBytes += chunk.length
      if (errorBytes > options.maxBytes) {
        child.kill()
        reject(new Error('媒体检查输出超过大小限制'))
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
      } else {
        reject(new Error(`${command} 执行失败（退出码 ${code ?? 'unknown'}）`))
      }
    })
  })
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
