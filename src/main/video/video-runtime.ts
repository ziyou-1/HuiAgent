import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChatEvent, CutOutputProfileSettings } from '@shared/contracts'
import type { AttachmentService } from '../attachments/attachment-service'
import type { HuiDatabase } from '../db/database'
import type { SecretStore } from '../security/secret-store'
import type { ToolSpec } from '../tools/types'
import { CutClient } from './cut-client'
import { getVideoTools } from './tools'
import { VideoJobWatcher, type VideoJobNotification } from './video-job-watcher'
import { VideoServiceManager } from './video-service-manager'

export interface VideoRuntimeOptions {
  db: HuiDatabase
  attachments: AttachmentService
  secrets: SecretStore
  dataDir: string
  artifactsDir: string
  emit: (event: ChatEvent) => void
  notify: (notification: VideoJobNotification) => void
  defaultProjectRoot?: string
}

export class VideoRuntime {
  readonly manager: VideoServiceManager
  readonly client: CutClient
  readonly watcher: VideoJobWatcher
  readonly previewDir: string
  readonly fallbackWorkspace: string

  constructor(private readonly options: VideoRuntimeOptions) {
    this.previewDir = join(options.artifactsDir, 'video-previews')
    this.fallbackWorkspace = join(options.artifactsDir, 'cutagent')
    this.manager = new VideoServiceManager(options.db, options.secrets, {
      dataDir: options.dataDir,
      defaultProjectRoot: options.defaultProjectRoot,
      countActiveJobs: () => options.db.countActiveVideoJobs()
    })
    this.client = new CutClient(this.manager)
    this.watcher = new VideoJobWatcher({
      db: options.db,
      client: this.client,
      fallbackWorkspace: this.fallbackWorkspace,
      emit: options.emit,
      notify: options.notify
    })
  }

  async initialize(): Promise<void> {
    await mkdir(this.previewDir, { recursive: true })
    await mkdir(this.fallbackWorkspace, { recursive: true })
    await this.manager.adoptExisting()
    this.watcher.start()
  }

  getTools(
    workspacePath: string | null,
    sessionId: string,
    outputProfileDefaults?: CutOutputProfileSettings | null
  ): ToolSpec[] {
    return getVideoTools({
      db: this.options.db,
      attachments: this.options.attachments,
      manager: this.manager,
      client: this.client,
      workspacePath,
      sessionId,
      previewDir: this.previewDir,
      outputProfileDefaults
    })
  }

  subscribe(listener: (status: ReturnType<VideoServiceManager['status']>) => void): () => void {
    return this.manager.subscribe(listener)
  }

  hasActiveJobs(): boolean {
    return this.options.db.countActiveVideoJobs() > 0
  }

  async close(): Promise<void> {
    this.watcher.stop()
    await this.manager.prepareQuit()
    this.manager.dispose()
  }
}
