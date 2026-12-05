import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  TrendlumeGenerationProfile,
  TrendlumeSettings
} from '../../src/shared/contracts'
import { createDefaultTrendlumeGenerationProfile } from '../../src/shared/contracts'
import { HuiDatabase } from '../../src/main/db/database'
import type {
  ArtifactCheckOptions,
  TechnicalCheckResult
} from '../../src/main/trendlume/trendlume-quality'
import {
  getTrendlumeTools,
  type TrendlumeToolClient
} from '../../src/main/trendlume/trendlume-tools'
import type {
  CreateTrendlumeVideoInput,
  TrendlumeArtifact,
  TrendlumeJob,
  TrendlumeProject,
  TrendlumeReadiness,
  TrendlumeTask
} from '../../src/main/trendlume/trendlume-types'

const databases: HuiDatabase[] = []
const directories: string[] = []

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close()
  while (directories.length > 0) {
    await rm(directories.pop()!, { recursive: true, force: true })
  }
})

interface Fixture {
  db: HuiDatabase
  workspace: string
  reviewDir: string
  sessionId: string
  settings: TrendlumeSettings
  project: TrendlumeProject
  task: TrendlumeTask
  readiness: TrendlumeReadiness
  job: TrendlumeJob
  artifact: TrendlumeArtifact
  client: TrendlumeToolClient
  createInputs: CreateTrendlumeVideoInput[]
}

async function fixture(): Promise<Fixture> {
  const directory = await mkdtemp(join(tmpdir(), 'huiagent-trendlume-tools-'))
  directories.push(directory)
  const workspace = join(directory, 'workspace')
  const reviewDir = join(directory, 'reviews')
  await mkdir(workspace, { recursive: true })
  await mkdir(reviewDir, { recursive: true })
  const db = new HuiDatabase(':memory:')
  databases.push(db)
  const sessionId = db.createSession('测试会话').id
  const project: TrendlumeProject = {
    id: 'project-1',
    name: '测试视频',
    description: '',
    mode: 'knowledge',
    status: 'completed',
    aspect_ratio: '9:16',
    default_production_settings: {},
    profile: {},
    created_at: '',
    updated_at: ''
  }
  const task: TrendlumeTask = {
    id: 'task-1',
    project_id: project.id,
    title: '测试视频',
    description: '来自测试的任务',
    editorial_status: 'approved',
    production_status: 'completed',
    generation_settings: { recipe_id: 'knowledge_quick' },
    publishing_settings: {},
    detail: {
      type: 'knowledge',
      topic: '测试主题',
      claims: [],
      sources: []
    },
    scenes: [
      {
        id: 'scene-1',
        task_id: 'task-1',
        sequence_index: 0,
        narration_text: '这是测试旁白。',
        visual_prompt: '测试画面',
        duration_seconds: 3,
        source_refs: [],
        claim_refs: []
      }
    ],
    created_at: '',
    updated_at: ''
  }
  const readiness: TrendlumeReadiness = {
    task_id: task.id,
    mode: 'knowledge',
    ready: true,
    checks: []
  }
  const videoBytes = Buffer.from('fake-video')
  const artifact: TrendlumeArtifact = {
    id: 'artifact-1',
    job_id: 'job-1',
    task_id: task.id,
    step_run_id: 'step-1',
    kind: 'final_video',
    relative_path: 'exports/video.mp4',
    size_bytes: videoBytes.length,
    sha256: createHash('sha256').update(videoBytes).digest('hex'),
    media_info: null,
    source: 'rendered',
    created_at: ''
  }
  const job: TrendlumeJob = {
    id: 'job-1',
    task_id: task.id,
    job_type: 'full_pipeline',
    status: 'completed',
    current_stage: 'export',
    progress: 100,
    result: { final_video_asset_id: artifact.asset_id ?? null },
    artifacts: [artifact],
    created_at: '',
    updated_at: ''
  }
  const createInputs: CreateTrendlumeVideoInput[] = []
  const client: TrendlumeToolClient = {
    health: async () => ({ app: 'Trendlume', version: '0.3.0' }),
    listProjects: async () => [project],
    listVoices: async () => [
      {
        id: 'Microsoft Kangkang',
        name: '康康 (普通话/沉稳男声)',
        gender: 'Male',
        language: 'Chinese',
        locale: 'zh-CN'
      }
    ],
    getProject: async () => project,
    getProduct: async () => null,
    getTask: async () => task,
    listTaskJobs: async () => [job],
    getReadiness: async () => readiness,
    approveTask: async () => task,
    duplicateTask: async () => task,
    updateGenerationSettings: async () => task,
    resetSceneMedia: async () => task.scenes![0]!,
    createVideo: async (input: CreateTrendlumeVideoInput) => {
      createInputs.push(input)
      return {
        project,
        task,
        readiness,
        recipes: []
      }
    },
    startProduction: async () => job,
    getJob: async () => job,
    retryScene: async () => job,
    downloadArtifact: async (_artifactId, _jobId, destination) => {
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, videoBytes)
      return destination
    }
  }
  return {
    db,
    workspace,
    reviewDir,
    sessionId,
    settings: {
      baseUrl: 'http://127.0.0.1:8000',
      uiUrl: 'http://127.0.0.1:3001',
      projectRoot: '',
      outputWorkspace: workspace,
      requestTimeoutMs: 5_000
    },
    project,
    task,
    readiness,
    job,
    artifact,
    client,
    createInputs
  }
}

function technical(
  status: 'passed' | 'failed' = 'passed'
): (options: ArtifactCheckOptions) => Promise<TechnicalCheckResult> {
  return async () => ({
    status,
    checks: [
      {
        key: 'mock',
        label: '模拟检查',
        status: status === 'passed' ? 'pass' : 'fail',
        message: status
      }
    ],
    probe: {
      durationSeconds: 10,
      width: 1080,
      height: 1920,
      hasVideo: true,
      hasAudio: true,
      videoCodec: 'h264',
      audioCodec: 'aac',
      formatName: 'mp4',
      sizeBytes: 10
    },
    attachments:
      status === 'passed'
        ? [1, 2, 3].map((index) => ({
            type: 'image' as const,
            mimeType: 'image/png' as const,
            data: Buffer.from(String(index)).toString('base64'),
            width: 1,
            height: 1
          }))
        : [],
    frameCount: status === 'passed' ? 3 : 0
  })
}

function toolsOf(
  current: Fixture,
  status: 'passed' | 'failed' = 'passed',
  profile: TrendlumeGenerationProfile | null = null
) {
  return getTrendlumeTools({
    db: current.db,
    client: current.client,
    settings: () => current.settings,
    workspacePath: current.workspace,
    sessionId: current.sessionId,
    reviewDir: current.reviewDir,
    profile,
    technicalCheck: technical(status),
    now: () => new Date('2026-12-04T00:00:00.000Z')
  })
}

function tool(
  current: Fixture,
  name: string,
  status: 'passed' | 'failed' = 'passed',
  profile: TrendlumeGenerationProfile | null = null
) {
  const found = toolsOf(current, status, profile).find(
    (item) => item.name === name
  )
  if (!found) throw new Error(`missing tool ${name}`)
  return found
}

async function runChecks(
  current: Fixture,
  technicalStatus: 'passed' | 'failed' = 'passed'
): Promise<void> {
  await tool(current, 'trendlume_check_artifact', technicalStatus).execute({
    taskId: current.task.id,
    jobId: current.job.id,
    artifactId: current.artifact.id
  })
  await tool(current, 'trendlume_check_compliance').execute({
    taskId: current.task.id,
    jobId: current.job.id,
    artifactId: current.artifact.id
  })
}

describe('Trendlume tools export gate', () => {
  it('records created Trendlume tasks against the current session only', async () => {
    const current = await fixture()
    await tool(current, 'trendlume_create_video').execute({
      mode: 'knowledge',
      title: '新的视频',
      topic: '测试主题',
      voiceId: 'Microsoft Kangkang',
      speed: 1.15
    })
    expect(current.createInputs[0]).toMatchObject({
      voiceId: 'Microsoft Kangkang',
      speed: 1.15
    })
    const tasks = current.db.listTrendlumeTasks(current.sessionId)
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({
      projectId: current.project.id,
      taskId: current.task.id,
      title: current.task.title
    })
    expect(
      current.db.listTrendlumeTasks(current.db.createSession('其他会话').id)
    ).toHaveLength(0)
  })

  it('passes subtitle keyword highlighting to Trendlume', async () => {
    const current = await fixture()
    const toolSpec = tool(current, 'trendlume_create_video')
    const properties = toolSpec.inputSchema.properties as Record<
      string,
      unknown
    >

    expect(properties).toHaveProperty('subtitleHighlightColor')
    expect(properties).toHaveProperty('subtitleHighlightKeywords')

    await toolSpec.execute({
      mode: 'knowledge',
      title: '关键词高亮视频',
      topic: '测试主题',
      subtitleHighlightColor: '#ffd84d',
      subtitleHighlightKeywords: ['AI', ' AI ', '增长', '']
    })

    expect(current.createInputs[0]).toMatchObject({
      subtitleHighlightColor: '#FFD84D',
      subtitleHighlightKeywords: ['AI', '增长']
    })
  })

  it('lists the active Trendlume TTS voices with exact ids', async () => {
    const current = await fixture()
    const result = await tool(current, 'trendlume_list_voices').execute({})
    const output = JSON.parse(
      typeof result === 'string' ? result : result.output
    ) as { voices: Array<{ id: string }> }
    expect(output.voices).toEqual([
      expect.objectContaining({ id: 'Microsoft Kangkang' })
    ])
  })

  it('applies the current conversation generation profile to new tasks', async () => {
    const current = await fixture()
    const profile: TrendlumeGenerationProfile = {
      ...createDefaultTrendlumeGenerationProfile(),
      aspectRatio: '16:9',
      contentMode: 'generated_video',
      stylePreset: 'cinematic_real',
      promptPrefix: '电影级冷暖对比',
      llmProviderId: 'prov_llm_deepseek',
      searchProviderId: 'prov_search_tavily',
      ttsProviderId: 'prov_tts_comfyui_cosyvoice',
      voiceId: 'kokoro_zf_xiaoxiao',
      speed: 1.2,
      imageProviderId: 'prov_image_comfyui',
      imageWorkflowId: 'image/image_flux.json',
      videoProviderId: 'prov_video_comfyui',
      videoWorkflowId: 'video/video_wan2.1_fusionx.json'
    }

    await tool(current, 'trendlume_create_video', 'passed', profile).execute({
      mode: 'knowledge',
      title: '使用对话配置的视频',
      topic: '测试主题'
    })

    expect(current.createInputs[0]).toMatchObject({
      aspectRatio: '16:9',
      contentMode: 'generated_video',
      stylePreset: 'cinematic_real',
      promptPrefix: '电影级冷暖对比',
      llmProviderId: 'prov_llm_deepseek',
      searchProviderId: 'prov_search_tavily',
      ttsProviderId: 'prov_tts_comfyui_cosyvoice',
      voiceId: 'kokoro_zf_xiaoxiao',
      speed: 1.2,
      imageProviderId: 'prov_image_comfyui',
      imageWorkflowId: 'image/image_flux.json',
      videoProviderId: 'prov_video_comfyui',
      videoWorkflowId: 'video/video_wan2.1_fusionx.json'
    })
  })

  it('lets an explicit voice override the conversation default', async () => {
    const current = await fixture()
    const profile: TrendlumeGenerationProfile = {
      ...createDefaultTrendlumeGenerationProfile(),
      ttsProviderId: 'prov_tts_comfyui_cosyvoice',
      voiceId: 'kokoro_zf_xiaoxiao',
      speed: 1
    }

    await tool(current, 'trendlume_create_video', 'passed', profile).execute({
      mode: 'knowledge',
      title: '覆盖音色的视频',
      topic: '测试主题',
      voiceId: 'demo_01',
      speed: 1.35
    })

    expect(current.createInputs[0]).toMatchObject({
      ttsProviderId: 'prov_tts_comfyui_cosyvoice',
      voiceId: 'demo_01',
      speed: 1.35
    })
  })

  it('lets an explicit visual style override the conversation default', async () => {
    const current = await fixture()
    const profile: TrendlumeGenerationProfile = {
      ...createDefaultTrendlumeGenerationProfile(),
      stylePreset: 'cinematic_real',
      promptPrefix: '电影级浅景深'
    }

    await tool(current, 'trendlume_create_video', 'passed', profile).execute({
      mode: 'knowledge',
      title: '覆盖视觉风格的视频',
      topic: '测试主题',
      stylePreset: 'animation',
      promptPrefix: '清爽明亮的现代动画'
    })

    expect(current.createInputs[0]).toMatchObject({
      stylePreset: 'animation',
      promptPrefix: '清爽明亮的现代动画'
    })
  })

  it('rejects export without persisted technical and compliance reviews', async () => {
    const current = await fixture()
    await expect(
      tool(current, 'trendlume_export').execute({
        taskId: current.task.id,
        jobId: current.job.id,
        artifactId: current.artifact.id
      })
    ).rejects.toThrow(/没有审核记录/)
  })

  it('rejects export when the technical check fails', async () => {
    const current = await fixture()
    await runChecks(current, 'failed')
    await expect(
      tool(current, 'trendlume_export').execute({
        taskId: current.task.id,
        jobId: current.job.id,
        artifactId: current.artifact.id
      })
    ).rejects.toThrow(/审核未通过.*技术 failed/)
  })

  it('rejects export when compliance fails', async () => {
    const current = await fixture()
    current.task.detail = {
      ...current.task.detail,
      claims: [{ text: '一项事实声明' }],
      sources: []
    }
    await runChecks(current)
    await expect(
      tool(current, 'trendlume_export').execute({
        taskId: current.task.id,
        jobId: current.job.id,
        artifactId: current.artifact.id
      })
    ).rejects.toThrow(/审核未通过.*内容 failed/)
  })

  it('exports inside the workspace after both checks pass and writes an audit report', async () => {
    const current = await fixture()
    await runChecks(current)
    const result = await tool(current, 'trendlume_export').execute({
      taskId: current.task.id,
      jobId: current.job.id,
      artifactId: current.artifact.id,
      outputName: '../测试/成片'
    })
    const output = JSON.parse(
      typeof result === 'string' ? result : result.output
    ) as { path: string; reportPath: string; exported: boolean }
    expect(output.exported).toBe(true)
    expect(relative(current.workspace, output.path).startsWith('..')).toBe(false)
    expect(await readFile(output.path, 'utf8')).toBe('fake-video')
    const report = JSON.parse(await readFile(output.reportPath, 'utf8')) as {
      review: { overallStatus: string }
    }
    expect(report.review.overallStatus).toBe('passed')
    expect(
      current.db.getTrendlumeReview({
        sessionId: current.sessionId,
        taskId: current.task.id,
        jobId: current.job.id,
        artifactId: current.artifact.id
      })?.overallStatus
    ).toBe('passed')
  })
})
