import { join } from 'node:path'
import sharp from 'sharp'
import { createWorker } from 'tesseract.js'
import { createRequire } from 'node:module'
import type { ShotCategory, ShotTarget } from './types'
import type { ToolExecutionResult, ToolSpec } from '../tools/types'
import { analyzeReferenceVideo } from './analysis'
import { auditVideoFile } from './quality'
import { renderMotionHtml, resolveReadablePath } from './motion'
import { buildShotPlan, listShotRecipes } from './recipes'
import { getMotionTemplate, type MotionTemplateKind } from './templates'
import { renderRemotionVideo } from './remotion'
import { probeVideo, runBinary } from './media'

export { VIDEO_STUDIO_TOOL_KEYS } from './keys'

const requirePackage = createRequire(import.meta.url)

function subtitleLanguagePath(): string {
  const resolved = requirePackage.resolve('@tesseract.js-data/chi_sim')
  return join(resolved, '..', '4.0.0_best_int')
}

export interface VideoStudioToolContext {
  workspacePath: string | null
  previewDir: string
  reviewDir?: string | null
  trendlumeOutputDir?: string | null
  remotionProjectRoot?: string
  resolveAttachment?: (attachmentId: string) => Promise<string>
}

const TARGET_VALUES: ShotTarget[] = ['cut', 'creator']
const CATEGORY_VALUES: ShotCategory[] = [
  'hook',
  'context',
  'reveal',
  'proof',
  'detail',
  'transition',
  'cta',
  'ui'
]
const TEMPLATE_VALUES: MotionTemplateKind[] = [
  'title',
  'lower-third',
  'data-callout',
  'logo',
  'ui-demo',
  'transition'
]

export function getVideoStudioTools(
  context: VideoStudioToolContext
): ToolSpec[] {
  const allowedRoots = [
    context.workspacePath,
    context.previewDir,
    context.reviewDir,
    context.trendlumeOutputDir
  ].filter((value): value is string => Boolean(value?.trim()))
  const outputRoot = context.workspacePath?.trim() || join(context.previewDir, 'studio')
  const resolvePath = (value: string) =>
    resolveReadablePath(value, allowedRoots.length > 0 ? allowedRoots : [outputRoot])

  return [
    {
      name: 'video_read_subtitle_frames',
      displayName: '读取原视频字幕画面',
      description: '从当前会话的视频附件按时间抽取底部字幕区域，通过本地中文 OCR 返回带时间戳的字幕候选文本和画面。每次最多 8 帧，视频较长时按 startMs 分批读取；OCR 结果需核对。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          attachmentId: { type: 'string', description: '当前会话原视频附件 ID，不是文件名或 storageKey' },
          startMs: { type: 'integer', minimum: 0, description: '本批首帧在原片中的时间，毫秒' },
          intervalMs: { type: 'integer', minimum: 500, maximum: 10000, description: '抽帧间隔，默认 2000 毫秒' },
          count: { type: 'integer', minimum: 1, maximum: 8, description: '帧数，默认 8' }
        },
        required: ['attachmentId'],
        additionalProperties: false
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        if (!context.resolveAttachment) throw new Error('当前会话无法读取视频附件')
        const filePath = await context.resolveAttachment(requiredString(args, 'attachmentId'))
        const probe = await probeVideo(filePath, execution?.signal)
        if (!probe.hasVideo || !probe.durationSeconds || probe.durationSeconds > 600) {
          throw new Error('字幕抽帧需要时长在 0 到 10 分钟之间的原视频附件')
        }
        const startMs = optionalNumber(args, 'startMs') ?? 0
        const intervalMs = optionalNumber(args, 'intervalMs') ?? 2000
        const count = optionalNumber(args, 'count') ?? 8
        if (!Number.isInteger(startMs) || startMs < 0 || !Number.isInteger(intervalMs) || intervalMs < 500 || intervalMs > 10000 || !Number.isInteger(count) || count < 1 || count > 8) {
          throw new Error('字幕抽帧参数不合法')
        }
        const durationMs = Math.round(probe.durationSeconds * 1000)
        const attachments: NonNullable<ToolExecutionResult['attachments']> = []
        const frames: Array<{ atMs: number; text: string; confidence: number }> = []
        const worker = await createWorker('chi_sim', 1, {
          langPath: subtitleLanguagePath(), cacheMethod: 'none'
        })
        try {
          for (let index = 0; index < count; index += 1) {
            if (execution?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
            const atMs = startMs + index * intervalMs
            if (atMs >= durationMs) break
            const frame = await runBinary('ffmpeg', [
              '-hide_banner', '-loglevel', 'error', '-ss', (atMs / 1000).toFixed(3),
              '-i', filePath, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'
            ], { timeoutMs: 30_000, signal: execution?.signal, maxBytes: 16 * 1024 * 1024 })
            const image = sharp(frame)
            const metadata = await image.metadata()
            const width = metadata.width ?? 0
            const height = metadata.height ?? 0
            if (width <= 0 || height <= 0) throw new Error('无法读取视频帧尺寸')
            const top = Math.floor(height * 0.62)
            const cropped = await image.extract({ left: 0, top, width, height: height - top })
              .resize({ width: 1280, withoutEnlargement: true })
              .jpeg({ quality: 85 }).toBuffer({ resolveWithObject: true })
            const recognized = await worker.recognize(cropped.data)
            frames.push({
              atMs, text: recognized.data.text.replace(/\s+/g, '').trim(),
              confidence: Math.round(recognized.data.confidence)
            })
            attachments.push({
              type: 'image', mimeType: 'image/jpeg', data: cropped.data.toString('base64'),
              width: cropped.info.width, height: cropped.info.height
            })
          }
        } finally {
          await worker.terminate()
        }
        if (frames.length === 0) throw new Error('抽帧起点超过视频时长')
        return {
          output: JSON.stringify({ durationMs, timestampsMs: frames.map((frame) => frame.atMs), frames,
            note: 'OCR 是候选字幕；按时间合并重复文本，低置信度需核对，不能将任务描述当台词。' }),
          attachments,
          summary: `识读了 ${frames.length} 帧原视频字幕画面`
        }
      }
    },
    {
      name: 'video_list_shot_recipes',
      displayName: '查询镜头配方',
      description:
        '查询内置镜头配方卡，覆盖钩子、产品揭示、功能证明、UI 演示、匹配剪辑、甩镜、一镜到底、数据打点和 CTA。用于在排分镜前选择镜头语言；不执行生产。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词，例如“一镜到底”“UI”“产品揭示”' },
          target: {
            type: 'string',
            enum: TARGET_VALUES,
            description: 'cut 用于剪辑已有素材，creator 用于从零创作'
          },
          category: { type: 'string', enum: CATEGORY_VALUES },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 }
        },
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const recipes = listShotRecipes({
          query: optionalString(args, 'query'),
          target: enumValue(args, 'target', TARGET_VALUES),
          category: enumValue(args, 'category', CATEGORY_VALUES),
          limit: optionalNumber(args, 'limit')
        })
        return {
          output: JSON.stringify({ total: recipes.length, recipes }, null, 2),
          summary: `返回 ${recipes.length} 张镜头配方卡`
        }
      }
    },
    {
      name: 'video_suggest_shot_plan',
      displayName: '生成镜头计划',
      description:
        '根据主题、平台和时长生成可执行的镜头计划，包含镜头配方、时长、相机、转场、声音和文字提示。结果是规划建议，不会直接创建 Autovideo 或 Trendlume 任务。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          brief: { type: 'string', description: '主题、文案、卖点或创作目标' },
          title: { type: 'string' },
          platform: {
            type: 'string',
            enum: ['tiktok', 'reels', 'youtube', 'product', 'launch', 'generic'],
            default: 'generic'
          },
          mode: { type: 'string', enum: TARGET_VALUES, default: 'cut' },
          durationMs: { type: 'integer', minimum: 3000, maximum: 180000 },
          sceneCount: { type: 'integer', minimum: 2, maximum: 12 }
        },
        required: ['brief'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const plan = buildShotPlan({
          brief: requiredString(args, 'brief'),
          title: optionalString(args, 'title'),
          platform: optionalString(args, 'platform'),
          mode: enumValue(args, 'mode', TARGET_VALUES),
          durationMs: optionalNumber(args, 'durationMs'),
          sceneCount: optionalNumber(args, 'sceneCount')
        })
        return {
          output: JSON.stringify(plan, null, 2),
          summary: `生成 ${plan.shotCount} 镜计划，总时长 ${(
            plan.totalDurationMs / 1000
          ).toFixed(1)} 秒`
        }
      }
    },
    {
      name: 'video_analyze_reference',
      displayName: '拆解参考片',
      description:
        '分析参考视频的镜头长度、切点、节奏、静止比例、黑场、冻结、音量、静音比例和估计 BPM。用于在创作前把参考片拆成可执行数字；只读，不修改文件。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区或审核目录内的视频路径' },
          maxSamples: { type: 'integer', minimum: 8, maximum: 32, default: 16 }
        },
        required: ['path'],
        additionalProperties: false
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const filePath = await resolvePath(requiredString(args, 'path'))
        const analysis = await analyzeReferenceVideo({
          filePath,
          maxSamples: optionalNumber(args, 'maxSamples'),
          signal: execution?.signal
        })
        return {
          output: JSON.stringify(analysis, null, 2),
          summary: `参考片 ${(analysis.probe.durationMs / 1000).toFixed(1)} 秒，${analysis.cutCount} 个切点，平均 ${(
            analysis.averageShotMs / 1000
          ).toFixed(2)} 秒/镜`
        }
      }
    },
    {
      name: 'video_audit_quality',
      displayName: '深度检查成片',
      description:
        '对本地成片做深度质量审计：黑帧、冻结、亮度跳变、运动强度、镜头节奏、音频削波和静音比例，并抽取关键帧。用于在导出或返工前找出“像 PPT、卡帧、闪、糊、没声音”等问题。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区或审核目录内的视频路径' },
          expectedAspectRatio: {
            type: 'string',
            description: '可选，例如 9:16、16:9；不填则跳过画幅匹配'
          },
          maxFrames: { type: 'integer', minimum: 6, maximum: 48, default: 16 }
        },
        required: ['path'],
        additionalProperties: false
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const filePath = await resolvePath(requiredString(args, 'path'))
        const audit = await auditVideoFile({
          filePath,
          expectedAspectRatio: optionalString(args, 'expectedAspectRatio'),
          maxFrames: optionalNumber(args, 'maxFrames'),
          signal: execution?.signal
        })
        return {
          output: JSON.stringify(
            {
              status: audit.status,
              score: audit.score,
              checks: audit.checks,
              metrics: audit.metrics,
              suggestions: audit.suggestions,
              frames: audit.frames.length
            },
            null,
            2
          ),
          summary: `质量审计 ${audit.status}，得分 ${audit.score}，${
            audit.checks.filter((check) => check.status !== 'pass').length
          } 项需要关注`,
          attachments: audit.frames.map((frame) => ({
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
      name: 'motion_get_template',
      displayName: '获取动效模板',
      description:
        '返回一个自包含 HTML 动效模板，内置 window.__seek(timeMs) 逐帧接口，可直接交给 motion_render_html 渲染。支持标题、人名条、数据打点、Logo、UI 演示和转场。',
      source: 'video',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: TEMPLATE_VALUES },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          eyebrow: { type: 'string' },
          value: { type: 'number' },
          unit: { type: 'string' },
          accent: { type: 'string', description: '#RRGGBB' },
          background: { type: 'string', description: '#RRGGBB' },
          durationMs: { type: 'integer', minimum: 500, maximum: 120000 },
          width: { type: 'integer', minimum: 320, maximum: 3840 },
          height: { type: 'integer', minimum: 320, maximum: 3840 }
        },
        required: ['kind'],
        additionalProperties: false
      },
      async execute(input): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const kind = enumValue(args, 'kind', TEMPLATE_VALUES)
        if (!kind) throw new Error('kind 不受支持')
        const template = getMotionTemplate({
          kind,
          title: optionalString(args, 'title'),
          subtitle: optionalString(args, 'subtitle'),
          eyebrow: optionalString(args, 'eyebrow'),
          value: optionalNumber(args, 'value'),
          unit: optionalString(args, 'unit'),
          accent: optionalString(args, 'accent'),
          background: optionalString(args, 'background'),
          durationMs: optionalNumber(args, 'durationMs'),
          width: optionalNumber(args, 'width'),
          height: optionalNumber(args, 'height')
        })
        return {
          output: JSON.stringify(template, null, 2),
          summary: `已生成 ${template.kind} 动效模板，${template.width}x${template.height}，${(
            template.durationMs / 1000
          ).toFixed(1)} 秒`
        }
      }
    },
    {
      name: 'motion_render_html',
      displayName: '渲染 HTML 动效',
      description:
        '把自包含 HTML 动效逐帧渲染成 MP4。HTML 必须定义 window.__seek(timeMs)，渲染器会按 fps 逐帧调用并截图，再用 FFmpeg 编码。适合片头、转场、数据图、UI 演示和动态字。',
      source: 'video',
      risk: 'execute',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          html: { type: 'string', description: '自包含 HTML；与 htmlPath 二选一' },
          htmlPath: { type: 'string', description: '工作区内的 HTML 文件；与 html 二选一' },
          durationMs: { type: 'integer', minimum: 500, maximum: 120000 },
          fps: { type: 'integer', minimum: 6, maximum: 60, default: 30 },
          width: { type: 'integer', minimum: 320, maximum: 3840, default: 1080 },
          height: { type: 'integer', minimum: 320, maximum: 3840, default: 1920 },
          audioPath: { type: 'string', description: '可选音轨路径' },
          outputName: { type: 'string', description: '输出文件名前缀' },
          waitMs: { type: 'integer', minimum: 0, maximum: 5000, default: 120 }
        },
        required: ['durationMs'],
        additionalProperties: false
      },
      describeInput(input) {
        const args = input as { outputName?: unknown; durationMs?: unknown }
        return `渲染 HTML 动效 ${String(args.outputName ?? '')} ${String(
          args.durationMs ?? ''
        )}ms`
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const html = optionalString(args, 'html')
        const htmlPath = optionalString(args, 'htmlPath')
        if ((html ? 1 : 0) + (htmlPath ? 1 : 0) !== 1) {
          throw new Error('html 与 htmlPath 必须且只能提供一个')
        }
        const result = await renderMotionHtml({
          html,
          htmlPath,
          outputRoot,
          allowedRoots: allowedRoots.length > 0 ? allowedRoots : [outputRoot],
          durationMs: requiredNumber(args, 'durationMs'),
          fps: optionalNumber(args, 'fps') ?? 30,
          width: optionalNumber(args, 'width') ?? 1080,
          height: optionalNumber(args, 'height') ?? 1920,
          audioPath: optionalString(args, 'audioPath'),
          outputName: optionalString(args, 'outputName'),
          waitMs: optionalNumber(args, 'waitMs'),
          signal: execution?.signal
        })
        return {
          output: JSON.stringify(result, null, 2),
          summary: `动效已渲染：${result.outputRelativePath}（${(
            result.durationMs / 1000
          ).toFixed(1)} 秒，${result.frames} 帧）`
        }
      }
    },
    {
      name: 'remotion_render',
      displayName: 'Remotion 口播画中画',
      description: '将工作区口播视频或当前会话视频附件、配音和分镜文案合成动态字与右下角竖屏画中画。输出可直接交付。',
      source: 'video',
      risk: 'execute',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          sourceVideo: { type: 'string', description: '工作区内原片路径' },
          attachmentId: { type: 'string', description: '当前对话的视频附件 ID；与 sourceVideo 二选一' },
          audio: { type: 'string', description: '可选配音路径；省略则取原片音轨' },
          script: { type: 'object', description: '分镜对象：{scenes:[{fromMs,toMs,title,lines,emphasis?}]}，时间为原片时间轴' },
          scriptPath: { type: 'string', description: '工作区内 JSON 分镜文件；与 script 二选一' },
          speed: { type: 'number', minimum: 0.5, maximum: 2, default: 1 },
          aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16' },
          pip: { type: 'object', properties: {
            right: { type: 'integer', minimum: 0 }, bottom: { type: 'integer', minimum: 0 },
            width: { type: 'integer', minimum: 100 }, height: { type: 'integer', minimum: 100 }
          }, additionalProperties: false },
          outputName: { type: 'string' },
          browserExecutable: { type: 'string', description: '可选浏览器可执行文件路径' }
        },
        allOf: [
          { anyOf: [{ required: ['sourceVideo'] }, { required: ['attachmentId'] }] },
          { anyOf: [{ required: ['script'] }, { required: ['scriptPath'] }] }
        ],
        additionalProperties: false
      },
      async execute(input, execution): Promise<ToolExecutionResult> {
        const args = inputRecord(input)
        const attachmentId = optionalString(args, 'attachmentId')
        const sourceVideo = optionalString(args, 'sourceVideo')
        if (Boolean(attachmentId) === Boolean(sourceVideo)) {
          throw new Error('sourceVideo 与 attachmentId 必须且只能提供一个')
        }
        if (sourceVideo?.replace(/\\/g, '/').startsWith('library/')) {
          throw new Error('Autovideo 素材库 storageKey 不能作为本地 sourceVideo；请使用当前会话的原视频 attachmentId')
        }
        if (sourceVideo && /\.(?:jpe?g|png|webp|gif|bmp)$/i.test(sourceVideo)) {
          throw new Error('联系表或预览图不是原视频；请使用当前会话的原视频 attachmentId')
        }
        if (attachmentId && !context.resolveAttachment) throw new Error('当前会话无法读取视频附件')
        const attachmentPath = attachmentId ? await context.resolveAttachment!(attachmentId) : undefined
        const inputRoots = allowedRoots.length > 0 ? allowedRoots : [outputRoot]
        const result = await renderRemotionVideo({
          projectRoot: context.remotionProjectRoot || join(process.cwd(), 'remotion-video'),
          outputRoot,
          allowedRoots: inputRoots,
          sourceVideo: attachmentPath ?? sourceVideo!,
          trustedSourceVideo: Boolean(attachmentPath),
          audio: optionalString(args, 'audio'),
          script: args.script,
          scriptPath: optionalString(args, 'scriptPath'),
          speed: optionalNumber(args, 'speed'),
          aspect: enumValue(args, 'aspect', ['9:16', '16:9'] as const),
          pip: args.pip as { right?: number; bottom?: number; width?: number; height?: number } | undefined,
          outputName: optionalString(args, 'outputName'),
          browserExecutable: optionalString(args, 'browserExecutable'),
          signal: execution?.signal
        })
        return { output: JSON.stringify(result, null, 2),
          summary: `Remotion 成片：${result.outputRelativePath}（${(result.durationMs / 1000).toFixed(1)} 秒）` }
      }
    }
  ]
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

function requiredNumber(input: Record<string, unknown>, key: string): number {
  const value = optionalNumber(input, key)
  if (value === undefined) throw new Error(`缺少 ${key}`)
  return value
}

function optionalString(
  input: Record<string, unknown>,
  key: string
): string | undefined {
  const value = input[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function optionalNumber(
  input: Record<string, unknown>,
  key: string
): number | undefined {
  const value = input[key]
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error(`${key} 必须是数字`)
  return parsed
}

function enumValue<T extends string>(
  input: Record<string, unknown>,
  key: string,
  values: readonly T[]
): T | undefined {
  const value = optionalString(input, key)
  if (!value) return undefined
  if (!values.includes(value as T)) {
    throw new Error(`${key} 必须是 ${values.join('、')} 之一`)
  }
  return value as T
}
