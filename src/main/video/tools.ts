import { randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type {
  CutOutputProfileSettings,
  VideoArtifactView,
  VideoJobStatus,
  VideoJobView
} from '@shared/contracts'
import { normalizeCutOutputProfile } from '@shared/contracts'
import type { AttachmentService } from '../attachments/attachment-service'
import type { HuiDatabase } from '../db/database'
import type { ToolExecutionResult, ToolSpec } from '../tools/types'
import type { CutClient } from './cut-client'
import type { CutJob, CutPlan } from './cut-types'
import type { VideoServiceManager } from './video-service-manager'
import { auditVideoFile, compactVideoAudit } from '../video-studio/quality'

export interface VideoToolContext {
  db: HuiDatabase
  attachments: AttachmentService
  manager: VideoServiceManager
  client: CutClient
  workspacePath: string | null
  sessionId: string
  previewDir: string
  outputProfileDefaults?: CutOutputProfileSettings | null
}

function ancestorSessionIds(db: HuiDatabase, sessionId: string): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  let current = db.getSession(sessionId)
  while (current && !seen.has(current.id) && result.length < 8) {
    seen.add(current.id)
    result.push(current.id)
    current = current.parentSessionId
      ? db.getSession(current.parentSessionId)
      : null
  }
  return result
}

function inputRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function requiredString(input: Record<string, unknown>, key: string): string {
  const value = input[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少 ${key}`)
  return value.trim()
}

function optionalString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function optionalNumber(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key]
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error(`${key} 必须是数字`)
  return parsed
}

function recordValue(
  input: Record<string, unknown>,
  key: string
): Record<string, unknown> | undefined {
  const value = input[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${key} 必须是对象`)
  return value as Record<string, unknown>
}

function mergedOutputProfile(
  input: Record<string, unknown>,
  defaults?: CutOutputProfileSettings | null
): Record<string, unknown> {
  const explicit = recordValue(input, 'outputProfile') ?? {}
  return defaults
    ? { ...normalizeCutOutputProfile(defaults), ...explicit }
    : explicit
}

async function safeWorkspacePath(root: string, requested: string): Promise<string> {
  const base = resolve(root)
  const target = resolve(base, requested)
  const rel = relative(base, target)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`只能导入当前工作区内的素材：${requested}`)
  }
  const [realBase, realTarget] = await Promise.all([realpath(base), realpath(target)])
  const realRelative = relative(realBase, realTarget)
  if (realRelative.startsWith('..') || isAbsolute(realRelative)) {
    throw new Error(`只能导入当前工作区内的素材：${requested}`)
  }
  return realTarget
}

function normalizeStatus(value: unknown): VideoJobStatus {
  const statuses: VideoJobStatus[] = [
    'PENDING',
    'QUEUED',
    'RUNNING',
    'RETRYING',
    'SUCCEEDED',
    'FAILED',
    'CANCELED',
    'TIMEOUT',
    'UNKNOWN'
  ]
  return statuses.includes(value as VideoJobStatus) ? (value as VideoJobStatus) : 'UNKNOWN'
}

function artifactsOf(job: CutJob): VideoArtifactView[] {
  return (job.artifacts ?? []).map((artifact) => ({
    id: String(artifact.id ?? ''),
    variant: String(artifact.variant ?? ''),
    storageKey: String(artifact.storageKey ?? ''),
    url: String(artifact.url ?? ''),
    localPath: String(artifact.localPath ?? ''),
    durationMs: artifact.durationMs ?? null,
    bytes: Number(artifact.bytes ?? 0),
    width: artifact.width ?? null,
    height: artifact.height ?? null
  }))
}

function saveJobView(args: {
  db: HuiDatabase
  sessionId: string
  toolCallId?: string
  job: CutJob
  title?: string
}): VideoJobView {
  const saved = args.db.saveVideoJob({
    autovideoJobId: args.job.id,
    sessionId: args.sessionId,
    toolCallId: args.toolCallId ?? null,
    title: args.title ?? args.job.title ?? `视频任务 ${args.job.id.slice(-8)}`,
    status: normalizeStatus(args.job.status),
    progress: Math.max(0, Math.min(100, Number(args.job.progress ?? 0))),
    error: args.job.errorMessage ?? null,
    artifacts: artifactsOf(args.job),
    finishedAt: args.job.finishedAt ?? null
  })
  return toVideoJobView(saved)
}

function toVideoJobView(record: {
  id: string
  autovideoJobId: string
  sessionId: string
  toolCallId: string | null
  title: string
  status: VideoJobStatus
  progress: number
  error: string | null
  artifacts: VideoArtifactView[]
  localOutputPath: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}): VideoJobView {
  return {
    id: record.id,
    autovideoJobId: record.autovideoJobId,
    sessionId: record.sessionId,
    toolCallId: record.toolCallId,
    title: record.title,
    status: record.status,
    progress: record.progress,
    error: record.error,
    artifacts: record.artifacts,
    localOutputPath: record.localOutputPath,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    finishedAt: record.finishedAt
  }
}

function planSummary(plan: {
  id: string
  estimate: { total: number }
  preview: { durationMs: number } | null
}): string {
  const cost = `费用 ¥${plan.estimate.total}（仅供参考，不拦截执行）`
  return `已生成计划 ${plan.id}：${cost}，可自动执行${
    plan.preview ? `；预览 ${Math.round(plan.preview.durationMs / 1000)} 秒` : ''
  }`
}

interface VisualUse {
  scene: number
  visual: string
  startMs: number
  endMs: number | null
}

function numericValue(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function collectVisualUses(scenes: unknown[]): VisualUse[] {
  const uses: VisualUse[] = []
  scenes.forEach((scene, index) => {
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return
    const record = scene as Record<string, unknown>
    const sceneNo = numericValue(record.no)
    const number =
      sceneNo !== null && Number.isInteger(sceneNo) && sceneNo > 0
        ? sceneNo
        : index + 1
    const sceneDuration = numericValue(record.durationMs)
    const push = (
      visual: unknown,
      startMs: number | null,
      durationMs: number | null
    ): void => {
      if (typeof visual !== 'string' || !visual.trim()) return
      const start = Math.max(0, startMs ?? 0)
      const duration =
        durationMs !== null && durationMs > 0 ? durationMs : sceneDuration
      uses.push({
        scene: number,
        visual: visual.trim(),
        startMs: start,
        endMs: duration !== null && duration > 0 ? start + duration : null
      })
    }
    push(record.visual, 0, sceneDuration)
    if (Array.isArray(record.visuals)) {
      for (const item of record.visuals) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const visual = item as Record<string, unknown>
        push(
          visual.visual,
          numericValue(visual.startMs),
          numericValue(visual.durationMs)
        )
      }
    }
  })
  return uses
}

function duplicateVisualWarnings(scenes: unknown[]): string[] {
  const groups = new Map<string, VisualUse[]>()
  for (const use of collectVisualUses(scenes)) {
    const group = groups.get(use.visual)
    if (group) group.push(use)
    else groups.set(use.visual, [use])
  }
  const warnings: string[] = []
  for (const [visual, uses] of groups) {
    if (uses.length < 2) continue
    for (let left = 0; left < uses.length; left += 1) {
      for (let right = left + 1; right < uses.length; right += 1) {
        const a = uses[left]!
        const b = uses[right]!
        const overlaps =
          a.startMs === b.startMs ||
          (a.endMs !== null &&
            b.endMs !== null &&
            a.startMs < b.endMs &&
            b.startMs < a.endMs)
        if (!overlaps) continue
        warnings.push(
          `镜 ${a.scene} 与镜 ${b.scene} 使用同一素材 ${basename(visual)} 的重叠时间段（${a.startMs}ms / ${b.startMs}ms 起），请改用不同起点`
        )
        if (warnings.length >= 5) return warnings
      }
    }
  }
  return warnings
}

const SCENE_VISUAL_SCHEMA = {
  type: 'object',
  properties: {
    visual: {
      type: 'string',
      description: 'Autovideo 素材库 storageKey，例如 library/media_xxx.mp4'
    },
    startMs: {
      type: 'integer',
      minimum: 0,
      maximum: 600000,
      description:
        '视频素材内的取用起点，毫秒。同一素材用于多个分镜时指定不同起点，避免重复画面'
    },
    durationMs: {
      type: 'integer',
      minimum: 500,
      maximum: 600000,
      description: '该片段时长，毫秒'
    },
    motion: {
      type: 'string',
      enum: ['none', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right'],
      description: '静态图片的运动方式'
    }
  },
  required: ['visual'],
  additionalProperties: false
} as const

const SCENE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    no: {
      type: 'integer',
      minimum: 1,
      maximum: 200,
      description: '镜号，从 1 开始；省略时按数组顺序编号'
    },
    text: {
      type: 'string',
      description: '该分镜的旁白/台词，也是默认字幕文本'
    },
    visual: {
      type: 'string',
      description: '单画面素材 storageKey，例如 library/media_xxx.mp4'
    },
    visuals: {
      type: 'array',
      maxItems: 20,
      description: '多画面片段，优先于 visual；每项使用真实 storageKey',
      items: SCENE_VISUAL_SCHEMA
    },
    audio: {
      type: 'string',
      description: '可选配音素材 storageKey'
    },
    subtitleText: {
      type: 'string',
      description:
        '字幕显示文本，可不同于 text。需要让配音按字母/特殊读法朗读、但字幕保持原词时使用，例如 text 写“诶 艾”、subtitleText 写“AI”'
    },
    subtitle: {
      type: 'string',
      description: '可选 SRT 字幕文件 storageKey；一般不需要填写，普通字幕请用 subtitleText'
    },
    durationMs: {
      type: 'integer',
      minimum: 500,
      maximum: 600000,
      description: '分镜时长，毫秒'
    },
    translation: { type: 'string', description: '可选译文' },
    prompt: { type: 'string', description: '可选生图/生视频提示词' },
    promptTranslation: {
      type: 'string',
      description: '可选英文生图提示词'
    },
    animateVisual: {
      type: 'boolean',
      description: '是否把静态图片动画化'
    },
    forceRegenerate: {
      type: 'boolean',
      description: '是否强制重新生成画面'
    }
  },
  required: ['text'],
  additionalProperties: false
} as const

const OUTPUT_PROFILE_INPUT_SCHEMA = {
  type: 'object',
  description:
    '输出档位。画幅必须写在 ratio，不要使用 aspectRatio。竖屏短视频用 9:16。',
  properties: {
    mode: {
      type: 'string',
      enum: ['generate', 'translate'],
      description: '默认 generate'
    },
    ratio: {
      type: 'string',
      enum: ['16:9', '9:16', '1:1', '4:3', '3:4'],
      description: '主画幅，默认 16:9；竖屏短视频用 9:16'
    },
    variants: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'string',
        enum: ['horizontal', 'vertical', 'square']
      },
      description: '额外输出画幅'
    },
    aspectFit: {
      type: 'string',
      enum: ['auto', 'crop', 'blur'],
      description: '素材比例与画幅不一致时的处理'
    },
    subtitles: { type: 'boolean', description: '是否烧录字幕，默认 true' },
    subtitleLanguage: {
      type: 'string',
      enum: ['source', 'target', 'bilingual'],
      description: '字幕语言，默认 source'
    },
    subtitlePosition: {
      type: 'string',
      enum: ['top', 'bottom'],
      description: '字幕位置'
    },
    subtitleFontScale: {
      type: 'number',
      minimum: 0.6,
      maximum: 1.8
    },
    subtitleOutline: { type: 'number', minimum: 0, maximum: 8 },
    subtitlePrimaryColor: { type: 'string' },
    subtitleOutlineColor: { type: 'string' },
    subtitleHighlightColor: {
      type: 'string',
      pattern: '^#[0-9a-fA-F]{6}$',
      description:
        '关键词高亮颜色，#RRGGBB。默认 #FFD84D 金黄色；只有 subtitleHighlightKeywords 非空时生效。'
    },
    subtitleHighlightKeywords: {
      type: 'array',
      maxItems: 20,
      items: { type: 'string', minLength: 1, maxLength: 40 },
      description:
        '需要以高亮颜色强调的字幕关键词。用户要求关键词高亮时，从台词中选 3-6 个真正有信息量的词（品牌、产品、数字、结论词），不要选“的、是、我们”等泛词；用户未要求时留空。'
    },
    dubbingLanguage: {
      type: 'string',
      enum: ['source', 'target']
    },
    targetLanguage: { type: 'string' },
    sourceLanguage: { type: 'string' },
    dubbingFit: {
      type: 'string',
      enum: ['audio', 'video']
    },
    generateVoice: {
      type: 'boolean',
      description: '没有上传配音时是否生成 TTS，默认 true'
    },
    generateVideo: {
      type: 'boolean',
      description: '是否用 AI 生成视频；已有实拍素材时通常为 false'
    },
    sourceVideo: {
      type: 'string',
      description: 'translate 模式的源视频 storageKey'
    },
    translateEmbed: {
      type: 'string',
      enum: ['none', 'horizontal', 'vertical', 'all']
    },
    translateSubtitlePosition: {
      type: 'string',
      enum: ['top', 'bottom']
    },
    translateTts: { type: 'boolean' },
    backgroundMusic: {
      type: 'string',
      description: '背景音乐 storageKey'
    },
    backgroundMusicVolume: {
      type: 'number',
      minimum: 0,
      maximum: 1
    },
    sceneLeadInMs: { type: 'number', minimum: 0, maximum: 60000 },
    sceneTailMs: { type: 'number', minimum: 0, maximum: 60000 },
    maxClipMs: { type: 'number', minimum: 500, maximum: 60000 },
    clipTransition: {
      type: 'string',
      enum: ['cut', 'crossfade']
    },
    clipTransitionMs: {
      type: 'number',
      minimum: 100,
      maximum: 5000
    },
    clipFillMode: {
      type: 'string',
      enum: ['loop', 'hold_last']
    },
    imageProvider: {
      type: 'string',
      enum: ['auto', 'comfyui', 'local-sd']
    },
    imageSteps: { type: 'number', minimum: 1, maximum: 150 },
    imageCfgScale: { type: 'number', minimum: 0, maximum: 30 },
    imageSampler: { type: 'string' },
    voice: {
      type: 'string',
      description:
        '配音音色 ID。必须使用 cut_list_voices 返回的精确 id；不要猜测或填写其他音色名称。'
    },
    voiceSpeed: { type: 'number', minimum: 0.5, maximum: 2 },
    videoSpeed: {
      type: 'number',
      minimum: 0.5,
      maximum: 2,
      description: '画面播放倍速，默认 1；与 voiceSpeed 独立'
    },
    negativePrompt: { type: 'string' },
    frames: { type: 'number', minimum: 1, maximum: 10000 },
    fps: { type: 'number', minimum: 1, maximum: 120 },
    generationWidth: {
      type: 'integer',
      minimum: 64,
      maximum: 4096
    },
    generationHeight: {
      type: 'integer',
      minimum: 64,
      maximum: 4096
    },
    videoDurationMode: {
      type: 'string',
      enum: ['fixed', 'narration']
    },
    frameStep: { type: 'integer', minimum: 1, maximum: 64 },
    maxFrames: { type: 'integer', minimum: 1, maximum: 10000 },
    imageWorkflowId: { type: 'string' },
    videoWorkflowId: {
      type: 'string',
      description:
        '视频工作流名称或 id。只能使用「当前对话剪辑配置」里已选的值或 cut_list_workflows 返回的名称；用户没点名具体视频模型时省略该字段，沿用配置默认。模型名不等于工作流名，禁止自己编造（例如 qwen5b、Wan2.2）。'
    }
  },
  additionalProperties: false
} as const

function compactJob(job: CutJob): Record<string, unknown> {
  return {
    id: job.id,
    title: job.title,
    status: job.status,
    progress: job.progress,
    totalScenes: job.totalScenes ?? null,
    completedScenes: job.completedScenes ?? null,
    costTotal: job.costTotal ?? null,
    errorCode: job.errorCode ?? null,
    errorMessage: job.errorMessage ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt ?? null,
    artifacts: job.artifacts ?? []
  }
}

function compactPlan(plan: CutPlan): Record<string, unknown> {
  return {
    id: plan.id,
    action: plan.action,
    title: plan.title,
    status: plan.status,
    jobId: plan.jobId,
    paramsHash: plan.paramsHash,
    requiresConfirmation: plan.requiresConfirmation,
    estimate: {
      currency: plan.estimate.currency,
      total: plan.estimate.total,
      confidence: plan.estimate.confidence,
      requiresConfirmation: plan.estimate.requiresConfirmation,
      note: plan.estimate.note
    },
    preview: plan.preview
      ? {
          previewId: plan.preview.previewId,
          durationMs: plan.preview.durationMs,
          width: plan.preview.width,
          height: plan.preview.height,
          warnings: plan.preview.warnings
        }
      : null,
    expiresAt: plan.expiresAt,
    createdAt: plan.createdAt
  }
}

function jobNotice(status: string): string | undefined {
  if (status === 'SUCCEEDED') {
    return '任务已成功。成片路径以 localOutputPath/artifacts 为准；完成必要评估后直接向用户汇报并结束，不要用终端、磁盘搜索或 ffprobe 二次验证。'
  }
  if (['FAILED', 'CANCELED', 'TIMEOUT'].includes(status)) {
    return '任务已结束且未成功。请根据 errorMessage 向用户说明，不要声称完成了成片。'
  }
  return undefined
}

export function getVideoTools(context: VideoToolContext): ToolSpec[] {
  const {
    db,
    attachments,
    manager,
    client,
    workspacePath,
    sessionId,
    previewDir,
    outputProfileDefaults
  } = context

  return [
    {
      name: 'cut_service_status',
      displayName: '视频服务状态',
      description:
        '查看 HuiAgent 托管的 Autovideo 视频服务状态、日志位置和当前运行中的视频任务数量。不启动服务。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async execute(): Promise<ToolExecutionResult> {
        const status = await manager.refreshStatus()
        return {
          output: JSON.stringify(
            {
              status,
              settings: manager.getSettings()
            },
            null,
            2
          ),
          summary: status.running
            ? status.ready
              ? '视频服务运行中，依赖已就绪'
              : '视频服务进程运行中，依赖尚未就绪'
            : '视频服务未运行'
        }
      }
    },
    {
      name: 'cut_import_assets',
      displayName: '导入视频素材',
      description:
        '把当前会话附件或 CutAgent 工作区内的图片、视频、音频或 SRT 上传到 Autovideo 素材库，返回可用于分镜的真实 storageKey。用户消息里带 attachmentId 的附件优先用 attachmentIds 导入；paths 仅接受当前工作区内的相对路径。单文件最大 1GB，一次最多 20 个文件。',
      source: 'video',
      risk: 'network',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          paths: {
            type: 'array',
            items: { type: 'string' },
            maxItems: 20,
            description: '相对 CutAgent 工作区的素材路径'
          },
          attachmentIds: {
            type: 'array',
            items: { type: 'string' },
            maxItems: 20,
            description: '当前会话或父会话用户消息中的附件 ID'
          }
        },
        anyOf: [{ required: ['paths'] }, { required: ['attachmentIds'] }],
        additionalProperties: false
      },
      describeInput(input) {
        const args = input as {
          paths?: unknown
          attachmentIds?: unknown
        }
        const count =
          (Array.isArray(args.paths) ? args.paths.length : 0) +
          (Array.isArray(args.attachmentIds) ? args.attachmentIds.length : 0)
        return `上传 ${count} 个素材到 Autovideo`
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const paths = Array.isArray(args.paths)
          ? args.paths.filter((path): path is string => typeof path === 'string')
          : []
        const attachmentIds = Array.isArray(args.attachmentIds)
          ? args.attachmentIds.filter(
              (id): id is string => typeof id === 'string' && Boolean(id.trim())
            )
          : []
        if (paths.length === 0 && attachmentIds.length === 0) {
          throw new Error('请提供素材路径或当前会话附件 ID')
        }
        if (paths.length + attachmentIds.length > 20) {
          throw new Error('一次最多导入 20 个素材')
        }
        if (paths.length > 0 && !workspacePath) {
          throw new Error('CutAgent 没有工作区，无法导入工作区素材')
        }
        const assets: Array<Record<string, unknown>> = []
        const errors: Array<{ source: string; error: string }> = []
        const upload = async (
          filePath: string,
          name: string,
          source: string
        ): Promise<void> => {
          const info = await stat(filePath)
          if (!info.isFile()) throw new Error('不是文件')
          if (info.size > 1024 * 1024 * 1024) throw new Error('文件超过 1GB')
          const asset = await client.uploadAsset(filePath, name)
          assets.push({
            id: asset.id,
            name: asset.name,
            kind: asset.kind,
            storageKey: asset.storageKey ?? asset.storage_key,
            bytes: asset.bytes,
            durationMs: asset.duration_ms ?? null,
            width: asset.width ?? null,
            height: asset.height ?? null,
            localPath: filePath,
            source
          })
        }
        const sessionIds = ancestorSessionIds(db, sessionId)
        for (const attachmentId of attachmentIds) {
          try {
            if (execution?.signal?.aborted) throw new Error('已取消')
            let resolved:
              | Awaited<ReturnType<AttachmentService['resolveStored']>>
              | null = null
            let resolveError: unknown = null
            for (const candidateSessionId of sessionIds) {
              try {
                resolved = await attachments.resolveStored(
                  candidateSessionId,
                  attachmentId.trim()
                )
                break
              } catch (error) {
                resolveError = error
              }
            }
            if (!resolved) {
              throw resolveError instanceof Error
                ? resolveError
                : new Error('附件不存在或不属于当前会话')
            }
            if (
              resolved.attachment.kind !== 'image' &&
              resolved.attachment.kind !== 'video'
            ) {
              throw new Error('Autovideo 只接受图片或视频附件')
            }
            await upload(
              resolved.path,
              resolved.attachment.name,
              `attachment:${attachmentId}`
            )
          } catch (error) {
            errors.push({
              source: `attachment:${attachmentId}`,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        for (const raw of paths) {
          if (typeof raw !== 'string' || !raw.trim()) {
            errors.push({ source: String(raw), error: '路径为空' })
            continue
          }
          try {
            if (execution?.signal?.aborted) throw new Error('已取消')
            if (!workspacePath) throw new Error('CutAgent 没有工作区')
            const filePath = await safeWorkspacePath(workspacePath, raw.trim())
            await upload(filePath, basename(filePath), raw)
          } catch (error) {
            errors.push({
              source: raw,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        if (assets.length === 0) {
          throw new Error(
            `没有素材导入成功：${errors.map((item) => `${item.source}: ${item.error}`).join('；')}`
          )
        }
        return {
          output: JSON.stringify({ assets, errors }, null, 2),
          summary: `已导入 ${assets.length} 个素材${errors.length > 0 ? `，${errors.length} 个失败` : ''}`
        }
      }
    },
    {
      name: 'cut_list_assets',
      displayName: '查询 Autovideo 素材库',
      description:
        '查询 Autovideo 素材库中的图片、视频、音频与字幕。分镜里的 visual/visuals/audio 必须使用这里或 cut_import_assets 返回的 storageKey。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '文件名关键词，默认空' },
          kind: {
            type: 'string',
            enum: ['image', 'video', 'audio', 'subtitle'],
            description: '可选素材类型'
          },
          page: { type: 'integer', minimum: 1, default: 1 },
          pageSize: { type: 'integer', minimum: 1, maximum: 50, default: 20 }
        },
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const kind = optionalString(args, 'kind') as
          | 'image'
          | 'video'
          | 'audio'
          | 'subtitle'
          | undefined
        const result = await client.listAssets({
          q: optionalString(args, 'q') ?? '',
          kind,
          page: optionalNumber(args, 'page') ?? 1,
          pageSize: optionalNumber(args, 'pageSize') ?? 20
        })
        return {
          output: JSON.stringify(result, null, 2),
          summary: `素材库共 ${result.total} 个匹配项，本页 ${result.items.length} 个`
        }
      }
    },
    {
      name: 'cut_inspect_assets',
      displayName: '查看素材画面',
      description:
        '为素材库中的图片或视频生成联系表（多帧缩略图），让 CutAgent 在排分镜前先确认素材内容。'
        + '一次最多检查 8 个素材；返回的图片会直接进入上下文。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          assets: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            description:
              '要检查的素材 storageKey，来自 cut_list_assets 或 cut_import_assets',
            items: { type: 'string' }
          },
          frames: {
            type: 'integer',
            minimum: 1,
            maximum: 9,
            default: 6,
            description: '每个视频抽取的帧数，自动收敛为 1/2/4/6/9 宫格'
          }
        },
        required: ['assets'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const rawAssets = Array.isArray(args.assets)
          ? args.assets
          : Array.isArray(args.storageKeys)
            ? args.storageKeys
            : []
        const assets = [
          ...new Set(
            rawAssets
              .filter((item): item is string => typeof item === 'string')
              .map((item) => item.trim())
              .filter(Boolean)
          )
        ].slice(0, 8)
        if (assets.length === 0) {
          throw new Error('assets 至少需要一个素材 storageKey')
        }
        const frames = Math.max(
          1,
          Math.min(9, Math.round(optionalNumber(args, 'frames') ?? 6))
        )
        const directory = join(previewDir, 'asset-sheets', randomUUID())
        const items: Array<Record<string, unknown>> = []
        const attachments: NonNullable<ToolExecutionResult['attachments']> = []
        const errors: Array<{ storageKey: string; error: string }> = []
        for (const [index, storageKey] of assets.entries()) {
          try {
            const sheet = await client.downloadAssetSheet(
              storageKey,
              frames,
              join(directory, `sheet-${String(index + 1).padStart(2, '0')}.jpg`)
            )
            const bytes = await readFile(sheet.path)
            attachments.push({
              type: 'image',
              mimeType: 'image/jpeg',
              data: bytes.toString('base64'),
              width: sheet.width ?? 960,
              height: sheet.height ?? 640
            })
            items.push({
              storageKey,
              name: sheet.name,
              durationMs: sheet.durationMs,
              width: sheet.width,
              height: sheet.height,
              contactSheetPath: sheet.path
            })
          } catch (error) {
            errors.push({
              storageKey,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        if (items.length === 0) {
          throw new Error(
            `素材联系表生成失败：${errors.map((item) => `${item.storageKey}: ${item.error}`).join('；')}`
          )
        }
        return {
          output: JSON.stringify({ items, errors }, null, 2),
          attachments,
          summary: `查看了 ${items.length} 个素材画面${
            errors.length > 0 ? `，${errors.length} 个失败` : ''
          }`
        }
      }
    },
    {
      name: 'cut_list_workflows',
      displayName: '查询视频工作流',
      description:
        '读取 Autovideo 已导入的 ComfyUI 工作流（id、名称、主模型文件）和 Mac 设置里的默认生视频工作流。用户点名想用某个视频模型/工作流出片时先调用本工具拿到准确名称或 id，再写进 outputProfile.videoWorkflowId；绝对不能把模型名（例如 qwen5b、Wan2.2）当成工作流名。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      async execute(): Promise<ToolExecutionResult> {
        const catalog = await client.listWorkflows()
        const videos = catalog.workflows.filter((item) => item.capability === 'video')
        return {
          output: JSON.stringify(
            {
              ...catalog,
              workflows: catalog.workflows,
              usage:
                'cut_plan_production/cut_plan_rework 的 outputProfile.videoWorkflowId 只能填写 workflows[].id 或 workflows[].name；用户没点名时省略，沿用剪辑配置默认'
            },
            null,
            2
          ),
          summary: videos.length
            ? `${catalog.label}：${videos.length} 个视频工作流`
            : `${catalog.label}：没有可用的视频工作流`
        }
      }
    },
    {
      name: 'cut_list_voices',
      displayName: '查询配音音色',
      description:
        '读取 Autovideo 当前 TTS 音色目录。ComfyUI 模式下选项直接来自 DLFCosyVoiceTTS 节点，CutAgent 必须把返回的 id 原样写入 outputProfile.voice。用户询问有哪些音色、要求更换音色或需要确认默认音色时先调用此工具，不要猜测音色 ID。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      async execute(): Promise<ToolExecutionResult> {
        const catalog = await client.listVoices()
        return {
          output: JSON.stringify(
            {
              ...catalog,
              usage:
                '在 cut_plan_production/cut_plan_rework 的 outputProfile.voice 中原样填写 voices[].id'
            },
            null,
            2
          ),
          summary: catalog.voices.length
            ? `${catalog.label}：${catalog.voices.length} 个音色`
            : `${catalog.label}：使用服务默认音色`
        }
      }
    },
    {
      name: 'cut_plan_production',
      displayName: '生成视频剪辑计划',
      description:
        '用分镜和输出档位生成 Autovideo 生产计划，同时返回低码率预览、费用明细与 requiresConfirmation。费用仅作为信息展示，不构成执行条件；计划生成后可直接执行。本工具不产生生产费用。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '任务标题' },
          scenes: {
            type: 'array',
            minItems: 1,
            maxItems: 200,
            description:
              '分镜数组。每项至少含 text；visual/visuals/audio 必须使用 cut_import_assets 或 cut_list_assets 返回的真实 storageKey。复用同一视频的不同片段时，在 visuals[].startMs 指定素材内起点。',
            items: SCENE_INPUT_SCHEMA
          },
          outputProfile: OUTPUT_PROFILE_INPUT_SCHEMA,
          preview: { type: 'boolean', description: '是否生成预览，默认 true' }
        },
        required: ['scenes'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        if (!Array.isArray(args.scenes) || args.scenes.length === 0) {
          throw new Error('scenes 至少需要一个分镜')
        }
        const warnings = duplicateVisualWarnings(args.scenes)
        const scenes = args.scenes.map((scene, index) =>
          scene && typeof scene === 'object' && !Array.isArray(scene)
            ? { ...scene, no: index + 1 }
            : scene
        )
        const outputProfile = mergedOutputProfile(args, outputProfileDefaults)
        if (
          outputProfile.generateVideo === true &&
          scenes.every((scene) => {
            if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return false
            const visual = scene as Record<string, unknown>
            return Boolean(visual.visual || (Array.isArray(visual.visuals) && visual.visuals.length)) &&
              visual.animateVisual !== true
          })
        ) {
          throw new Error(
            '已启用 generateVideo，但所有分镜都使用现有画面且未设置 animateVisual: true，视频模型不会运行。要让上传图片中的人物动起来，请在对应分镜设置 animateVisual: true。'
          )
        }
        const plan = await client.createPlan({
          action: 'submit',
          externalSessionId: sessionId,
          ...(optionalString(args, 'title') ? { title: optionalString(args, 'title') } : {}),
          inputSnapshot: { scenes },
          outputProfile,
          preview: args.preview !== false
        })
        let previewLocalPath: string | undefined
        if (plan.preview) {
          const destination = join(previewDir, plan.id, 'preview.mp4')
          await mkdir(join(previewDir, plan.id), { recursive: true })
          previewLocalPath = await client
            .downloadPreview(plan.preview.previewId, destination)
            .catch(() => undefined)
        }
        return {
          output: JSON.stringify(
            { plan, previewLocalPath, warnings },
            null,
            2
          ),
          summary:
            planSummary(plan) +
            (warnings.length > 0
              ? `；检测到 ${warnings.length} 处素材时间段重叠`
              : '')
        }
      }
    },
    {
      name: 'cut_plan_rework',
      displayName: '生成视频返工计划',
      description:
        '针对已有任务的指定分镜/步骤生成返工计划并报价。费用仅作为信息展示，不构成执行条件；返工计划生成后可直接执行。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          jobId: { type: 'string', description: 'Autovideo 任务 ID' },
          regenerate: {
            type: 'array',
            maxItems: 200,
            items: {
              type: 'object',
              properties: {
                sceneNo: { type: 'integer', minimum: 1, maximum: 200 },
                step: {
                  type: 'string',
                  enum: ['IMAGE', 'VIDEO', 'VOICE', 'TRANSLATE']
                }
              },
              required: ['sceneNo', 'step']
            }
          },
          outputProfile: OUTPUT_PROFILE_INPUT_SCHEMA
        },
        required: ['jobId'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const plan = await client.createPlan({
          action: 'rework',
          externalSessionId: sessionId,
          ...(optionalString(args, 'title') ? { title: optionalString(args, 'title') } : {}),
          jobId: requiredString(args, 'jobId'),
          regenerate: Array.isArray(args.regenerate) ? args.regenerate : [],
          ...(recordValue(args, 'outputProfile') || outputProfileDefaults
            ? { outputProfile: mergedOutputProfile(args, outputProfileDefaults) }
            : {})
        })
        return {
          output: JSON.stringify({ plan }, null, 2),
          summary: planSummary(plan)
        }
      }
    },
    {
      name: 'cut_execute_plan',
      displayName: '执行视频计划',
      description:
        '执行一个已生成的 Autovideo 计划并创建生产/返工任务。费用金额和报价置信度不会触发审批；计划生成后可直接执行。计划只能执行一次。',
      source: 'video',
      risk: 'execute',
      approval: 'dynamic',
      requiresApproval: async (input) => {
        try {
          const args = inputRecord(input)
          await client.getPlan(requiredString(args, 'planId'))
          return false
        } catch {
          return true
        }
      },
      inputSchema: {
        type: 'object',
        properties: {
          planId: { type: 'string', description: 'cut_plan_production 或 cut_plan_rework 返回的 plan.id' }
        },
        required: ['planId'],
        additionalProperties: false
      },
      describeInput(input) {
        const args = input as { planId?: unknown }
        return `执行视频计划 ${String(args.planId ?? '')}`
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const planId = requiredString(args, 'planId')
        const result = await client.executePlan(
          planId,
          execution?.approved ? 'cutagent:user-approved' : undefined
        )
        const view = saveJobView({
          db,
          sessionId,
          toolCallId: execution?.toolCallId,
          job: result.job,
          title: result.plan.title ?? undefined
        })
        return {
          output: JSON.stringify(
            {
              plan: compactPlan(result.plan),
              job: compactJob(result.job),
              videoJob: view,
              notice:
                '任务已提交。HuiAgent 会在后台跟踪任务；不要反复阻塞等待，可先向用户汇报 jobId。'
            },
            null,
            2
          ),
          summary: `已提交视频任务 ${result.job.id}（计划 ${planId}）`,
          videoJob: view
        }
      }
    },
    {
      name: 'cut_query_job',
      displayName: '查询视频任务',
      description:
        '查询 Autovideo 视频任务的实时状态、进度和成片产物。视频任务可能运行很久，应轮询此工具而不是阻塞等待。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          jobId: { type: 'string', description: 'Autovideo 任务 ID' }
        },
        required: ['jobId'],
        additionalProperties: false
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const job = await client.getJob(requiredString(args, 'jobId'))
        const view = saveJobView({
          db,
          sessionId,
          toolCallId: execution?.toolCallId,
          job
        })
        return {
          output: JSON.stringify(
            {
              job: compactJob(job),
              videoJob: view,
              ...(jobNotice(view.status) ? { notice: jobNotice(view.status) } : {})
            },
            null,
            2
          ),
          summary: `${view.title}：${view.status} ${Math.round(view.progress)}%${
            view.status === 'SUCCEEDED' ? '（已完成，请结束任务）' : ''
          }`,
          videoJob: view
        }
      }
    },
    {
      name: 'cut_list_jobs',
      displayName: '列出视频任务',
      description: '列出 Autovideo 最近的视频任务，可按状态过滤。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
          status: {
            type: 'string',
            enum: [
              'PENDING',
              'QUEUED',
              'RUNNING',
              'RETRYING',
              'SUCCEEDED',
              'FAILED',
              'CANCELED',
              'TIMEOUT'
            ]
          }
        },
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const jobs = await client.listJobs(
          optionalNumber(args, 'limit') ?? 10,
          optionalString(args, 'status')
        )
        return {
          output: JSON.stringify(
            { items: jobs.map((job) => compactJob(job)) },
            null,
            2
          ),
          summary: `返回 ${jobs.length} 个视频任务`
        }
      }
    },
    {
      name: 'cut_evaluate_job',
      displayName: '评估视频成片',
      description:
        '对已结束的视频任务做本地规则评估：抽帧、黑帧、时长、画幅、音轨和字幕检查，并给出可执行的返工建议。若成片已保存到本地，还会附加深度质量审计（冻结、亮度跳变、节奏、音频削波/静音）和关键帧。不调用付费 Provider。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          jobId: { type: 'string', description: 'Autovideo 任务 ID' }
        },
        required: ['jobId'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const jobId = requiredString(args, 'jobId')
        const evaluation = await client.evaluate(jobId)
        const record = db.getVideoJobByAutovideoId(jobId)
        let deepAudit: Awaited<ReturnType<typeof auditVideoFile>> | null = null
        let deepAuditError: string | null = null
        if (record?.localOutputPath) {
          try {
            deepAudit = await auditVideoFile({
              filePath: record.localOutputPath
            })
          } catch (error) {
            deepAuditError =
              error instanceof Error ? error.message : String(error)
          }
        }
        return {
          output: JSON.stringify(
            {
              ...evaluation,
              deepAudit: deepAudit ? compactVideoAudit(deepAudit) : null,
              deepAuditError
            },
            null,
            2
          ),
          summary: `评估结果：${evaluation.status}。${evaluation.summary}${
            deepAudit
              ? ` 深度审计：${deepAudit.status}，${deepAudit.score} 分。`
              : ''
          }`,
          attachments: deepAudit?.frames.map((frame) => ({
            type: 'image' as const,
            mimeType: 'image/png' as const,
            data: frame.buffer.toString('base64'),
            width: frame.width,
            height: frame.height
          }))
        }
      }
    },
    {
      name: 'cut_cancel_job',
      displayName: '取消视频任务',
      description: '取消一个还在排队或运行中的 Autovideo 视频任务。该操作需要用户逐次确认。',
      source: 'video',
      risk: 'execute',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          jobId: { type: 'string', description: 'Autovideo 任务 ID' }
        },
        required: ['jobId'],
        additionalProperties: false
      },
      describeInput(input) {
        const args = input as { jobId?: unknown }
        return `取消视频任务 ${String(args.jobId ?? '')}`
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const job = await client.cancel(requiredString(args, 'jobId'))
        const view = saveJobView({
          db,
          sessionId,
          toolCallId: execution?.toolCallId,
          job
        })
        return {
          output: JSON.stringify({ job, videoJob: view }, null, 2),
          summary: `视频任务 ${job.id} 已取消`,
          videoJob: view
        }
      }
    }
  ]
}
