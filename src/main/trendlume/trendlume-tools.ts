import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type {
  TrendlumeGenerationProfile,
  TrendlumeSettings
} from '@shared/contracts'
import { TRENDLUME_STYLE_PRESETS } from '@shared/contracts'
import type {
  HuiDatabase,
  TrendlumeCheckStatus,
  TrendlumeReviewRecord
} from '../db/database'
import type { ToolExecutionResult, ToolSpec } from '../tools/types'
import { resolveInsideWorkspace } from '../tools/workspace'
import type { ArtifactCheckOptions, TechnicalCheckResult } from './trendlume-quality'
import {
  checkArtifactTechnical,
  checkContentCompliance
} from './trendlume-quality'
import { auditVideoFile, compactVideoAudit } from '../video-studio/quality'
import { artifactById, finalArtifactOf } from './trendlume-client'
import {
  type CreateTrendlumeVideoInput,
  type TrendlumeArtifact,
  type TrendlumeHealth,
  type TrendlumeJob,
  type TrendlumeMode,
  type TrendlumeProduct,
  type TrendlumeProject,
  type TrendlumeReadiness,
  type TrendlumeScene,
  type TrendlumeTask,
  type TrendlumeVoice
} from './trendlume-types'

export interface TrendlumeToolClient {
  health(): Promise<TrendlumeHealth>
  listProjects(): Promise<TrendlumeProject[]>
  listVoices(providerId?: string): Promise<TrendlumeVoice[]>
  getProject(id: string): Promise<TrendlumeProject>
  getProduct(projectId: string): Promise<TrendlumeProduct | null>
  getTask(id: string): Promise<TrendlumeTask>
  listTaskJobs(id: string): Promise<TrendlumeJob[]>
  getReadiness(id: string): Promise<TrendlumeReadiness>
  approveTask(id: string): Promise<TrendlumeTask>
  duplicateTask(
    id: string,
    generationSettings?: Record<string, unknown>
  ): Promise<TrendlumeTask>
  updateGenerationSettings(
    id: string,
    generationSettings: Record<string, unknown>
  ): Promise<TrendlumeTask>
  resetSceneMedia(taskId: string, sceneId: string): Promise<TrendlumeScene>
  createVideo(input: CreateTrendlumeVideoInput): Promise<{
    project: TrendlumeProject
    task: TrendlumeTask
    readiness: TrendlumeReadiness
    recipes: Array<Record<string, unknown>>
  }>
  startProduction(id: string): Promise<TrendlumeJob>
  getJob(id: string): Promise<TrendlumeJob>
  retryScene(taskId: string, sceneId: string): Promise<TrendlumeJob>
  downloadArtifact(
    artifactId: string,
    jobId: string,
    destination: string
  ): Promise<string>
}

export interface TrendlumeToolContext {
  db: HuiDatabase
  client: TrendlumeToolClient
  settings: () => TrendlumeSettings
  profile?:
    | TrendlumeGenerationProfile
    | null
    | (() => TrendlumeGenerationProfile | null)
  workspacePath: string | null
  sessionId: string
  reviewDir: string
  now?: () => Date
  technicalCheck?: (
    options: ArtifactCheckOptions
  ) => Promise<TechnicalCheckResult>
}

const TERMINAL_JOB_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'missed',
  'uncertain'
])

type Row = Record<string, unknown>

export function getTrendlumeTools(
  context: TrendlumeToolContext
): ToolSpec[] {
  const {
    db,
    client,
    settings,
    profile,
    workspacePath,
    sessionId,
    reviewDir
  } = context
  const now = context.now ?? (() => new Date())
  const technicalCheck = context.technicalCheck ?? checkArtifactTechnical
  const resolveProfile = (): TrendlumeGenerationProfile | null =>
    typeof profile === 'function' ? profile() : (profile ?? null)

  const rememberTask = (
    task: TrendlumeTask,
    projectMode?: string
  ): void => {
    db.saveTrendlumeTask({
      sessionId,
      projectId: task.project_id,
      taskId: task.id,
      title: task.title,
      mode:
        projectMode ||
        (typeof task.detail.type === 'string' ? task.detail.type : ''),
      editorialStatus: task.editorial_status,
      productionStatus: task.production_status
    })
  }

  const loadTaskBundle = async (
    taskId: string
  ): Promise<{
    task: TrendlumeTask
    project: TrendlumeProject
    readiness: TrendlumeReadiness
    product: TrendlumeProduct | null
  }> => {
    const task = await client.getTask(taskId)
    const [project, readiness] = await Promise.all([
      client.getProject(task.project_id),
      client.getReadiness(task.id)
    ])
    const product =
      project.mode === 'commerce'
        ? await client.getProduct(project.id)
        : null
    rememberTask(task, project.mode)
    return { task, project, readiness, product }
  }

  const loadArtifact = async (
    taskId: string,
    jobId: string,
    artifactId?: string
  ): Promise<{
    task: TrendlumeTask
    project: TrendlumeProject
    job: TrendlumeJob
    artifact: TrendlumeArtifact
  }> => {
    const [task, job] = await Promise.all([
      client.getTask(taskId),
      client.getJob(jobId)
    ])
    const project = await client.getProject(task.project_id)
    if (job.task_id !== task.id) {
      throw new Error('WorkflowJob 不属于指定任务')
    }
    if (job.status !== 'completed') {
      throw new Error(`WorkflowJob 尚未完成（当前 ${job.status}）`)
    }
    const artifact = artifactId
      ? artifactById(job, artifactId)
      : finalArtifactOf(job)
    if (!artifact) throw new Error('WorkflowJob 没有找到 final_video 成片产物')
    if (
      artifact.kind !== 'final_video' ||
      artifact.task_id !== task.id ||
      artifact.job_id !== job.id
    ) {
      throw new Error('成片产物不属于指定任务或 WorkflowJob')
    }
    return { task, project, job, artifact }
  }

  const downloadForReview = async (
    artifact: TrendlumeArtifact,
    jobId: string,
    execution?: { signal?: AbortSignal }
  ): Promise<string> => {
    const destination = join(
      reviewDir,
      safeSegment(sessionId),
      safeSegment(jobId),
      `${safeSegment(artifact.id)}.mp4`
    )
    const existing = await stat(destination).catch(() => null)
    if (existing?.isFile() && existing.size > 0) {
      if (!artifact.sha256 || (await sha256File(destination)) === artifact.sha256) {
        return destination
      }
    }
    if (execution?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    return client.downloadArtifact(artifact.id, jobId, destination)
  }

  return [
    {
      name: 'trendlume_status',
      displayName: 'Trendlume 状态',
      description:
        '检查本机 Trendlume API 是否可用，并返回版本、服务地址和输出工作区。服务未运行时会自动启动并等待后端就绪。',
      source: 'trendlume',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      async execute(): Promise<ToolExecutionResult> {
        const current = settings()
        try {
          const health = await client.health()
          return {
            output: JSON.stringify(
              {
                ready: true,
                baseUrl: current.baseUrl,
                outputWorkspace: current.outputWorkspace,
                health
              },
              null,
              2
            ),
            summary: `Trendlume ${String(health.version ?? '')} 可用`
          }
        } catch (error) {
          return {
            output: JSON.stringify(
              {
                ready: false,
                baseUrl: current.baseUrl,
                outputWorkspace: current.outputWorkspace,
                error: error instanceof Error ? error.message : String(error)
              },
              null,
              2
            ),
            summary: 'Trendlume 不可用'
          }
        }
      }
    },
    {
      name: 'trendlume_list_projects',
      displayName: '列出 Trendlume 项目',
      description: '列出本机 Trendlume 中的项目。只读，不修改任何项目。',
      source: 'trendlume',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      async execute(): Promise<ToolExecutionResult> {
        const projects = await client.listProjects()
        return {
          output: JSON.stringify({ items: projects }, null, 2),
          summary: `返回 ${projects.length} 个项目`
        }
      }
    },
    {
      name: 'trendlume_list_voices',
      displayName: '列出 Trendlume 可用音色',
      description:
        '读取当前 Trendlume TTS Provider 可用的旁白音色。创建视频需要指定音色时，必须原样使用返回的 id 作为 voiceId，不要猜测音色代码。TTS Provider 可能是 Edge-TTS、ComfyUI EdgeTTS 或 ComfyUI IndexTTS2，应以本工具返回的 id 为准。',
      source: 'trendlume',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      async execute(): Promise<ToolExecutionResult> {
        const currentProfile = resolveProfile()
        const voices = await client.listVoices(
          currentProfile?.ttsProviderId || undefined
        )
        return {
          output: JSON.stringify({ voices }, null, 2),
          summary:
            voices.length > 0
              ? `当前 TTS 可用 ${voices.length} 个音色`
              : '当前 TTS 没有返回可用音色'
        }
      }
    },
    {
      name: 'trendlume_get_task',
      displayName: '读取 Trendlume 任务',
      description:
        '读取任务、项目、分镜、生产就绪检查、最近 Job（commerce 还包括商品与素材）。',
      source: 'trendlume',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Trendlume Task ID' }
        },
        required: ['taskId'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const bundle = await loadTaskBundle(requiredString(args, 'taskId'))
        const jobs = await client.listTaskJobs(bundle.task.id).catch(() => [])
        return {
          output: JSON.stringify(
            {
              ...bundle,
              latestJob: jobs[0] ?? null
            },
            null,
            2
          ),
          summary: `${bundle.task.title}：${bundle.task.production_status}`
        }
      }
    },
    {
      name: 'trendlume_create_video',
      displayName: '创建 Trendlume 视频',
      description:
        '创建 Trendlume 项目和任务，返回生产就绪检查与可用 recipe。commerce 模式应同时提供 product；缺少真实商品素材或事实时后续生产闸门会失败。',
      source: 'trendlume',
      risk: 'write',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['knowledge', 'commerce', 'drama']
          },
          title: { type: 'string', description: '项目与任务标题' },
          topic: { type: 'string', description: '主题、文案或剧情梗概' },
          description: { type: 'string' },
          aspectRatio: {
            type: 'string',
            enum: ['9:16', '16:9', '1:1'],
            default: '9:16'
          },
          recipeId: {
            type: 'string',
            description:
              '可选。knowledge_quick、commerce_product_showcase、drama_animatic 等'
          },
          stylePreset: {
            type: 'string',
            enum: TRENDLUME_STYLE_PRESETS.map((preset) => preset.value),
            description:
              '可选。画面视觉风格；未指定时使用当前对话制作配置或项目默认。custom 需同时提供 promptPrefix。'
          },
          promptPrefix: {
            type: 'string',
            maxLength: 500,
            description: '可选。自定义画面风格提示词前缀，仅在 stylePreset 为 custom 时使用。'
          },
          voiceId: {
            type: 'string',
            description:
              '可选。旁白音色 ID，必须来自 trendlume_list_voices 返回的 voices[].id。'
          },
          speed: {
            type: 'number',
            minimum: 0.5,
            maximum: 2,
            description: '可选。旁白语速倍率，默认 1。'
          },
          subtitleHighlightColor: {
            type: 'string',
            pattern: '^#[0-9a-fA-F]{6}$',
            description:
              '可选。字幕关键词高亮颜色，#RRGGBB；默认 #FFD84D 金黄色。只有 subtitleHighlightKeywords 非空时生效。'
          },
          subtitleHighlightKeywords: {
            type: 'array',
            maxItems: 20,
            items: { type: 'string', minLength: 1, maxLength: 40 },
            description:
              '可选。字幕中要以高亮颜色强调的关键词。用户要求关键词高亮时，从台词中选 3-6 个真正有信息量的词（品牌、产品、数字、结论词），不要选“的、是、我们”等泛词；用户未要求时留空。'
          },
          audience: { type: 'string' },
          genre: { type: 'string' },
          seriesTitle: { type: 'string', description: 'drama 模式的剧名' },
          creativeAngle: {
            type: 'string',
            description: 'commerce 模式的创意角度，默认 direct'
          },
          episodeNumber: {
            type: 'integer',
            minimum: 1,
            description: 'drama 模式的集数'
          },
          product: {
            type: 'object',
            description: 'commerce 模式的主商品事实',
            properties: {
              title: { type: 'string' },
              brand: { type: 'string' },
              description: { type: 'string' },
              price: { type: 'string' },
              currency: { type: 'string' },
              sourceUrl: { type: 'string' },
              sellingPoints: {
                type: 'array',
                items: { type: 'string' }
              }
            },
            required: ['title'],
            additionalProperties: false
          }
        },
        required: ['mode', 'title', 'topic'],
        additionalProperties: false
      },
      describeInput(input) {
        const args = input as { mode?: unknown; title?: unknown }
        return `创建 ${String(args.mode ?? '')} 视频：${String(args.title ?? '')}`
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const mode = requiredMode(args)
        const currentProfile = resolveProfile()
        const stylePreset =
          optionalString(args, 'stylePreset') ??
          (currentProfile?.stylePreset || undefined)
        const promptPrefix =
          optionalString(args, 'promptPrefix') ??
          (currentProfile?.promptPrefix || undefined)
        if (stylePreset === 'custom' && !promptPrefix) {
          throw new Error('选择自定义视觉风格时，必须同时提供 promptPrefix。')
        }
        const body: CreateTrendlumeVideoInput = {
          mode,
          title: requiredString(args, 'title'),
          topic: requiredString(args, 'topic'),
          description: optionalString(args, 'description'),
          aspectRatio:
            optionalString(args, 'aspectRatio') ?? currentProfile?.aspectRatio,
          contentMode: currentProfile?.contentMode,
          stylePreset,
          promptPrefix,
          recipeId: optionalString(args, 'recipeId'),
          voiceId: optionalString(args, 'voiceId') || currentProfile?.voiceId,
          speed: optionalNumber(args, 'speed') ?? currentProfile?.speed,
          subtitleHighlightColor:
            optionalString(args, 'subtitleHighlightColor')?.toUpperCase() ??
            currentProfile?.subtitleHighlightColor,
          subtitleHighlightKeywords:
            optionalStringArray(args, 'subtitleHighlightKeywords') ??
            currentProfile?.subtitleHighlightKeywords,
          llmProviderId: currentProfile?.llmProviderId || undefined,
          searchProviderId: currentProfile?.searchProviderId || undefined,
          ttsProviderId: currentProfile?.ttsProviderId || undefined,
          imageProviderId: currentProfile?.imageProviderId || undefined,
          videoProviderId: currentProfile?.videoProviderId || undefined,
          materialProviderId: currentProfile?.materialProviderId || undefined,
          imageWorkflowId: currentProfile?.imageWorkflowId || undefined,
          videoWorkflowId: currentProfile?.videoWorkflowId || undefined,
          audience: optionalString(args, 'audience'),
          genre: optionalString(args, 'genre'),
          seriesTitle: optionalString(args, 'seriesTitle'),
          creativeAngle: optionalString(args, 'creativeAngle'),
          episodeNumber: optionalNumber(args, 'episodeNumber'),
          product: productDraft(args.product)
        }
        const result = await client.createVideo(body)
        rememberTask(result.task, result.project.mode)
        const failed = result.readiness.checks.filter(
          (check) => check.status !== 'pass'
        )
        return {
          output: JSON.stringify(result, null, 2),
          summary: `已创建 ${result.task.title}${
            currentProfile ? '（已应用当前对话制作配置）' : ''
          }；${
            result.readiness.ready
              ? '生产就绪'
              : `仍有 ${failed.length} 项未就绪`
          }`
        }
      }
    },
    {
      name: 'trendlume_duplicate_task',
      displayName: '复制 Trendlume 任务',
      description:
        '复制任务的内容与制作配置，生成一个未开始生产的新任务。任务已进入生产后需要改画面来源、Recipe、风格、音色或工作流时，先复制任务再修改配置。',
      source: 'trendlume',
      risk: 'write',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '要复制的 Trendlume Task ID' },
          generationSettings: {
            type: 'object',
            description:
              '可选。复制时同时覆盖制作配置；旧任务配置不兼容时用它一次改成正确值。'
          }
        },
        required: ['taskId'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const generationSettings = recordValue(args.generationSettings)
        const task = await client.duplicateTask(
          requiredString(args, 'taskId'),
          generationSettings ?? undefined
        )
        rememberTask(task)
        const readiness = await client.getReadiness(task.id)
        return {
          output: JSON.stringify({ task, readiness }, null, 2),
          summary: `已复制为 ${task.id}（${task.title}）`
        }
      }
    },
    {
      name: 'trendlume_update_generation_settings',
      displayName: '修改 Trendlume 制作配置',
      description:
        '修改未开始生产任务的画面来源、Recipe、视觉风格、TTS Provider/音色/语速、图像/视频 Provider 与工作流。已开始生产的任务会返回 409，应先复制任务。',
      source: 'trendlume',
      risk: 'write',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          recipeId: { type: 'string' },
          contentMode: {
            type: 'string',
            enum: ['generated_image', 'generated_video', 'uploaded_asset', 'static']
          },
          stylePreset: {
            type: 'string',
            enum: TRENDLUME_STYLE_PRESETS.map((preset) => preset.value)
          },
          promptPrefix: { type: 'string', maxLength: 500 },
          ttsProviderId: { type: 'string' },
          voiceId: { type: 'string' },
          speed: { type: 'number', minimum: 0.5, maximum: 2 },
          llmProviderId: { type: 'string' },
          searchProviderId: { type: 'string' },
          imageProviderId: { type: 'string' },
          videoProviderId: { type: 'string' },
          materialProviderId: { type: 'string' },
          imageWorkflowId: { type: 'string' },
          videoWorkflowId: { type: 'string' }
        },
        required: ['taskId'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const taskId = requiredString(args, 'taskId')
        const settings: Record<string, unknown> = {}
        const stringFields: Array<[string, string]> = [
          ['recipeId', 'recipe_id'],
          ['contentMode', 'content_mode'],
          ['stylePreset', 'style_preset'],
          ['promptPrefix', 'prompt_prefix'],
          ['ttsProviderId', 'tts_provider_id'],
          ['voiceId', 'voice_id'],
          ['llmProviderId', 'llm_provider_id'],
          ['searchProviderId', 'search_provider_id'],
          ['imageProviderId', 'image_provider_id'],
          ['videoProviderId', 'video_provider_id'],
          ['materialProviderId', 'material_provider_id'],
          ['imageWorkflowId', 'image_workflow_id'],
          ['videoWorkflowId', 'video_workflow_id']
        ]
        for (const [argument, key] of stringFields) {
          const value = optionalString(args, argument)
          if (value !== undefined) settings[key] = value
        }
        const speed = optionalNumber(args, 'speed')
        if (speed !== undefined) settings.speed = speed
        if (
          settings.style_preset === 'custom' &&
          typeof settings.prompt_prefix !== 'string'
        ) {
          throw new Error('选择自定义视觉风格时，必须同时提供 promptPrefix。')
        }
        if (Object.keys(settings).length === 0) {
          throw new Error('至少提供一项要修改的制作配置。')
        }
        const task = await client.updateGenerationSettings(taskId, settings)
        rememberTask(task)
        const readiness = await client.getReadiness(task.id)
        return {
          output: JSON.stringify({ task, readiness }, null, 2),
          summary: `已更新 ${task.title} 的制作配置`
        }
      }
    },
    {
      name: 'trendlume_reset_scene_media',
      displayName: '重置 Trendlume 分镜画面',
      description:
        '清除分镜的手工/上传画面锁和旧 media_asset_id，使下一次生成真正调用图像或视频 Provider。任务有运行中的 Job 时会拒绝执行。',
      source: 'trendlume',
      risk: 'write',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          sceneId: { type: 'string' }
        },
        required: ['taskId', 'sceneId'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const scene = await client.resetSceneMedia(
          requiredString(args, 'taskId'),
          requiredString(args, 'sceneId')
        )
        return {
          output: JSON.stringify(scene, null, 2),
          summary: `已重置分镜 ${scene.id} 的画面锁`
        }
      }
    },
    {
      name: 'trendlume_approve_task',
      displayName: '审批 Trendlume 内容',
      description:
        '把任务内容标记为已审批，使生产就绪检查可以通过。该操作需要用户逐次确认；不要用它绕过其他 readiness 缺项。',
      source: 'trendlume',
      risk: 'write',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' }
        },
        required: ['taskId'],
        additionalProperties: false
      },
      describeInput(input) {
        return `审批 Trendlume 任务 ${String((input as { taskId?: unknown }).taskId ?? '')}`
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const task = await client.approveTask(requiredString(args, 'taskId'))
        rememberTask(task)
        const readiness = await client.getReadiness(task.id)
        return {
          output: JSON.stringify({ task, readiness }, null, 2),
          summary: readiness.ready ? '内容已审批，生产就绪' : '内容已审批，但仍有其他缺项'
        }
      }
    },
    {
      name: 'trendlume_start_production',
      displayName: '启动 Trendlume 生产',
      description:
        '在内容已审批且所有 readiness 检查通过后启动完整视频生产。可能调用 Provider 产生费用，需要用户逐次确认。',
      source: 'trendlume',
      risk: 'execute',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' }
        },
        required: ['taskId'],
        additionalProperties: false
      },
      describeInput(input) {
        return `启动视频生产 ${String((input as { taskId?: unknown }).taskId ?? '')}`
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const taskId = requiredString(args, 'taskId')
        const { task, readiness } = await loadTaskBundle(taskId)
        if (task.editorial_status !== 'approved') {
          throw new Error('任务内容尚未审批，请先调用 trendlume_approve_task')
        }
        const blocked = readiness.checks.filter(
          (check) => check.status !== 'pass'
        )
        if (!readiness.ready || blocked.length > 0) {
          throw new Error(
            `生产未就绪：${blocked
              .map((check) => `${check.label}（${check.message}）`)
              .join('；')}`
          )
        }
        const job = await client.startProduction(taskId)
        return {
          output: JSON.stringify({ taskId, job }, null, 2),
          summary: `已启动生产 Job ${job.id}`
        }
      }
    },
    {
      name: 'trendlume_get_job',
      displayName: '查询 Trendlume 生产进度',
      description:
        '查询 WorkflowJob 状态和产物。waitSeconds 单次调用最长等待 60 秒；job 未结束时优先等待，避免空转轮询。',
      source: 'trendlume',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          jobId: { type: 'string' },
          waitSeconds: {
            type: 'integer',
            minimum: 0,
            maximum: 60,
            default: 0
          }
        },
        required: ['jobId'],
        additionalProperties: false
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const jobId = requiredString(args, 'jobId')
        const waitSeconds = Math.max(
          0,
          Math.min(60, Number(args.waitSeconds ?? 0))
        )
        const deadline = Date.now() + waitSeconds * 1_000
        let job = await client.getJob(jobId)
        while (
          !TERMINAL_JOB_STATUSES.has(job.status) &&
          Date.now() < deadline
        ) {
          await delay(3_000, execution?.signal)
          job = await client.getJob(jobId)
        }
        const finalArtifact = finalArtifactOf(job)
        return {
          output: JSON.stringify(
            {
              job,
              finalArtifact,
              terminal: TERMINAL_JOB_STATUSES.has(job.status)
            },
            null,
            2
          ),
          summary: `${job.status} ${Math.round(job.progress)}%${
            finalArtifact ? `；成片 ${finalArtifact.id}` : ''
          }`
        }
      }
    },
    {
      name: 'trendlume_retry_scene',
      displayName: '重试 Trendlume 分镜',
      description:
        '对指定分镜重新生产。该操作会产生新的 WorkflowJob，并需要用户逐次确认。',
      source: 'trendlume',
      risk: 'execute',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          sceneId: { type: 'string' }
        },
        required: ['taskId', 'sceneId'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const job = await client.retryScene(
          requiredString(args, 'taskId'),
          requiredString(args, 'sceneId')
        )
        return {
          output: JSON.stringify(job, null, 2),
          summary: `已创建分镜重试 Job ${job.id}`
        }
      }
    },
    {
      name: 'trendlume_check_artifact',
      displayName: '检查 Trendlume 成片',
      description:
        '下载 final_video，检查非空文件、视频流、音频流、时长和画幅，并抽取 3 张关键帧供目视检查。随后附加深度质量审计（黑帧、冻结、亮度跳变、运动强度、节奏、音频削波/静音）与关键帧。检查结果会持久化，作为导出前置条件。',
      source: 'trendlume',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          jobId: { type: 'string' },
          artifactId: { type: 'string', description: '可选，默认取 final_video' }
        },
        required: ['taskId', 'jobId'],
        additionalProperties: false
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const taskId = requiredString(args, 'taskId')
        const jobId = requiredString(args, 'jobId')
        const { task, project, job, artifact } = await loadArtifact(
          taskId,
          jobId,
          optionalString(args, 'artifactId')
        )
        const filePath = await downloadForReview(artifact, job.id, execution)
        const result = await technicalCheck({
          filePath,
          artifact,
          expectedAspectRatio: projectAspect(project, artifact),
          signal: execution?.signal
        })
        const deepAudit = await auditVideoFile({
          filePath,
          expectedAspectRatio: projectAspect(project, artifact),
          signal: execution?.signal
        }).catch((error: unknown) => ({
          error: error instanceof Error ? error.message : String(error)
        }))
        const existing = db.getTrendlumeReview({
          sessionId,
          taskId: task.id,
          jobId: job.id,
          artifactId: artifact.id
        })
        const compliance = recordValue(existing?.report.compliance)
        const report = {
          ...(existing?.report ?? {}),
          technical: {
            status: result.status,
            checkedAt: now().toISOString(),
            checks: result.checks,
            probe: result.probe,
            frameCount: result.frameCount,
            deepAudit: 'status' in deepAudit ? compactVideoAudit(deepAudit) : deepAudit,
            localPath: filePath
          },
          compliance: compliance ?? null,
          taskId: task.id,
          jobId: job.id,
          artifactId: artifact.id
        }
        const review = saveReview(db, {
          sessionId,
          projectId: task.project_id,
          taskId: task.id,
          jobId: job.id,
          artifactId: artifact.id,
          technicalStatus: result.status,
          contentStatus: existing?.contentStatus ?? 'pending',
          report,
          now
        })
        return {
          output: JSON.stringify(
            {
              status: result.status,
              checks: result.checks,
              probe: result.probe,
              frameCount: result.frameCount,
              deepAudit: 'status' in deepAudit ? compactVideoAudit(deepAudit) : deepAudit,
              localPath: filePath,
              review: reviewView(review)
            },
            null,
            2
          ),
          summary:
            result.status === 'passed'
              ? `技术检查通过，已抽取 ${result.frameCount} 张关键帧${
                  'status' in deepAudit ? `，深度审计 ${deepAudit.status}` : ''
                }`
              : '技术检查失败，导出已被阻止',
          attachments: result.attachments
        }
      }
    },
    {
      name: 'trendlume_check_compliance',
      displayName: '检查 Trendlume 内容合规',
      description:
        '重新读取任务、项目、分镜、商品事实与生产就绪状态，执行内容、来源和营销用语检查。结果会持久化，并与技术检查共同决定是否允许导出。',
      source: 'trendlume',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          jobId: { type: 'string' },
          artifactId: { type: 'string' }
        },
        required: ['taskId', 'jobId'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const taskId = requiredString(args, 'taskId')
        const jobId = requiredString(args, 'jobId')
        const [{ task, job, artifact }, bundle] = await Promise.all([
          loadArtifact(taskId, jobId, optionalString(args, 'artifactId')),
          loadTaskBundle(taskId)
        ])
        const result = checkContentCompliance({
          project: bundle.project,
          task: bundle.task,
          readiness: bundle.readiness,
          job,
          artifact,
          product: bundle.product
        })
        const existing = db.getTrendlumeReview({
          sessionId,
          taskId: task.id,
          jobId: job.id,
          artifactId: artifact.id
        })
        const technical = recordValue(existing?.report.technical)
        const report = {
          ...(existing?.report ?? {}),
          compliance: {
            status: result.status,
            checkedAt: now().toISOString(),
            mode: result.mode,
            checks: result.checks
          },
          technical: technical ?? null,
          taskId: task.id,
          jobId: job.id,
          artifactId: artifact.id
        }
        const review = saveReview(db, {
          sessionId,
          projectId: task.project_id,
          taskId: task.id,
          jobId: job.id,
          artifactId: artifact.id,
          technicalStatus: existing?.technicalStatus ?? 'pending',
          contentStatus: result.status,
          report,
          now
        })
        const failed = result.checks.filter((check) => check.status === 'fail')
        return {
          output: JSON.stringify(
            {
              status: result.status,
              checks: result.checks,
              review: reviewView(review)
            },
            null,
            2
          ),
          summary:
            result.status === 'passed'
              ? '内容合规检查通过'
              : `内容合规失败：${failed.map((check) => check.label).join('、')}`
        }
      }
    },
    {
      name: 'trendlume_export',
      displayName: '导出 Trendlume 成片',
      description:
        '只有同一会话内技术检查和内容合规检查均为 passed 时才允许导出。文件写入 VideoCreatorAgent 工作区的 outputs/YYYY-MM-DD/，并生成审核报告。不能绕过此工具直接复制文件。',
      source: 'trendlume',
      risk: 'write',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          jobId: { type: 'string' },
          artifactId: { type: 'string' },
          outputName: {
            type: 'string',
            description: '可选文件名，不含目录；默认使用任务标题'
          }
        },
        required: ['taskId', 'jobId', 'artifactId'],
        additionalProperties: false
      },
      describeInput(input) {
        const args = input as { outputName?: unknown; artifactId?: unknown }
        return `导出成片 ${String(args.outputName ?? args.artifactId ?? '')}`
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const taskId = requiredString(args, 'taskId')
        const jobId = requiredString(args, 'jobId')
        const artifactId = requiredString(args, 'artifactId')
        const review = db.getTrendlumeReview({
          sessionId,
          taskId,
          jobId,
          artifactId
        })
        assertReviewPassed(review)
        const { task, job, artifact } = await loadArtifact(
          taskId,
          jobId,
          artifactId
        )
        const sourcePath = await downloadForReview(artifact, job.id)
        if (artifact.sha256) {
          const actual = await sha256File(sourcePath)
          if (actual !== artifact.sha256) {
            throw new Error('成片 SHA-256 与 Trendlume 记录不一致，已拒绝导出')
          }
        }
        const workspace =
          workspacePath?.trim() || settings().outputWorkspace.trim()
        if (!workspace) throw new Error('VideoCreatorAgent 没有配置输出工作区')
        const date = now().toISOString().slice(0, 10)
        const requested = optionalString(args, 'outputName') || task.title
        const fileName = `${safeFileName(requested)}.mp4`
        const relativePath = join('outputs', date, fileName)
        const destination = await uniqueDestination(workspace, relativePath)
        await mkdir(dirname(destination), { recursive: true })
        await copyFile(sourcePath, destination)
        const info = await stat(destination)
        if (info.size <= 0) throw new Error('导出文件写入后为空')
        const reportPath = destination.replace(/\.mp4$/i, '.review.json')
        await writeFile(
          reportPath,
          JSON.stringify(
            {
              exportedAt: now().toISOString(),
              task: {
                id: task.id,
                title: task.title,
                projectId: task.project_id,
                mode: task.detail.type
              },
              job: { id: job.id, status: job.status },
              artifact: {
                id: artifact.id,
                kind: artifact.kind,
                sha256: artifact.sha256,
                sizeBytes: artifact.size_bytes
              },
              output: {
                path: destination,
                bytes: info.size,
                sha256: await sha256File(destination)
              },
              review: review.report
            },
            null,
            2
          ),
          'utf8'
        )
        return {
          output: JSON.stringify(
            {
              exported: true,
              path: destination,
              reportPath,
              bytes: info.size,
              review: reviewView(review),
              workspaceRelativePath: relative(workspace, destination).split('\\').join('/')
            },
            null,
            2
          ),
          summary: `成片已导出到 ${destination}`
        }
      }
    }
  ]
}

function saveReview(
  db: HuiDatabase,
  input: {
    sessionId: string
    projectId: string
    taskId: string
    jobId: string
    artifactId: string
    technicalStatus: TrendlumeCheckStatus
    contentStatus: TrendlumeCheckStatus
    report: Record<string, unknown>
    now: () => Date
  }
): TrendlumeReviewRecord {
  const overallStatus =
    input.technicalStatus === 'failed' || input.contentStatus === 'failed'
      ? 'failed'
      : input.technicalStatus === 'passed' && input.contentStatus === 'passed'
        ? 'passed'
        : 'pending'
  return db.saveTrendlumeReview({
    sessionId: input.sessionId,
    projectId: input.projectId,
    taskId: input.taskId,
    jobId: input.jobId,
    artifactId: input.artifactId,
    technicalStatus: input.technicalStatus,
    contentStatus: input.contentStatus,
    overallStatus,
    report: {
      ...input.report,
      overallStatus,
      updatedAt: input.now().toISOString()
    }
  })
}

function assertReviewPassed(
  review: TrendlumeReviewRecord | null
): asserts review is TrendlumeReviewRecord {
  if (!review) {
    throw new Error('没有审核记录，必须先执行技术检查和内容合规检查')
  }
  if (
    review.technicalStatus !== 'passed' ||
    review.contentStatus !== 'passed' ||
    review.overallStatus !== 'passed'
  ) {
    throw new Error(
      `审核未通过（技术 ${review.technicalStatus}，内容 ${review.contentStatus}），不允许导出`
    )
  }
}

function reviewView(review: TrendlumeReviewRecord): Record<string, unknown> {
  return {
    id: review.id,
    technicalStatus: review.technicalStatus,
    contentStatus: review.contentStatus,
    overallStatus: review.overallStatus,
    updatedAt: review.updatedAt
  }
}

function projectAspect(
  project: TrendlumeProject,
  artifact: TrendlumeArtifact
): string {
  const media = artifact.media_info ?? {}
  const value = media.aspect_ratio ?? project.aspect_ratio
  return typeof value === 'string' && value.includes(':') ? value : '9:16'
}

async function sha256File(path: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.once('end', () => resolvePromise(hash.digest('hex')))
    stream.once('error', reject)
  })
}

async function uniqueDestination(
  workspace: string,
  relativePath: string
): Promise<string> {
  const first = await resolveInsideWorkspace(workspace, relativePath, true)
  if (!(await stat(first).catch(() => null))) return first
  const base = relativePath.slice(0, -'.mp4'.length)
  for (let index = 2; index < 1_000; index += 1) {
    const candidate = await resolveInsideWorkspace(
      workspace,
      `${base} (${index}).mp4`,
      true
    )
    if (!(await stat(candidate).catch(() => null))) return candidate
  }
  throw new Error('输出目录中同名视频过多，请换一个文件名')
}

function safeFileName(value: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*]/g, '-')
    .split('')
    .filter((character) => character.charCodeAt(0) >= 32)
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  return (cleaned || 'video').slice(0, 80)
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolvePromise()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function inputRecord(input: unknown): Row {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Row
}

function requiredString(input: Row, key: string): string {
  const value = input[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少 ${key}`)
  return value.trim()
}

function optionalString(input: Row, key: string): string | undefined {
  const value = input[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function optionalStringArray(input: Row, key: string): string[] | undefined {
  const value = input[key]
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new Error(`${key} 必须是字符串数组`)
  return [
    ...new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 40))
        .filter(Boolean)
    )
  ].slice(0, 20)
}

function optionalNumber(input: Row, key: string): number | undefined {
  const value = input[key]
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error(`${key} 必须是数字`)
  return parsed
}

function requiredMode(input: Row): TrendlumeMode {
  const value = requiredString(input, 'mode')
  if (value !== 'knowledge' && value !== 'commerce' && value !== 'drama') {
    throw new Error('mode 必须是 knowledge、commerce 或 drama')
  }
  return value
}

function productDraft(
  value: unknown
): CreateTrendlumeVideoInput['product'] | undefined {
  if (value === undefined || value === null) return undefined
  const input = inputRecord(value)
  const title = optionalString(input, 'title')
  if (!title) return undefined
  return {
    title,
    brand: optionalString(input, 'brand'),
    description: optionalString(input, 'description'),
    price: optionalString(input, 'price'),
    currency: optionalString(input, 'currency'),
    sourceUrl: optionalString(input, 'sourceUrl'),
    sellingPoints: Array.isArray(input.sellingPoints)
      ? input.sellingPoints.filter(
          (item): item is string => typeof item === 'string' && Boolean(item.trim())
        )
      : []
  }
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
