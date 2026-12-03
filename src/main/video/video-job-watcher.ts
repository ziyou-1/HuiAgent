import { copyFile, link, mkdir, stat } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import type {
  ChatEvent,
  ChatMessage,
  MessagePart,
  VideoArtifactView,
  VideoJobStatus,
  VideoJobView
} from '@shared/contracts'
import type { HuiDatabase, VideoJobRecord } from '../db/database'
import { isTerminalVideoStatus } from '../db/database'
import type { CutClient } from './cut-client'
import { VideoServiceUnavailableError } from './cut-client'
import type { CutJob } from './cut-types'

export interface VideoJobNotification {
  title: string
  body: string
  sessionId: string
  outputPath: string | null
}

export interface VideoJobWatcherOptions {
  db: HuiDatabase
  client: CutClient
  fallbackWorkspace: string
  emit: (event: ChatEvent) => void
  notify: (notification: VideoJobNotification) => void
  pollIntervalMs?: number
}

function safeStatus(value: string): VideoJobStatus {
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

function safeFileTitle(value: string): string {
  const cleaned = [...value]
    .map((character) => (character.charCodeAt(0) < 32 ? ' ' : character))
    .join('')
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48)
  return cleaned || 'video'
}

function todayFolder(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export class VideoJobWatcher {
  private timer: NodeJS.Timeout | null = null
  private syncing = false

  constructor(private readonly options: VideoJobWatcherOptions) {}

  start(): void {
    if (this.timer) return
    const interval = this.options.pollIntervalMs ?? 4_000
    this.timer = setInterval(() => {
      void this.syncOnce()
    }, interval)
    this.timer.unref()
    void this.syncOnce()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async syncOnce(): Promise<void> {
    if (this.syncing) return
    this.syncing = true
    try {
      for (const tracked of this.options.db.listTerminalVideoJobsNeedingCompletion()) {
        try {
          await this.completeStoredTerminalJob(tracked)
        } catch {
          // Keep the job unnotified so the next tick can retry.
        }
      }
      for (const tracked of this.options.db.listActiveVideoJobs()) {
        await this.syncJob(tracked).catch(() => undefined)
      }
    } finally {
      this.syncing = false
    }
  }

  private async syncJob(tracked: VideoJobRecord): Promise<void> {
    let job: CutJob
    try {
      job = await this.options.client.getJob(tracked.autovideoJobId)
    } catch (error) {
      // A temporarily unreachable service must not turn an in-flight video job
      // into a failure. Keep the persisted state and retry on the next tick.
      if (error instanceof VideoServiceUnavailableError) return
      throw error
    }
    const status = safeStatus(job.status)
    if (!isTerminalVideoStatus(status)) {
      this.options.db.updateVideoJob(tracked.autovideoJobId, {
        status,
        progress: Math.max(0, Math.min(100, Number(job.progress ?? 0))),
        error: job.errorMessage ?? null,
        artifacts: job.artifacts ?? []
      })
      const running = this.options.db.getVideoJobByAutovideoId(tracked.autovideoJobId)
      if (running) this.updateToolView(running)
      return
    }

    const workspace = this.resolveWorkspace(tracked.sessionId)
    let artifacts: VideoArtifactView[] = job.artifacts ?? []
    let localOutputPath: string | null = null
    if (status === 'SUCCEEDED' && workspace) {
      const localized = await this.localizeArtifacts(job, tracked, workspace)
      artifacts = localized.artifacts
      localOutputPath = localized.localOutputPath
    }
    this.options.db.updateVideoJob(tracked.autovideoJobId, {
      status,
      progress: Math.max(0, Math.min(100, Number(job.progress ?? 0))),
      error: job.errorMessage ?? null,
      artifacts,
      localOutputPath,
      finishedAt: job.finishedAt ?? new Date().toISOString()
    })
    const updated = this.options.db.getVideoJobByAutovideoId(tracked.autovideoJobId)
    if (!updated) return
    this.updateToolView(updated)
    this.completeTerminalJob(updated)
  }

  private async completeStoredTerminalJob(tracked: VideoJobRecord): Promise<void> {
    let job = tracked
    if (tracked.status === 'SUCCEEDED' && !tracked.localOutputPath) {
      const workspace = this.resolveWorkspace(tracked.sessionId)
      if (workspace) {
        const localized = await this.localizeArtifacts(
          {
            id: tracked.autovideoJobId,
            title: tracked.title,
            status: tracked.status,
            progress: tracked.progress,
            createdAt: tracked.createdAt,
            updatedAt: tracked.updatedAt,
            finishedAt: tracked.finishedAt,
            artifacts: tracked.artifacts
          },
          tracked,
          workspace
        )
        job = this.options.db.updateVideoJob(tracked.autovideoJobId, {
          artifacts: localized.artifacts,
          localOutputPath: localized.localOutputPath
        })
      }
    }
    this.updateToolView(job)
    this.completeTerminalJob(job)
  }

  private completeTerminalJob(job: VideoJobRecord): void {
    if (!this.options.db.hasVideoResultMessage(job.sessionId, job.autovideoJobId)) {
      const message = this.appendResultMessage(job)
      this.emitMessageAppended(job, this.options.db.getSession(job.sessionId), message)
    }
    if (!job.notified) {
      this.options.notify({
        title:
          job.status === 'SUCCEEDED'
            ? 'HuiAgent 视频已完成'
            : 'HuiAgent 视频任务已结束',
        body:
          job.status === 'SUCCEEDED'
            ? `「${job.title || job.autovideoJobId}」成片已保存${job.localOutputPath ? `：${job.localOutputPath}` : ''}`
            : `「${job.title || job.autovideoJobId}」${job.status}${
                job.error ? `：${job.error}` : ''
              }`,
        sessionId: job.sessionId,
        outputPath: job.localOutputPath
      })
    }
    this.options.db.updateVideoJob(job.autovideoJobId, { notified: true })
  }

  private appendResultMessage(job: VideoJobRecord): ChatMessage {
    const view = this.toView(job)
    const success = job.status === 'SUCCEEDED'
    const text = success
      ? `视频任务「${job.title || job.autovideoJobId}」已完成。${
          job.localOutputPath ? `成片已保存到 ${job.localOutputPath}` : '成片已生成。'
        }`
      : `视频任务「${job.title || job.autovideoJobId}」已结束：${job.status}${
          job.error ? `。${job.error}` : ''
        }`
    const parts: MessagePart[] = [
      { type: 'text', text },
      {
        type: 'tool',
        toolCallId: `video-result-${job.autovideoJobId}`,
        toolName: 'cut_query_job',
        displayName: success ? '视频已生成' : '视频任务结束',
        source: 'video',
        risk: 'read',
        input: { jobId: job.autovideoJobId },
        summary: job.title || job.autovideoJobId,
        status: success ? 'completed' : 'error',
        output: text,
        error: success ? undefined : job.error ?? job.status,
        videoJob: view
      }
    ]
    return this.options.db.addMessage(job.sessionId, 'assistant', parts)
  }

  private async localizeArtifacts(
    job: CutJob,
    tracked: VideoJobRecord,
    workspace: string
  ): Promise<{ artifacts: VideoArtifactView[]; localOutputPath: string | null }> {
    const directory = join(workspace, 'outputs', todayFolder())
    await mkdir(directory, { recursive: true })
    const baseTitle = safeFileTitle(job.title || tracked.title)
    const localized: VideoArtifactView[] = []
    let localOutputPath: string | null = null
    for (const artifact of job.artifacts ?? []) {
      const extension = extname(artifact.storageKey || '') || '.mp4'
      const suffix = artifact.variant && artifact.variant !== 'final' ? `-${artifact.variant}` : ''
      const destination = join(
        directory,
        `${baseTitle}-${job.id.slice(-8)}${suffix}${extension}`
      )
      try {
        const sourceInfo = artifact.localPath
          ? await stat(artifact.localPath).catch(() => null)
          : null
        if (sourceInfo?.isFile()) {
          if (resolve(artifact.localPath) !== resolve(destination)) {
            await link(artifact.localPath, destination).catch(async () => {
              await copyFile(artifact.localPath, destination)
            })
          }
        } else {
          await this.options.client.downloadArtifact(job.id, artifact.variant, destination)
        }
        localized.push({ ...artifact, localPath: destination })
        if (!localOutputPath || artifact.variant === 'final') localOutputPath = destination
      } catch {
        localized.push(artifact)
      }
    }
    if (!localOutputPath && localized.length > 0) {
      localOutputPath = localized.find((item) => item.localPath)?.localPath ?? null
    }
    return { artifacts: localized, localOutputPath }
  }

  private emitMessageAppended(
    job: VideoJobRecord,
    session: ReturnType<HuiDatabase['getSession']>,
    message: ChatMessage
  ): void {
    const rootSessionId = this.rootSessionId(job.sessionId)
    const profile = session?.agentProfileId
      ? this.options.db.getAgentProfile(session.agentProfileId)
      : null
    const runId = `video-${job.autovideoJobId}`
    this.options.emit({
      type: 'message-appended',
      message,
      runId,
      rootRunId: `video-root-${job.autovideoJobId}`,
      sessionId: job.sessionId,
      rootSessionId,
      parentRunId: null,
      agentProfileId: session?.agentProfileId ?? null,
      agentName: profile?.name ?? 'CutAgent'
    })
  }

  private updateToolView(job: VideoJobRecord): void {
    const messages = this.options.db.getRecentMessages(job.sessionId, 200)
    const message = messages
      .reverse()
      .find((item) =>
        item.parts.some(
          (part) =>
            part.type === 'tool' &&
            part.videoJob?.autovideoJobId === job.autovideoJobId
        )
      )
    if (!message) return
    for (const part of message.parts) {
      if (
        part.type === 'tool' &&
        part.videoJob?.autovideoJobId === job.autovideoJobId
      ) {
        part.videoJob = this.toView(job)
      }
    }
    this.options.db.updateMessage(message)
    const session = this.options.db.getSession(job.sessionId)
    const profile = session?.agentProfileId
      ? this.options.db.getAgentProfile(session.agentProfileId)
      : null
    const runId = `video-${job.autovideoJobId}`
    this.options.emit({
      type: 'message-update',
      message: structuredClone(message),
      runId,
      rootRunId: `video-root-${job.autovideoJobId}`,
      sessionId: job.sessionId,
      rootSessionId: this.rootSessionId(job.sessionId),
      parentRunId: null,
      agentProfileId: session?.agentProfileId ?? null,
      agentName: profile?.name ?? 'CutAgent'
    })
  }

  private resolveWorkspace(sessionId: string): string {
    const session = this.options.db.getSession(sessionId)
    if (session?.agentProfileId) {
      const profile = this.options.db.getAgentProfile(session.agentProfileId)
      if (profile?.workspacePath) return profile.workspacePath
    }
    if (session?.workspacePath) return session.workspacePath
    return this.options.db.getSettings().workspacePath ?? this.options.fallbackWorkspace
  }

  private rootSessionId(sessionId: string): string {
    let current = this.options.db.getSession(sessionId)
    const seen = new Set<string>()
    while (current?.parentSessionId && !seen.has(current.id)) {
      seen.add(current.id)
      const parent = this.options.db.getSession(current.parentSessionId)
      if (!parent) break
      current = parent
    }
    return current?.id ?? sessionId
  }

  private toView(job: VideoJobRecord): VideoJobView {
    return {
      id: job.id,
      autovideoJobId: job.autovideoJobId,
      sessionId: job.sessionId,
      toolCallId: job.toolCallId,
      title: job.title,
      status: job.status,
      progress: job.progress,
      error: job.error,
      artifacts: job.artifacts,
      localOutputPath: job.localOutputPath,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      finishedAt: job.finishedAt
    }
  }
}
