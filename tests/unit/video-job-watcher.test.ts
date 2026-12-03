import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  ChatEvent,
  VideoArtifactView,
  VideoJobView
} from '@shared/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HuiDatabase } from '../../src/main/db/database'
import type { CutClient } from '../../src/main/video/cut-client'
import { VideoServiceUnavailableError } from '../../src/main/video/cut-client'
import type { CutJob } from '../../src/main/video/cut-types'
import {
  VideoJobWatcher,
  type VideoJobNotification
} from '../../src/main/video/video-job-watcher'

const databases: HuiDatabase[] = []
const temporaryDirectories: string[] = []

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close()
  while (temporaryDirectories.length > 0) {
    await rm(temporaryDirectories.pop()!, { recursive: true, force: true })
  }
})

function artifact(localPath: string): VideoArtifactView {
  return {
    id: 'artifact-1',
    variant: 'final',
    storageKey: 'renders/final.mp4',
    url: '',
    localPath,
    durationMs: 1_000,
    bytes: 12,
    width: 1920,
    height: 1080
  }
}

function cutJob(
  status: CutJob['status'],
  artifacts: VideoArtifactView[]
): CutJob {
  const now = new Date().toISOString()
  return {
    id: 'job-12345678',
    title: '产品演示',
    status,
    progress: status === 'SUCCEEDED' ? 100 : 40,
    createdAt: now,
    updatedAt: now,
    finishedAt:
      status === 'SUCCEEDED' || status === 'FAILED' ? now : null,
    errorMessage: status === 'FAILED' ? 'render failed' : null,
    artifacts
  }
}

function submitCard(videoJob: VideoJobView) {
  return {
    type: 'tool' as const,
    toolCallId: 'submit-call-1',
    toolName: 'cut_execute_plan',
    displayName: '执行视频计划',
    source: 'video' as const,
    risk: 'execute' as const,
    input: { planId: 'plan-1' },
    status: 'completed' as const,
    videoJob
  }
}

async function workspaceFixture(): Promise<{
  db: HuiDatabase
  workspace: string
  sourcePath: string
  sessionId: string
}> {
  const db = new HuiDatabase(':memory:')
  databases.push(db)
  const workspace = await mkdtemp(join(tmpdir(), 'huiagent-video-'))
  temporaryDirectories.push(workspace)
  const sourcePath = join(workspace, 'final.mp4')
  await writeFile(sourcePath, 'video-bytes')
  const session = db.createSession('视频任务', null, workspace)
  return { db, workspace, sourcePath, sessionId: session.id }
}

describe('VideoJobWatcher', () => {
  it('localizes a successful artifact, appends one result card and notifies once', async () => {
    const { db, workspace, sourcePath, sessionId } = await workspaceFixture()
    const running = db.saveVideoJob({
      autovideoJobId: 'job-12345678',
      sessionId,
      toolCallId: 'submit-call-1',
      title: '产品演示',
      status: 'RUNNING',
      progress: 40,
      artifacts: [artifact(sourcePath)]
    })
    db.addMessage(sessionId, 'assistant', [
      submitCard({
        id: running.id,
        autovideoJobId: running.autovideoJobId,
        sessionId,
        toolCallId: running.toolCallId,
        title: running.title,
        status: running.status,
        progress: running.progress,
        error: running.error,
        artifacts: running.artifacts,
        localOutputPath: running.localOutputPath,
        createdAt: running.createdAt,
        updatedAt: running.updatedAt,
        finishedAt: running.finishedAt
      })
    ])

    const getJob = vi.fn(async () =>
      cutJob('SUCCEEDED', [artifact(sourcePath)])
    )
    const events: ChatEvent[] = []
    const notifications: VideoJobNotification[] = []
    const watcher = new VideoJobWatcher({
      db,
      client: { getJob } as unknown as CutClient,
      fallbackWorkspace: workspace,
      emit: (event) => events.push(event),
      notify: (notification) => notifications.push(notification)
    })

    await watcher.syncOnce()

    const saved = db.getVideoJobByAutovideoId('job-12345678')!
    expect(saved.status).toBe('SUCCEEDED')
    expect(saved.notified).toBe(true)
    expect(saved.localOutputPath).toContain(join(workspace, 'outputs'))
    expect((await stat(saved.localOutputPath!)).isFile()).toBe(true)
    expect(await readFile(saved.localOutputPath!, 'utf8')).toBe('video-bytes')
    expect(
      events.filter((event) => event.type === 'message-appended')
    ).toHaveLength(1)
    expect(notifications).toHaveLength(1)
    expect(notifications[0]).toMatchObject({
      sessionId,
      outputPath: saved.localOutputPath
    })
    expect(
      db
        .getMessages(sessionId)
        .flatMap((message) => message.parts)
        .filter(
          (part) =>
            part.type === 'tool' &&
            part.toolCallId === 'video-result-job-12345678'
        )
    ).toHaveLength(1)

    await watcher.syncOnce()
    expect(notifications).toHaveLength(1)
    expect(
      events.filter((event) => event.type === 'message-appended')
    ).toHaveLength(1)
    expect(getJob).toHaveBeenCalledTimes(1)
  })

  it('keeps an in-flight job unchanged while the service is unavailable', async () => {
    const { db, workspace, sessionId } = await workspaceFixture()
    db.saveVideoJob({
      autovideoJobId: 'job-offline',
      sessionId,
      title: '离线任务',
      status: 'RUNNING',
      progress: 35,
      artifacts: []
    })
    const events: ChatEvent[] = []
    const notifications: VideoJobNotification[] = []
    const watcher = new VideoJobWatcher({
      db,
      client: {
        getJob: vi.fn(async () => {
          throw new VideoServiceUnavailableError('offline')
        })
      } as unknown as CutClient,
      fallbackWorkspace: workspace,
      emit: (event) => events.push(event),
      notify: (notification) => notifications.push(notification)
    })

    await watcher.syncOnce()

    const saved = db.getVideoJobByAutovideoId('job-offline')!
    expect(saved.status).toBe('RUNNING')
    expect(saved.notified).toBe(false)
    expect(events).toHaveLength(0)
    expect(notifications).toHaveLength(0)
  })

  it('reconciles a persisted terminal job after restart without the service', async () => {
    const { db, workspace, sourcePath, sessionId } = await workspaceFixture()
    db.saveVideoJob({
      autovideoJobId: 'job-restart',
      sessionId,
      title: '重启后补发',
      status: 'SUCCEEDED',
      progress: 100,
      artifacts: [artifact(sourcePath)],
      finishedAt: '2026-12-03T08:00:00.000Z'
    })
    const getJob = vi.fn(async () => {
      throw new Error('reconciliation must not require the video service')
    })
    const events: ChatEvent[] = []
    const notifications: VideoJobNotification[] = []
    const watcher = new VideoJobWatcher({
      db,
      client: { getJob } as unknown as CutClient,
      fallbackWorkspace: workspace,
      emit: (event) => events.push(event),
      notify: (notification) => notifications.push(notification)
    })

    await watcher.syncOnce()

    expect(getJob).not.toHaveBeenCalled()
    expect(
      events.filter((event) => event.type === 'message-appended')
    ).toHaveLength(1)
    expect(notifications).toHaveLength(1)
    const saved = db.getVideoJobByAutovideoId('job-restart')!
    expect(saved.notified).toBe(true)
    expect(saved.localOutputPath).toContain(join(workspace, 'outputs'))
    expect((await stat(saved.localOutputPath!)).isFile()).toBe(true)
  })
})
