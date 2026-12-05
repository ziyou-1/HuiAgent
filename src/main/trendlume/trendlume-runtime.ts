import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  TrendlumeGenerationCatalog,
  TrendlumeGenerationProfile,
  TrendlumeProviderOption,
  TrendlumeSessionTask,
  TrendlumeSettings,
  TrendlumeStatus,
  TrendlumeVoiceOption,
  TrendlumeWorkflowOption
} from '@shared/contracts'
import { createDefaultTrendlumeGenerationProfile } from '@shared/contracts'
import type { HuiDatabase, TrendlumeTaskRecord } from '../db/database'
import type { ToolSpec } from '../tools/types'
import { TrendlumeClient } from './trendlume-client'
import {
  TrendlumeServiceManager,
  type TrendlumeServiceStatus
} from './trendlume-service-manager'
import { TrendlumeSettingsService } from './trendlume-settings'
import { getTrendlumeTools } from './trendlume-tools'
import type { TrendlumeTask } from './trendlume-types'
import { VIDEO_CREATOR_AGENT_NAME } from './tool-keys'

export interface TrendlumeRuntimeOptions {
  db: HuiDatabase
  artifactsDir: string
  dataDir?: string
}

export class TrendlumeRuntime {
  readonly settingsService: TrendlumeSettingsService
  readonly services: TrendlumeServiceManager
  readonly client: TrendlumeClient
  readonly reviewDir: string
  private readonly db: HuiDatabase
  private readonly discoveredSessions = new Set<string>()

  constructor(options: TrendlumeRuntimeOptions) {
    this.db = options.db
    this.settingsService = new TrendlumeSettingsService(
      options.db,
      options.artifactsDir
    )
    this.services = new TrendlumeServiceManager(
      () => this.settingsService.get(),
      options.dataDir ?? options.artifactsDir
    )
    this.client = new TrendlumeClient(
      () => this.settingsService.get(),
      fetch,
      () => this.services.ensureBackend()
    )
    this.reviewDir = join(options.artifactsDir, 'trendlume-reviews')
  }

  async initialize(): Promise<void> {
    await mkdir(this.reviewDir, { recursive: true })
    await this.settingsService.ensureOutputWorkspace()
  }

  async ensureServices(
    options: { waitForFrontend?: boolean } = {}
  ): Promise<TrendlumeServiceStatus> {
    return this.services.ensureAll(options)
  }

  dispose(): void {
    this.services.dispose()
  }

  getSettings(): TrendlumeSettings {
    return this.settingsService.get()
  }

  saveSettings(settings: TrendlumeSettings): Promise<TrendlumeSettings> {
    return this.settingsService.save(settings)
  }

  async test(): Promise<TrendlumeStatus> {
    const settings = this.getSettings()
    try {
      const health = await this.client.health()
      return {
        ready: true,
        baseUrl: settings.baseUrl,
        app:
          typeof health.app === 'string'
            ? health.app
            : typeof health.name === 'string'
              ? health.name
              : 'Trendlume',
        version:
          typeof health.version === 'string' ? health.version : null,
        message: 'Trendlume API 可正常访问'
      }
    } catch (error) {
      return {
        ready: false,
        baseUrl: settings.baseUrl,
        app: null,
        version: null,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  }

  getTools(
    workspacePath: string | null,
    sessionId: string,
    profile:
      | TrendlumeGenerationProfile
      | null
      | (() => TrendlumeGenerationProfile | null) = null
  ): ToolSpec[] {
    return getTrendlumeTools({
      db: this.db,
      client: this.client,
      settings: () => this.getSettings(),
      profile,
      workspacePath,
      sessionId,
      reviewDir: this.reviewDir
    })
  }

  async listVoices(providerId?: string): Promise<TrendlumeVoiceOption[]> {
    return this.client.listVoices(providerId)
  }

  async getGenerationCatalog(): Promise<TrendlumeGenerationCatalog> {
    const [rawProviders, rawWorkflows] = await Promise.all([
      this.client.listProviders(),
      this.client.listWorkflows()
    ])
    const providers: TrendlumeProviderOption[] = rawProviders.map(
      (provider) => ({
        id: provider.id,
        providerType: provider.provider_type,
        providerName: provider.provider_name,
        displayName: provider.display_name,
        enabled: provider.enabled,
        isDefault: provider.is_default,
        defaultVoice:
          typeof provider.config?.default_voice === 'string'
            ? provider.config.default_voice
            : null,
        defaultWorkflow:
          typeof provider.config?.default_workflow === 'string'
            ? provider.config.default_workflow
            : null
      })
    )
    const workflows: TrendlumeWorkflowOption[] = rawWorkflows.map(
      (workflow) => ({
        id: workflow.id,
        name: workflow.name,
        type: workflow.type
      })
    )
    const enabled = providers.filter((provider) => provider.enabled)
    const pick = (type: string): TrendlumeProviderOption | null =>
      enabled.find(
        (provider) => provider.providerType === type && provider.isDefault
      ) ??
      enabled.find((provider) => provider.providerType === type) ??
      null
    const defaults = createDefaultTrendlumeGenerationProfile()
    defaults.llmProviderId = pick('llm')?.id ?? ''
    defaults.searchProviderId = pick('search')?.id ?? ''
    const tts = pick('tts')
    defaults.ttsProviderId = tts?.id ?? ''
    defaults.voiceId = tts?.defaultVoice ?? ''
    const image = pick('image')
    defaults.imageProviderId = image?.id ?? ''
    const video = pick('video')
    defaults.videoProviderId = video?.id ?? ''
    defaults.materialProviderId = pick('material')?.id ?? ''
    defaults.imageWorkflowId =
      image?.providerName === 'comfyui' ? (image.defaultWorkflow ?? '') : ''
    defaults.videoWorkflowId =
      video?.providerName === 'comfyui' ? (video.defaultWorkflow ?? '') : ''

    const labels: Record<string, string> = {
      llm: '脚本生成',
      search: '联网检索',
      tts: '旁白配音',
      image: '分镜生图',
      video: '动态视频',
      material: '在线素材'
    }
    const warnings = Object.entries(labels)
      .filter(([type]) => !pick(type))
      .map(([, label]) => `没有启用的${label} Provider`)
    return { providers, workflows, defaults, warnings }
  }

  async listSessionTasks(sessionId: string): Promise<TrendlumeSessionTask[]> {
    const session = this.db.getSession(sessionId)
    if (!session) throw new Error('会话不存在')
    const profile = session.agentProfileId
      ? this.db.getAgentProfile(session.agentProfileId)
      : null
    if (profile?.name !== VIDEO_CREATOR_AGENT_NAME) {
      throw new Error('只有 VideoCreatorAgent 会话可以查看视频任务')
    }

    if (!this.discoveredSessions.has(sessionId)) {
      this.discoveredSessions.add(sessionId)
      this.discoverTasksFromMessages(sessionId)
    }
    const records = this.db.listTrendlumeTasks(sessionId)

    const uiUrl = this.getSettings().uiUrl
    const tasks = await Promise.all(
      records.map(async (record) => {
        try {
          const [task, jobs] = await Promise.all([
            this.client.getTask(record.taskId),
            this.client.listTaskJobs(record.taskId).catch(() => [])
          ])
          const saved = this.db.saveTrendlumeTask({
            sessionId,
            projectId: task.project_id,
            taskId: task.id,
            title: task.title,
            mode:
              typeof task.detail.type === 'string'
                ? task.detail.type
                : record.mode,
            editorialStatus: task.editorial_status,
            productionStatus: task.production_status
          })
          const latestJob = [...jobs].sort(
            (left, right) =>
              Date.parse(right.updated_at || right.created_at) -
              Date.parse(left.updated_at || left.created_at)
          )[0]
          return this.toSessionTask(saved, latestJob ?? null, uiUrl)
        } catch {
          return this.toSessionTask(record, null, uiUrl)
        }
      })
    )
    return tasks
  }

  private toSessionTask(
    record: TrendlumeTaskRecord,
    latestJob: { status?: string; progress?: number } | null,
    uiUrl: string
  ): TrendlumeSessionTask {
    return {
      id: record.id,
      sessionId: record.sessionId,
      projectId: record.projectId,
      taskId: record.taskId,
      title: record.title,
      mode: record.mode,
      editorialStatus: record.editorialStatus,
      productionStatus: record.productionStatus,
      latestJobStatus:
        typeof latestJob?.status === 'string' ? latestJob.status : null,
      latestJobProgress:
        typeof latestJob?.progress === 'number' ? latestJob.progress : null,
      updatedAt: record.updatedAt,
      url: trendlumeTaskUrl(uiUrl, record.projectId, record.taskId)
    }
  }

  private discoverTasksFromMessages(sessionId: string): void {
    for (const message of this.db.getMessages(sessionId)) {
      for (const part of message.parts) {
        if (
          part.type !== 'tool' ||
          !part.toolName.startsWith('trendlume_') ||
          !part.output
        ) {
          continue
        }
        let payload: unknown
        try {
          payload = JSON.parse(part.output) as unknown
        } catch {
          continue
        }
        const task = trendlumeTaskFromPayload(payload)
        if (!task) continue
        this.db.saveTrendlumeTask({
          sessionId,
          projectId: task.project_id,
          taskId: task.id,
          title: task.title,
          mode:
            typeof task.detail.type === 'string' ? task.detail.type : '',
          editorialStatus: task.editorial_status,
          productionStatus: task.production_status
        })
      }
    }
  }
}

function trendlumeTaskFromPayload(payload: unknown): TrendlumeTask | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null
  }
  const task = (payload as Record<string, unknown>).task
  if (!task || typeof task !== 'object' || Array.isArray(task)) return null
  const candidate = task as Record<string, unknown>
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.project_id !== 'string' ||
    typeof candidate.title !== 'string'
  ) {
    return null
  }
  return candidate as unknown as TrendlumeTask
}

function trendlumeTaskUrl(
  uiUrl: string,
  projectId: string,
  taskId: string
): string {
  const url = new URL(uiUrl)
  const basePath = url.pathname.replace(/\/+$/, '')
  url.pathname = `${basePath}/projects/${encodeURIComponent(
    projectId
  )}/tasks/${encodeURIComponent(taskId)}`
  url.search = ''
  url.hash = ''
  return url.toString()
}
