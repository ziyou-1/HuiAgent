import { realpath, stat } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type {
  VideoArtifactView,
  VideoJobStatus,
  VideoJobView
} from '@shared/contracts'
import type { HuiDatabase } from '../db/database'
import type { ToolExecutionResult, ToolSpec } from '../tools/types'
import type { CutClient } from './cut-client'
import type { CutJob } from './cut-types'
import type { VideoServiceManager } from './video-service-manager'

export interface VideoToolContext {
  db: HuiDatabase
  manager: VideoServiceManager
  client: CutClient
  workspacePath: string | null
  sessionId: string
  previewDir: string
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
  estimate: { total: number; confidence: string }
  requiresConfirmation: boolean
  preview: { durationMs: number } | null
}): string {
  const cost =
    plan.estimate.confidence === 'known-free' && plan.estimate.total === 0
      ? '确认零成本'
      : `预计 ¥${plan.estimate.total}`
  return `已生成计划 ${plan.id}：${cost}${
    plan.requiresConfirmation ? '，执行前需要你的确认' : '，可自动执行'
  }${plan.preview ? `；预览 ${Math.round(plan.preview.durationMs / 1000)} 秒` : ''}`
}

export function getVideoTools(context: VideoToolContext): ToolSpec[] {
  const { db, manager, client, workspacePath, sessionId, previewDir } = context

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
        return {
          output: JSON.stringify(
            {
              status: manager.status(),
              settings: manager.getSettings()
            },
            null,
            2
          ),
          summary: manager.status().running
            ? '视频服务运行中'
            : '视频服务未运行'
        }
      }
    },
    {
      name: 'cut_import_assets',
      displayName: '导入视频素材',
      description:
        '把当前 CutAgent 工作区内的图片、视频、音频或 SRT 上传到 Autovideo 素材库，返回可用于分镜的真实 storageKey。单文件最大 1GB，一次最多 20 个文件。工作区外文件不允许导入。',
      source: 'video',
      risk: 'network',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          paths: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 20,
            description: '相对 CutAgent 工作区的素材路径'
          }
        },
        required: ['paths'],
        additionalProperties: false
      },
      describeInput(input) {
        const paths = (input as { paths?: unknown }).paths
        return `上传 ${Array.isArray(paths) ? paths.length : 0} 个素材到 Autovideo`
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        if (!workspacePath) throw new Error('CutAgent 没有工作区，无法导入素材')
        const args = inputRecord(input)
        const paths = args.paths
        if (!Array.isArray(paths) || paths.length === 0) throw new Error('请提供素材路径')
        if (paths.length > 20) throw new Error('一次最多导入 20 个素材')
        const assets: Array<Record<string, unknown>> = []
        const errors: Array<{ path: string; error: string }> = []
        for (const raw of paths) {
          if (typeof raw !== 'string' || !raw.trim()) {
            errors.push({ path: String(raw), error: '路径为空' })
            continue
          }
          try {
            if (execution?.signal?.aborted) throw new Error('已取消')
            const filePath = await safeWorkspacePath(workspacePath, raw.trim())
            const info = await stat(filePath)
            if (!info.isFile()) throw new Error('不是文件')
            if (info.size > 1024 * 1024 * 1024) throw new Error('文件超过 1GB')
            const asset = await client.uploadAsset(filePath, basename(filePath))
            assets.push({
              id: asset.id,
              name: asset.name,
              kind: asset.kind,
              storageKey: asset.storageKey ?? asset.storage_key,
              bytes: asset.bytes,
              durationMs: asset.duration_ms ?? null,
              width: asset.width ?? null,
              height: asset.height ?? null,
              localPath: filePath
            })
          } catch (error) {
            errors.push({
              path: raw,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        if (assets.length === 0) {
          throw new Error(
            `没有素材导入成功：${errors.map((item) => `${item.path}: ${item.error}`).join('；')}`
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
          pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 30 }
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
          pageSize: optionalNumber(args, 'pageSize') ?? 30
        })
        return {
          output: JSON.stringify(result, null, 2),
          summary: `素材库共 ${result.total} 个匹配项，本页 ${result.items.length} 个`
        }
      }
    },
    {
      name: 'cut_plan_production',
      displayName: '生成视频剪辑计划',
      description:
        '用分镜和输出档位生成 Autovideo 生产计划，同时返回低码率预览、费用明细与 requiresConfirmation。只有 known-free 且 0 元计划可以自动执行；其他计划必须获得用户确认。本工具不产生生产费用。',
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
              '分镜数组。每项至少含 text；可含 visual/visuals/audio，素材必须使用真实 storageKey',
            items: { type: 'object' }
          },
          outputProfile: {
            type: 'object',
            description: '输出档位，如 ratio、variants、subtitles、generateVoice、generateVideo'
          },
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
        const plan = await client.createPlan({
          action: 'submit',
          externalSessionId: sessionId,
          ...(optionalString(args, 'title') ? { title: optionalString(args, 'title') } : {}),
          inputSnapshot: { scenes: args.scenes },
          outputProfile: recordValue(args, 'outputProfile') ?? {},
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
          output: JSON.stringify({ plan, previewLocalPath }, null, 2),
          summary: planSummary(plan)
        }
      }
    },
    {
      name: 'cut_plan_rework',
      displayName: '生成视频返工计划',
      description:
        '针对已有任务的指定分镜/步骤生成返工计划并报价。返工同样受费用闸门约束：只有 known-free 且 0 元计划可自动执行。',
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
          outputProfile: { type: 'object' }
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
          ...(recordValue(args, 'outputProfile')
            ? { outputProfile: recordValue(args, 'outputProfile') }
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
        '执行一个已生成的 Autovideo 计划并创建生产/返工任务。0 元 known-free 计划自动执行；付费或未知成本计划必须由用户逐次确认。计划只能执行一次。',
      source: 'video',
      risk: 'execute',
      approval: 'dynamic',
      requiresApproval: async (input) => {
        try {
          const args = inputRecord(input)
          const plan = await client.getPlan(requiredString(args, 'planId'))
          return (
            plan.requiresConfirmation ||
            plan.estimate.confidence !== 'known-free' ||
            plan.estimate.total !== 0
          )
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
          output: JSON.stringify({ plan: result.plan, job: result.job, videoJob: view }, null, 2),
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
          output: JSON.stringify({ job, videoJob: view }, null, 2),
          summary: `${view.title}：${view.status} ${Math.round(view.progress)}%`,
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
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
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
          optionalNumber(args, 'limit') ?? 20,
          optionalString(args, 'status')
        )
        return {
          output: JSON.stringify({ items: jobs }, null, 2),
          summary: `返回 ${jobs.length} 个视频任务`
        }
      }
    },
    {
      name: 'cut_evaluate_job',
      displayName: '评估视频成片',
      description:
        '对已结束的视频任务做本地规则评估：抽帧、黑帧、时长、画幅、音轨和字幕检查，并给出可执行的返工建议。不调用付费 Provider。',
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
        const evaluation = await client.evaluate(requiredString(args, 'jobId'))
        return {
          output: JSON.stringify(evaluation, null, 2),
          summary: `评估结果：${evaluation.status}。${evaluation.summary}`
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
