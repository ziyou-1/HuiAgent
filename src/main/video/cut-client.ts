import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type {
  CutAsset,
  CutEvaluation,
  CutHealth,
  CutJob,
  CutPlan,
  CutPlanExecution,
  CutSpeechCatalog,
  CutWorkflowCatalog,
  CutWorkflowOption
} from './cut-types'
import type { VideoServiceManager } from './video-service-manager'

export class VideoServiceUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VideoServiceUnavailableError'
  }
}

const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024

export class CutClient {
  constructor(private readonly manager: VideoServiceManager) {}  async health(): Promise<CutHealth> {
    const health = await this.request<CutHealth>('/api/v1/cut/health')
    if (health.cutApiVersion !== 1) {
      throw new VideoServiceUnavailableError(
        `Autovideo Cut Bridge 版本 ${health.cutApiVersion} 与 HuiAgent 所需的 v1 不兼容，请升级 Autovideo`
      )
    }
    return health
  }

  async createPlan(input: Record<string, unknown>): Promise<CutPlan> {
    const body = await this.request<{ plan: CutPlan }>('/api/v1/cut/plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input)
    })
    return body.plan
  }

  async getPlan(id: string): Promise<CutPlan> {
    const body = await this.request<{ plan: CutPlan }>(
      `/api/v1/cut/plans/${encodeURIComponent(id)}`
    )
    return body.plan
  }

  async executePlan(id: string, approvedBy?: string): Promise<CutPlanExecution> {
    return this.request<CutPlanExecution>(
      `/api/v1/cut/plans/${encodeURIComponent(id)}/execute`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(approvedBy ? { approvedBy } : {})
      },
      120_000
    )
  }

  async getJob(id: string): Promise<CutJob> {
    const body = await this.request<{ job: CutJob }>(
      `/api/v1/cut/jobs/${encodeURIComponent(id)}`
    )
    return body.job
  }

  async listJobs(
    limit = 20,
    status?: string
  ): Promise<CutJob[]> {
    const query = new URLSearchParams({ limit: String(limit) })
    if (status) query.set('status', status)
    const body = await this.request<{ items: CutJob[] }>(
      `/api/v1/cut/jobs?${query.toString()}`
    )
    return body.items
  }

  async evaluate(id: string): Promise<CutEvaluation> {
    return this.request<CutEvaluation>(
      `/api/v1/cut/jobs/${encodeURIComponent(id)}/evaluate`,
      { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } },
      180_000
    )
  }

  async cancel(id: string): Promise<CutJob> {
    const body = await this.request<{ job: CutJob }>(
      `/api/v1/cut/jobs/${encodeURIComponent(id)}/cancel`,
      { method: 'POST' }
    )
    return body.job
  }

  async listAssets(input: {
    q?: string
    kind?: 'image' | 'video' | 'audio' | 'subtitle'
    page?: number
    pageSize?: number
  }): Promise<{ items: CutAsset[]; total: number; page: number; pageSize: number }> {
    const query = new URLSearchParams()
    query.set('q', input.q ?? '')
    if (input.kind) query.set('kind', input.kind)
    query.set('page', String(input.page ?? 1))
    query.set('pageSize', String(input.pageSize ?? 30))
    return this.request(`/api/v1/library/assets?${query.toString()}`)
  }

  async listVoices(): Promise<CutSpeechCatalog> {
    return this.request('/api/v1/cut/voices', {}, 20_000)
  }

  /**
   * Autovideo 已导入的 ComfyUI 工作流。
   * workflow-options 是轻量接口；老版本 Autovideo 没有它时退回完整工作流列表。
   */
  async listWorkflows(): Promise<CutWorkflowCatalog> {
    const light = await this.request<{
      items?: CutWorkflowOption[]
      defaults?: { videoWorkflowId?: string }
    }>('/api/v1/comfy/workflow-options', {}, 20_000).catch(async () => {
      const [full, settings] = await Promise.all([
        this.request<{ items?: Array<CutWorkflowOption & { graph?: unknown }> }>(
          '/api/v1/comfy/workflows',
          {},
          20_000
        ),
        this.request<{ settings?: { videoWorkflowId?: string } }>(
          '/api/v1/comfy/settings',
          {},
          20_000
        )
      ])
      return {
        items: (full.items ?? []).map((item) => ({
          id: item.id,
          name: item.name,
          capability: item.capability,
          model: item.model || primaryModelOf(item.graph)
        })),
        defaults: { videoWorkflowId: settings.settings?.videoWorkflowId ?? '' }
      }
    })
    return {
      label: 'Autovideo · Mac ComfyUI',
      workflows: (light.items ?? []).filter(
        (item): item is CutWorkflowOption =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          (item.capability === 'image' || item.capability === 'video')
      ),
      defaultVideoWorkflowId: light.defaults?.videoWorkflowId ?? ''
    }
  }

  async downloadAssetSheet(
    storageKey: string,
    frames: number,
    destination: string
  ): Promise<{
    path: string
    name: string
    durationMs: number | null
    width: number | null
    height: number | null
  }> {
    const baseUrl = await this.ensureBaseUrl()
    const token = this.manager.getBridgeToken()
    this.manager.touch()
    const query = new URLSearchParams({
      key: storageKey,
      frames: String(frames)
    })
    let response: Response
    try {
      response = await fetch(
        `${baseUrl}/api/v1/cut/assets/sheet?${query.toString()}`,
        {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(60_000)
        }
      )
    } catch (error) {
      throw new VideoServiceUnavailableError(
        `无法连接视频服务：${error instanceof Error ? error.message : String(error)}`
      )
    }
    if (!response.ok || !response.body) {
      await this.parseResponse(response)
      throw new VideoServiceUnavailableError('素材联系表下载失败')
    }
    await mkdir(dirname(destination), { recursive: true })
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      createWriteStream(destination)
    )
    const numberHeader = (name: string): number | null => {
      const value = Number(response.headers.get(name))
      return Number.isFinite(value) ? value : null
    }
    const encodedName = response.headers.get('x-cut-asset-name')
    return {
      path: destination,
      name: encodedName ? decodeURIComponent(encodedName) : storageKey.split('/').at(-1) ?? storageKey,
      durationMs: numberHeader('x-cut-duration-ms'),
      width: numberHeader('x-cut-width'),
      height: numberHeader('x-cut-height')
    }
  }

  async uploadAsset(filePath: string, name: string): Promise<CutAsset> {
    const info = await stat(filePath)
    if (!info.isFile()) throw new Error(`不是文件：${filePath}`)
    if (info.size > MAX_UPLOAD_BYTES) throw new Error(`文件超过 1GB 上传上限：${name}`)
    if (info.size === 0) throw new Error(`文件为空：${name}`)

    const baseUrl = await this.ensureBaseUrl()
    const token = this.manager.getBridgeToken()
    this.manager.touch()
    const stream = createReadStream(filePath)
    const init = {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/octet-stream'
      },
      body: stream as unknown as never,
      duplex: 'half',
      signal: AbortSignal.timeout(30 * 60_000)
    } as RequestInit
    let response: Response
    try {
      response = await fetch(
        `${baseUrl}/api/v1/cut/assets?name=${encodeURIComponent(name)}`,
        init
      )
    } catch (error) {
      stream.destroy()
      throw new VideoServiceUnavailableError(
        `无法上传素材到 Autovideo：${error instanceof Error ? error.message : String(error)}`
      )
    }
    const body = await this.parseResponse<{ asset: CutAsset }>(response)
    return body.asset
  }

  async downloadPreview(previewId: string, destination: string): Promise<string> {
    return this.download(
      `/api/v1/cut/previews/${encodeURIComponent(previewId)}/video`,
      destination
    )
  }

  async downloadArtifact(
    jobId: string,
    variant: string,
    destination: string
  ): Promise<string> {
    return this.download(
      `/api/v1/cut/jobs/${encodeURIComponent(jobId)}/artifact/${encodeURIComponent(variant)}`,
      destination
    )
  }

  private async download(path: string, destination: string): Promise<string> {
    const baseUrl = await this.ensureBaseUrl()
    const token = this.manager.getBridgeToken()
    this.manager.touch()
    let response: Response
    try {
      response = await fetch(`${baseUrl}${path}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10 * 60_000)
      })
    } catch (error) {
      throw new VideoServiceUnavailableError(
        `无法连接视频服务：${error instanceof Error ? error.message : String(error)}`
      )
    }
    if (!response.ok || !response.body) {
      await this.parseResponse(response)
      throw new VideoServiceUnavailableError('视频文件下载失败')
    }
    await mkdir(dirname(destination), { recursive: true })
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      createWriteStream(destination)
    )
    return destination
  }

  private async ensureBaseUrl(): Promise<string> {
    await this.manager.ensureStarted()
    return this.manager.bridgeBaseUrl
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    timeoutMs = 60_000
  ): Promise<T> {
    const baseUrl = await this.ensureBaseUrl()
    const token = this.manager.getBridgeToken()
    this.manager.touch()
    let response: Response
    try {
      response = await fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.headers ?? {})
        },
        signal: AbortSignal.timeout(timeoutMs)
      })
    } catch (error) {
      throw new VideoServiceUnavailableError(
        `视频服务暂时不可达：${error instanceof Error ? error.message : String(error)}`
      )
    }
    return this.parseResponse<T>(response)
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const text = await response.text()
    let body: unknown
    try {
      body = text ? (JSON.parse(text) as unknown) : {}
    } catch {
      body = { message: text.slice(0, 500) }
    }
    if (response.ok) return body as T
    const record = body as {
      error?: { message?: string; details?: unknown }
      message?: string
      details?: unknown
    }
    const baseMessage =
      record.error?.message ??
      record.message ??
      `视频服务请求失败（HTTP ${response.status}）`
    const details = this.describeDetails(record.error?.details ?? record.details)
    const message = details ? `${baseMessage}：${details}` : baseMessage
    if (
      response.status === 401 ||
      response.status === 403 ||
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504
    ) {
      throw new VideoServiceUnavailableError(message)
    }
    throw new Error(message)
  }

  private describeDetails(details: unknown): string {
    if (!details) return ''
    if (Array.isArray(details)) {
      const items = details
        .map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return String(item)
          }
          const record = item as Record<string, unknown>
          const field =
            typeof record.field === 'string' ? record.field : ''
          const message =
            typeof record.message === 'string' ? record.message : ''
          return [field, message].filter(Boolean).join('：')
        })
        .filter(Boolean)
      if (items.length > 0) return items.slice(0, 8).join('；')
    }
    if (typeof details === 'object') {
      try {
        return JSON.stringify(details).slice(0, 1_500)
      } catch {
        return ''
      }
    }
    return String(details).slice(0, 1_500)
  }
}

/** 从 API 工作流图里取主模型文件名，供老版本 Autovideo 的完整列表兜底。 */
function primaryModelOf(graph: unknown): string {
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return ''
  for (const node of Object.values(graph as Record<string, unknown>)) {
    const record = node as
      | { class_type?: unknown; inputs?: Record<string, unknown> }
      | null
    if (!record) continue
    if (
      !['UNETLoader', 'CheckpointLoaderSimple', 'CheckpointLoader'].includes(
        String(record.class_type)
      )
    ) {
      continue
    }
    for (const key of ['unet_name', 'ckpt_name']) {
      const value = record.inputs?.[key]
      if (typeof value === 'string' && value) return value
    }
  }
  return ''
}
