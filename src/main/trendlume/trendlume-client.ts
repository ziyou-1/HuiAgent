import { createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { TrendlumeSettings } from '@shared/contracts'
import {
  DEFAULT_RECIPES,
  type CreateTrendlumeVideoInput,
  type TrendlumeArtifact,
  type TrendlumeHealth,
  type TrendlumeJob,
  type TrendlumeMode,
  type TrendlumeProduct,
  type TrendlumeProductDraft,
  type TrendlumeProject,
  type TrendlumeProvider,
  type TrendlumeReadiness,
  type TrendlumeTask,
  type TrendlumeScene,
  type TrendlumeVoice,
  type TrendlumeVideoSetup,
  type TrendlumeWorkflow
} from './trendlume-types'

const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024

export class TrendlumeApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'TrendlumeApiError'
  }
}

export function normalizeTrendlumeBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('请填写 Trendlume 服务地址')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('Trendlume 服务地址格式不正确')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Trendlume 服务地址只支持 http 或 https')
  }
  if (url.username || url.password) {
    throw new Error('Trendlume 服务地址不能包含用户名或密码')
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') {
    throw new Error('Trendlume 没有登录鉴权，只允许连接本机回环地址')
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Trendlume 服务地址只能填写协议、主机和端口')
  }
  return trimmed
}

export function normalizeTrendlumeUiUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('请填写 Trendlume 工作台地址')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('Trendlume 工作台地址格式不正确')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Trendlume 工作台地址只支持 http 或 https')
  }
  if (url.username || url.password) {
    throw new Error('Trendlume 工作台地址不能包含用户名或密码')
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') {
    throw new Error('Trendlume 工作台只允许连接本机回环地址')
  }
  if (url.search || url.hash) {
    throw new Error('Trendlume 工作台地址不能包含查询参数或锚点')
  }
  return trimmed
}

export class TrendlumeClient {
  constructor(
    private readonly getSettings: () => TrendlumeSettings,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly beforeRequest?: () => Promise<void>
  ) {}

  async health(): Promise<TrendlumeHealth> {
    return this.request<TrendlumeHealth>('/api/v1/health', {}, 10_000)
  }

  async listProjects(): Promise<TrendlumeProject[]> {
    return this.request<TrendlumeProject[]>('/api/v1/projects')
  }

  async listProviders(): Promise<TrendlumeProvider[]> {
    return this.request<TrendlumeProvider[]>('/api/v1/providers')
  }

  async listWorkflows(): Promise<TrendlumeWorkflow[]> {
    return this.request<TrendlumeWorkflow[]>('/api/v1/providers/comfyui/workflows')
  }

  async getProject(id: string): Promise<TrendlumeProject> {
    return this.request<TrendlumeProject>(
      `/api/v1/projects/${encodeURIComponent(id)}`
    )
  }

  async createProject(input: CreateTrendlumeVideoInput): Promise<TrendlumeProject> {
    const body: Record<string, unknown> = {
      name: input.title,
      description: input.description ?? '',
      mode: input.mode,
      aspect_ratio: input.aspectRatio ?? '9:16'
    }
    if (input.mode === 'knowledge') {
      body.knowledge_profile = {}
    } else if (input.mode === 'commerce') {
      body.commerce_profile = {}
    } else {
      body.drama_profile = {
        series_title: input.seriesTitle?.trim() || input.title
      }
    }
    return this.request<TrendlumeProject>('/api/v1/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  }

  async saveProduct(
    projectId: string,
    product: TrendlumeProductDraft
  ): Promise<TrendlumeProduct> {
    return this.request<TrendlumeProduct>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/product`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: product.title,
          brand: product.brand ?? '',
          description: product.description ?? '',
          price: product.price ?? '',
          currency: product.currency ?? '',
          source_url: product.sourceUrl ?? null,
          selling_points: (product.sellingPoints ?? []).map((text) => ({
            text,
            claim_type: 'selling_point',
            evidence_refs: []
          }))
        })
      }
    )
  }

  async getProduct(projectId: string): Promise<TrendlumeProduct | null> {
    try {
      return await this.request<TrendlumeProduct>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/product`
      )
    } catch (error) {
      if (error instanceof TrendlumeApiError && error.status === 404) return null
      throw error
    }
  }

  async listRecipes(mode: TrendlumeMode): Promise<Array<Record<string, unknown>>> {
    return this.request<Array<Record<string, unknown>>>(
      `/api/v1/tasks/recipes?mode=${encodeURIComponent(mode)}`
    )
  }

  async listVoices(providerId?: string): Promise<TrendlumeVoice[]> {
    const params = new URLSearchParams({ active: 'true' })
    if (providerId?.trim()) params.set('provider_id', providerId.trim())
    return this.request<TrendlumeVoice[]>(
      `/api/v1/providers/voices?${params.toString()}`,
      {},
      20_000
    )
  }

  async createTask(
    projectId: string,
    input: CreateTrendlumeVideoInput
  ): Promise<TrendlumeTask> {
    const recipeId = input.recipeId?.trim() || DEFAULT_RECIPES[input.mode]
    const generationSettings: Record<string, unknown> = {
      recipe_id: recipeId
    }
    if (input.contentMode?.trim()) {
      generationSettings.content_mode = input.contentMode.trim()
    }
    const stylePreset = input.stylePreset?.trim()
    if (stylePreset) generationSettings.style_preset = stylePreset
    const promptPrefix = input.promptPrefix?.trim()
    if (promptPrefix) generationSettings.prompt_prefix = promptPrefix
    const providerSettings: Array<
      [keyof CreateTrendlumeVideoInput, string]
    > = [
      ['llmProviderId', 'llm_provider_id'],
      ['searchProviderId', 'search_provider_id'],
      ['ttsProviderId', 'tts_provider_id'],
      ['imageProviderId', 'image_provider_id'],
      ['videoProviderId', 'video_provider_id'],
      ['materialProviderId', 'material_provider_id'],
      ['imageWorkflowId', 'image_workflow_id'],
      ['videoWorkflowId', 'video_workflow_id']
    ]
    for (const [inputKey, settingKey] of providerSettings) {
      const value = input[inputKey]
      if (typeof value === 'string' && value.trim()) {
        generationSettings[settingKey] = value.trim()
      }
    }
    const voiceId = input.voiceId?.trim()
    if (voiceId) generationSettings.voice_id = voiceId
    if (
      typeof input.speed === 'number' &&
      Number.isFinite(input.speed) &&
      input.speed > 0
    ) {
      generationSettings.speed = Math.max(0.5, Math.min(2, input.speed))
    }
    const highlightColor = input.subtitleHighlightColor?.trim()
    if (highlightColor) {
      generationSettings.subtitle_highlight_color =
        highlightColor.toUpperCase()
    }
    if (input.subtitleHighlightKeywords) {
      generationSettings.subtitle_highlight_keywords =
        input.subtitleHighlightKeywords
          .map((keyword) => keyword.trim().slice(0, 40))
          .filter(Boolean)
          .slice(0, 20)
    }
    const detail =
      input.mode === 'knowledge'
        ? {
            type: 'knowledge',
            topic: input.topic,
            audience: input.audience ?? '',
            genre: input.genre ?? 'auto'
          }
        : input.mode === 'commerce'
          ? {
              type: 'commerce',
              creative_angle: input.creativeAngle?.trim() || 'direct',
              audience: input.audience ?? ''
            }
          : {
              type: 'drama',
              episode_number: Math.max(1, Math.floor(input.episodeNumber ?? 1)),
              synopsis: input.topic
            }
    return this.request<TrendlumeTask>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: input.title,
          description: input.description ?? input.topic,
          detail,
          generation_settings: generationSettings
        })
      }
    )
  }

  async getTask(id: string): Promise<TrendlumeTask> {
    return this.request<TrendlumeTask>(
      `/api/v1/tasks/${encodeURIComponent(id)}`
    )
  }

  async getReadiness(id: string): Promise<TrendlumeReadiness> {
    return this.request<TrendlumeReadiness>(
      `/api/v1/tasks/${encodeURIComponent(id)}/readiness`
    )
  }

  async approveTask(id: string): Promise<TrendlumeTask> {
    return this.request<TrendlumeTask>(
      `/api/v1/tasks/${encodeURIComponent(id)}/approve`,
      { method: 'POST' }
    )
  }

  async duplicateTask(
    id: string,
    generationSettings?: Record<string, unknown>
  ): Promise<TrendlumeTask> {
    return this.request<TrendlumeTask>(
      `/api/v1/tasks/${encodeURIComponent(id)}/duplicate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          generation_settings: generationSettings ?? {}
        })
      }
    )
  }

  async updateGenerationSettings(
    id: string,
    generationSettings: Record<string, unknown>
  ): Promise<TrendlumeTask> {
    return this.request<TrendlumeTask>(
      `/api/v1/tasks/${encodeURIComponent(id)}/generation-settings`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ generation_settings: generationSettings })
      }
    )
  }

  async resetSceneMedia(
    taskId: string,
    sceneId: string
  ): Promise<TrendlumeScene> {
    return this.request<TrendlumeScene>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/scenes/${encodeURIComponent(
        sceneId
      )}/reset-media`,
      { method: 'POST' }
    )
  }

  async startProduction(id: string): Promise<TrendlumeJob> {
    return this.request<TrendlumeJob>(
      `/api/v1/tasks/${encodeURIComponent(id)}/jobs`,
      { method: 'POST' }
    )
  }

  async getJob(id: string): Promise<TrendlumeJob> {
    return this.request<TrendlumeJob>(
      `/api/v1/workflow-jobs/${encodeURIComponent(id)}`
    )
  }

  async listTaskJobs(id: string): Promise<TrendlumeJob[]> {
    return this.request<TrendlumeJob[]>(
      `/api/v1/tasks/${encodeURIComponent(id)}/jobs`
    )
  }

  async retryScene(taskId: string, sceneId: string): Promise<TrendlumeJob> {
    return this.request<TrendlumeJob>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/scenes/${encodeURIComponent(
        sceneId
      )}/retry`,
      { method: 'POST' }
    )
  }

  async createVideo(input: CreateTrendlumeVideoInput): Promise<TrendlumeVideoSetup> {
    const project = await this.createProject(input)
    if (input.mode === 'commerce' && input.product?.title.trim()) {
      await this.saveProduct(project.id, input.product)
    }
    const task = await this.createTask(project.id, input)
    const [readiness, recipes] = await Promise.all([
      this.getReadiness(task.id),
      this.listRecipes(input.mode)
    ])
    return { project, task, readiness, recipes }
  }

  async downloadArtifact(
    artifactId: string,
    jobId: string,
    destination: string
  ): Promise<string> {
    await this.beforeRequest?.()
    const settings = this.getSettings()
    const baseUrl = normalizeTrendlumeBaseUrl(settings.baseUrl)
    let response: Response
    try {
      response = await this.fetchImpl(
        `${baseUrl}/api/v1/artifacts/${encodeURIComponent(
          artifactId
        )}/download?job_id=${encodeURIComponent(jobId)}`,
        { signal: AbortSignal.timeout(Math.max(10_000, settings.requestTimeoutMs * 8)) }
      )
    } catch (error) {
      throw new TrendlumeApiError(
        `无法连接 Trendlume：${describeFetchError(error)}`,
        0
      )
    }
    if (!response.ok || !response.body) {
      await this.throwResponseError(response)
    }
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length > MAX_ARTIFACT_BYTES) {
      throw new Error('Trendlume 成片超过 2GB，拒绝下载')
    }
    await mkdir(dirname(destination), { recursive: true })
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      createWriteStream(destination)
    )
    const info = await stat(destination)
    if (info.size <= 0) {
      await rm(destination, { force: true })
      throw new Error('Trendlume 返回了空成片文件')
    }
    if (info.size > MAX_ARTIFACT_BYTES) {
      await rm(destination, { force: true })
      throw new Error('Trendlume 成片超过 2GB，已删除下载文件')
    }
    return destination
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    timeoutOverride?: number
  ): Promise<T> {
    await this.beforeRequest?.()
    const settings = this.getSettings()
    const baseUrl = normalizeTrendlumeBaseUrl(settings.baseUrl)
    let response: Response
    try {
      response = await this.fetchImpl(`${baseUrl}${path}`, {
        ...init,
        signal: AbortSignal.timeout(
          timeoutOverride ?? Math.max(5_000, settings.requestTimeoutMs)
        )
      })
    } catch (error) {
      throw new TrendlumeApiError(
        `Trendlume 服务暂时不可达：${describeFetchError(error)}`,
        0
      )
    }
    if (!response.ok) await this.throwResponseError(response)
    const text = await response.text()
    if (!text.trim()) return {} as T
    let body: unknown
    try {
      body = JSON.parse(text) as unknown
    } catch {
      throw new TrendlumeApiError(
        `Trendlume 返回了无法解析的响应：${text.slice(0, 300)}`,
        response.status
      )
    }
    if (body && typeof body === 'object' && 'data' in body) {
      return (body as { data: T }).data
    }
    return body as T
  }

  private async throwResponseError(response: Response): Promise<never> {
    const text = await response.text().catch(() => '')
    let message = ''
    try {
      const body = JSON.parse(text) as {
        detail?: string | Array<{ msg?: string }>
        message?: string
        error?: { message?: string }
      }
      if (typeof body.detail === 'string') message = body.detail
      else if (Array.isArray(body.detail)) {
        message = body.detail
          .map((item) => item.msg)
          .filter(Boolean)
          .join('；')
      } else if (typeof body.error?.message === 'string') {
        message = body.error.message
      } else if (typeof body.message === 'string') {
        message = body.message
      }
    } catch {
      message = text.slice(0, 600)
    }
    throw new TrendlumeApiError(
      message.slice(0, 1_200) || `Trendlume 请求失败（HTTP ${response.status}）`,
      response.status
    )
  }
}

function describeFetchError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return '请求超时'
    }
    return error.message.slice(0, 400)
  }
  return String(error).slice(0, 400)
}

export function finalArtifactOf(job: TrendlumeJob): TrendlumeArtifact | null {
  return (
    job.artifacts?.find((artifact) => artifact.kind === 'final_video') ?? null
  )
}

export function artifactById(
  job: TrendlumeJob,
  artifactId: string
): TrendlumeArtifact | null {
  return job.artifacts?.find((artifact) => artifact.id === artifactId) ?? null
}
