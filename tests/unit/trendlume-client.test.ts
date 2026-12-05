import { describe, expect, it } from 'vitest'
import type { TrendlumeSettings } from '../../src/shared/contracts'
import {
  normalizeTrendlumeBaseUrl,
  normalizeTrendlumeUiUrl,
  TrendlumeApiError,
  TrendlumeClient
} from '../../src/main/trendlume/trendlume-client'

const settings: TrendlumeSettings = {
  baseUrl: 'http://127.0.0.1:8000',
  uiUrl: 'http://127.0.0.1:3001',
  projectRoot: 'D:\\Projects\\Trendlume',
  outputWorkspace: 'D:\\HuiAgent\\Artifacts\\videocreator',
  requestTimeoutMs: 5_000
}

interface Call {
  url: string
  method: string
  body: Record<string, unknown> | null
}

function mockFetch(
  handler: (call: Call) => Response
): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : null
    const call = { url, method: init?.method ?? 'GET', body }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  return { fetchImpl, calls }
}

function data(value: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data: value }), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('TrendlumeClient', () => {
  it('only accepts loopback API addresses', () => {
    expect(normalizeTrendlumeBaseUrl('http://127.0.0.1:8000/')).toBe(
      'http://127.0.0.1:8000'
    )
    expect(normalizeTrendlumeBaseUrl('http://localhost:8000')).toBe(
      'http://localhost:8000'
    )
    expect(normalizeTrendlumeBaseUrl('http://[::1]:8000')).toBe(
      'http://[::1]:8000'
    )
    expect(() => normalizeTrendlumeBaseUrl('https://trendlume.example.com')).toThrow(
      /回环/
    )
    expect(() => normalizeTrendlumeBaseUrl('http://192.168.1.2:8000')).toThrow(
      /回环/
    )
    expect(() => normalizeTrendlumeBaseUrl('http://127.0.0.1:8000/api')).toThrow(
      /协议、主机和端口/
    )
  })

  it('normalizes the loopback workbench address', () => {
    expect(normalizeTrendlumeUiUrl('http://127.0.0.1:3001/')).toBe(
      'http://127.0.0.1:3001'
    )
    expect(normalizeTrendlumeUiUrl('http://localhost:3001/trends')).toBe(
      'http://localhost:3001/trends'
    )
    expect(() => normalizeTrendlumeUiUrl('https://trendlume.example.com')).toThrow(
      /回环/
    )
    expect(() =>
      normalizeTrendlumeUiUrl('http://127.0.0.1:3001/?token=secret')
    ).toThrow(/查询参数/)
  })

  it('creates knowledge projects and tasks with the expected payloads', async () => {
    const project = {
      id: 'project-1',
      name: '测试视频',
      description: '',
      mode: 'knowledge',
      status: 'draft',
      aspect_ratio: '9:16',
      default_production_settings: {},
      profile: {},
      created_at: '',
      updated_at: ''
    }
    const task = {
      id: 'task-1',
      project_id: 'project-1',
      title: '测试视频',
      description: '介绍主题',
      editorial_status: 'draft',
      production_status: 'draft',
      generation_settings: { recipe_id: 'knowledge_quick' },
      publishing_settings: {},
      detail: { type: 'knowledge', topic: '测试主题' },
      created_at: '',
      updated_at: ''
    }
    const { fetchImpl, calls } = mockFetch((call) => {
      if (call.url.endsWith('/api/v1/projects')) return data(project)
      if (call.url.endsWith('/api/v1/projects/project-1/tasks')) return data(task)
      if (call.url.endsWith('/api/v1/tasks/task-1/readiness')) {
        return data({ task_id: 'task-1', mode: 'knowledge', ready: true, checks: [] })
      }
      if (call.url.includes('/api/v1/tasks/recipes?mode=knowledge')) {
        return data([{ recipe_id: 'knowledge_quick' }])
      }
      return data({}, 404)
    })
    const client = new TrendlumeClient(() => settings, fetchImpl)
    const result = await client.createVideo({
      mode: 'knowledge',
      title: '测试视频',
      topic: '测试主题',
      description: '介绍主题',
      audience: '初学者',
      voiceId: 'Microsoft Kangkang',
      speed: 1.1,
      contentMode: 'generated_video',
      stylePreset: 'chinese_ink',
      promptPrefix: '水墨留白，青绿色点缀',
      llmProviderId: 'prov_llm_deepseek',
      searchProviderId: 'prov_search_tavily',
      ttsProviderId: 'prov_tts_comfyui_cosyvoice',
      imageProviderId: 'prov_image_comfyui',
      imageWorkflowId: 'image/image_flux.json',
      videoProviderId: 'prov_video_comfyui',
      videoWorkflowId: 'video/video_wan2.1_fusionx.json',
      subtitleHighlightColor: '#FFD84D',
      subtitleHighlightKeywords: ['AI', '增长']
    })

    expect(result.project.id).toBe('project-1')
    expect(result.task.id).toBe('task-1')
    expect(calls).toHaveLength(4)
    expect(calls[0]?.body).toMatchObject({
      name: '测试视频',
      mode: 'knowledge',
      aspect_ratio: '9:16',
      knowledge_profile: {}
    })
    expect(calls[1]?.body).toMatchObject({
      title: '测试视频',
      detail: {
        type: 'knowledge',
        topic: '测试主题',
        audience: '初学者',
        genre: 'auto'
      },
      generation_settings: {
        recipe_id: 'knowledge_quick',
        voice_id: 'Microsoft Kangkang',
        speed: 1.1,
        content_mode: 'generated_video',
        style_preset: 'chinese_ink',
        prompt_prefix: '水墨留白，青绿色点缀',
        llm_provider_id: 'prov_llm_deepseek',
        search_provider_id: 'prov_search_tavily',
        tts_provider_id: 'prov_tts_comfyui_cosyvoice',
        image_provider_id: 'prov_image_comfyui',
        image_workflow_id: 'image/image_flux.json',
        video_provider_id: 'prov_video_comfyui',
        video_workflow_id: 'video/video_wan2.1_fusionx.json',
        subtitle_highlight_color: '#FFD84D',
        subtitle_highlight_keywords: ['AI', '增长']
      }
    })
  })

  it('lists voices from the active TTS provider', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      data([
        {
          id: 'Microsoft Kangkang',
          name: '康康 (普通话/沉稳男声)',
          gender: 'Male',
          language: 'Chinese',
          locale: 'zh-CN'
        }
      ])
    )
    const client = new TrendlumeClient(() => settings, fetchImpl)

    const voices = await client.listVoices()

    expect(voices[0]?.id).toBe('Microsoft Kangkang')
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:8000/api/v1/providers/voices?active=true'
    )
  })

  it('scopes the voice catalog to an explicitly selected TTS provider', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      data([
        {
          id: 'kokoro_zf_xiaoxiao',
          name: '晓晓｜Kokoro 中文女声',
          gender: 'Female',
          language: 'Chinese',
          locale: 'zh-CN'
        }
      ])
    )
    const client = new TrendlumeClient(() => settings, fetchImpl)

    const voices = await client.listVoices('prov_tts_comfyui_cosyvoice')

    expect(voices[0]?.id).toBe('kokoro_zf_xiaoxiao')
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:8000/api/v1/providers/voices?active=true&provider_id=prov_tts_comfyui_cosyvoice'
    )
  })

  it('builds commerce and drama detail payloads', async () => {
    for (const mode of ['commerce', 'drama'] as const) {
      const project = {
        id: `project-${mode}`,
        name: '测试',
        description: '',
        mode,
        status: 'draft',
        aspect_ratio: '9:16',
        default_production_settings: {},
        profile: {},
        created_at: '',
        updated_at: ''
      }
      const task = {
        id: `task-${mode}`,
        project_id: project.id,
        title: '测试',
        description: '',
        editorial_status: 'draft',
        production_status: 'draft',
        generation_settings: {},
        publishing_settings: {},
        detail: { type: mode },
        created_at: '',
        updated_at: ''
      }
      const { fetchImpl, calls } = mockFetch((call) => {
        if (call.url.endsWith('/api/v1/projects')) return data(project)
        if (call.url.endsWith(`/api/v1/projects/${project.id}/product`)) {
          return data({ id: 'product-1' })
        }
        if (call.url.endsWith(`/api/v1/projects/${project.id}/tasks`)) return data(task)
        if (call.url.endsWith(`/api/v1/tasks/${task.id}/readiness`)) {
          return data({ task_id: task.id, mode, ready: false, checks: [] })
        }
        if (call.url.includes(`/api/v1/tasks/recipes?mode=${mode}`)) return data([])
        return data({}, 404)
      })
      const client = new TrendlumeClient(() => settings, fetchImpl)
      await client.createVideo({
        mode,
        title: '测试',
        topic: '素材主题',
        creativeAngle: 'pain_point',
        episodeNumber: 3,
        seriesTitle: '连续剧',
        product: { title: '商品 A', price: '99' }
      })
      const projectCall = calls.find((call) => call.url.endsWith('/api/v1/projects'))
      expect(projectCall?.body).toMatchObject(
        mode === 'commerce'
          ? { commerce_profile: {} }
          : { drama_profile: { series_title: '连续剧' } }
      )
      const taskCall = calls.find((call) => call.url.endsWith('/tasks'))
      expect(taskCall?.body).toMatchObject(
        mode === 'commerce'
          ? {
              detail: {
                type: 'commerce',
                creative_angle: 'pain_point'
              },
              generation_settings: { recipe_id: 'commerce_product_showcase' }
            }
          : {
              detail: {
                type: 'drama',
                episode_number: 3,
                synopsis: '素材主题'
              },
              generation_settings: { recipe_id: 'drama_animatic' }
            }
      )
      if (mode === 'commerce') {
        expect(calls.some((call) => call.url.endsWith('/product'))).toBe(true)
      }
    }
  })

  it('surfaces FastAPI validation details as readable errors', async () => {
    const { fetchImpl } = mockFetch(
      () =>
        new Response(
          JSON.stringify({
            detail: [{ msg: 'Project 必须且只能提供与 mode 匹配的 Profile。' }]
          }),
          { status: 422, headers: { 'content-type': 'application/json' } }
        )
    )
    const client = new TrendlumeClient(() => settings, fetchImpl)
    await expect(client.listProjects()).rejects.toMatchObject({
      name: 'TrendlumeApiError',
      status: 422,
      message: 'Project 必须且只能提供与 mode 匹配的 Profile。'
    })
    await expect(client.listProjects()).rejects.toBeInstanceOf(TrendlumeApiError)
  })
})
