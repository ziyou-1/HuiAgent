import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { analyzeReferenceVideo } from '../../src/main/video-studio/analysis'
import { auditVideoFile } from '../../src/main/video-studio/quality'
import { renderMotionHtml } from '../../src/main/video-studio/motion'
import { renderRemotionVideo } from '../../src/main/video-studio/remotion'
import { buildShotPlan, listShotRecipes } from '../../src/main/video-studio/recipes'
import { getMotionTemplate } from '../../src/main/video-studio/templates'
import { getVideoStudioTools } from '../../src/main/video-studio/tools'
import { VIDEO_STUDIO_TOOL_KEYS } from '../../src/main/video-studio/keys'
import { CUT_AGENT_BASE_TOOL_KEYS } from '../../src/main/video/tool-keys'
import { VIDEO_CREATOR_TOOL_KEYS } from '../../src/main/trendlume/tool-keys'

const run = promisify(execFile)
const directories: string[] = []

afterEach(async () => {
  while (directories.length > 0) {
    await rm(directories.pop()!, { recursive: true, force: true })
  }
})

async function directory(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), 'huiagent-video-studio-'))
  directories.push(value)
  return value
}

async function makeVideo(
  filePath: string,
  args: string[]
): Promise<void> {
  await run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    ...args,
    filePath
  ])
}

describe('video studio', () => {
  it('builds a deterministic shot plan with recipes and transitions', () => {
    const plan = buildShotPlan({
      brief: '给一款 AI 笔记 App 做 15 秒发布视频，突出界面和一键总结',
      platform: 'tiktok',
      mode: 'creator',
      durationMs: 15_000
    })

    expect(plan.shotCount).toBeGreaterThanOrEqual(4)
    expect(plan.totalDurationMs).toBe(15_000)
    expect(plan.pacing).toBe('medium')
    expect(plan.scenes.map((scene) => scene.recipeId)).toContain('ui-rebuild')
    expect(plan.scenes.every((scene) => scene.durationMs >= 700)).toBe(true)
    expect(
      plan.scenes.reduce((total, scene) => total + scene.durationMs, 0)
    ).toBe(15_000)
  })

  it('lists shot recipes by keyword and target', () => {
    const recipes = listShotRecipes({
      query: '一镜到底',
      target: 'creator'
    })

    expect(recipes.length).toBeGreaterThan(0)
    expect(recipes[0]?.id).toBe('transition-one-take')
  })

  it('analyzes a reference video into shots and rhythm metrics', async () => {
    const root = await directory()
    const filePath = join(root, 'reference.mp4')
    await makeVideo(filePath, [
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=180x320:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=c=green:s=180x320:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=180x320:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-filter_complex',
      '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map',
      '[v]',
      '-map',
      '3:a',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest'
    ])

    const analysis = await analyzeReferenceVideo({ filePath, maxSamples: 12 })

    expect(analysis.probe.durationMs).toBeGreaterThan(2_500)
    expect(analysis.cutCount).toBeGreaterThanOrEqual(1)
    expect(analysis.shots.length).toBeGreaterThanOrEqual(2)
    expect(analysis.averageShotMs).toBeGreaterThan(0)
    expect(analysis.recommendations.length).toBeGreaterThan(0)
  }, 60_000)

  it('audits a real video and returns frames plus actionable checks', async () => {
    const root = await directory()
    const filePath = join(root, 'audit.mp4')
    await makeVideo(filePath, [
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=180x320:d=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest'
    ])

    const audit = await auditVideoFile({ filePath, maxFrames: 12 })

    expect(audit.metrics.durationMs).toBeGreaterThan(1_500)
    expect(audit.checks.length).toBeGreaterThan(5)
    expect(audit.frames).toHaveLength(4)
    expect(audit.frames[0]?.width).toBe(640)
    expect(['pass', 'warn', 'fail']).toContain(audit.status)
  }, 60_000)

  it('renders an HTML motion template into a deterministic MP4', async () => {
    const root = await directory()
    const template = getMotionTemplate({
      kind: 'title',
      title: 'Launch day',
      subtitle: 'One take. No slides.',
      durationMs: 1_000,
      width: 320,
      height: 320
    })
    const result = await renderMotionHtml({
      html: template.html,
      outputRoot: root,
      allowedRoots: [root],
      durationMs: 1_000,
      fps: 10,
      width: 320,
      height: 320,
      outputName: 'test-title'
    })

    const info = await stat(result.outputPath)
    expect(info.size).toBeGreaterThan(0)
    expect(result.frames).toBe(10)
    expect(result.width).toBe(320)
    expect(result.height).toBe(320)
    expect(result.durationMs).toBeGreaterThan(700)
  }, 120_000)

  it('registers studio tools for both built-in video agents', () => {
    const root = 'D:/Projects/MyAgent'
    const tools = getVideoStudioTools({
      workspacePath: root,
      previewDir: root
    })
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([...VIDEO_STUDIO_TOOL_KEYS])
    )
    expect(CUT_AGENT_BASE_TOOL_KEYS).toEqual(
      expect.arrayContaining([...VIDEO_STUDIO_TOOL_KEYS])
    )
    expect(VIDEO_CREATOR_TOOL_KEYS).toEqual(
      expect.arrayContaining([...VIDEO_STUDIO_TOOL_KEYS])
    )
  })

  it('renders a talking-head composition with matched voice speed', async () => {
    const root = await directory()
    const source = join(root, 'source.mp4')
    await makeVideo(source, [
      '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'
    ])
    const result = await renderRemotionVideo({
      projectRoot: join(process.cwd(), 'remotion-video'),
      outputRoot: root,
      allowedRoots: [root],
      sourceVideo: source,
      script: { scenes: [{ fromMs: 0, toMs: 2000, title: '测试口播', lines: ['第一句'] }] },
      speed: 1.25,
      outputName: 'test-talk'
    })
    expect(result.width).toBe(1080)
    expect(result.height).toBe(1920)
    expect(result.durationMs).toBeGreaterThan(1500)
    expect(result.durationMs).toBeLessThan(1800)
    expect((await stat(result.outputPath)).size).toBeGreaterThan(0)
    expect((await stat(result.voicePath)).size).toBeGreaterThan(0)
  }, 180_000)

  it('rejects source media outside the agent workspace', async () => {
    const workspace = await directory()
    const otherDirectory = await directory()
    const outsideVideo = join(otherDirectory, 'outside.mp4')
    await makeVideo(outsideVideo, ['-f', 'lavfi', '-i', 'color=c=blue:s=320x480:d=1', '-c:v', 'libx264'])
    await expect(renderRemotionVideo({
      projectRoot: join(process.cwd(), 'remotion-video'),
      outputRoot: workspace,
      allowedRoots: [workspace],
      sourceVideo: outsideVideo,
      script: { scenes: [{ fromMs: 0, toMs: 1000, title: '测试', lines: ['第一句'] }] }
    })).rejects.toThrow(/只能读取工作区/)
  })

  it('explains how to use a CutAgent attachment instead of an asset sheet or storage key', async () => {
    const workspace = await directory()
    const sheetDirectory = join(workspace, 'asset-sheets')
    await mkdir(sheetDirectory, { recursive: true })
    const sheet = join(sheetDirectory, 'sheet-01.jpg')
    await writeFile(sheet, 'contact sheet')
    const render = getVideoStudioTools({
      workspacePath: workspace,
      previewDir: workspace,
      remotionProjectRoot: join(process.cwd(), 'remotion-video'),
      resolveAttachment: async () => { throw new Error('附件不存在') }
    }).find((tool) => tool.name === 'remotion_render')!
    const script = { scenes: [{ fromMs: 0, toMs: 1000, title: '测试', lines: ['第一句'] }] }
    await expect(render.execute({ sourceVideo: sheet, script }))
      .rejects.toThrow(/联系表|预览图|attachmentId/)
    await expect(render.execute({ sourceVideo: 'library/media_example.mp4', script }))
      .rejects.toThrow(/storageKey|attachmentId/)
  })

  it('returns timestamped subtitle crops from the original attachment', async () => {
    const workspace = await directory()
    const source = join(workspace, 'captioned.mp4')
    await makeVideo(source, [
      '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=3',
      '-vf', 'drawbox=x=10:y=300:w=200:h=30:color=white:t=fill',
      '-c:v', 'libx264'
    ])
    const tool = getVideoStudioTools({
      workspacePath: workspace,
      previewDir: workspace,
      resolveAttachment: async (id) => {
        if (id !== 'original-video') throw new Error('附件不存在')
        return source
      }
    }).find((item) => item.name === 'video_read_subtitle_frames')!
    const result = await tool.execute({ attachmentId: 'original-video', startMs: 500, intervalMs: 1000, count: 4 })
    const response = result as { output: string; attachments: Array<{ data: string; width: number; height: number }> }
    expect(JSON.parse(response.output)).toMatchObject({ durationMs: 3000, timestampsMs: [500, 1500, 2500] })
    expect(response.attachments).toHaveLength(3)
    expect(response.attachments[0]?.width).toBe(640)
    expect(response.attachments[0]?.height).toBeLessThan(360)
    expect(response.attachments[0]?.data.length).toBeGreaterThan(100)
    await expect(tool.execute({ attachmentId: 'bad-id' })).rejects.toThrow('附件不存在')
  })

  it('resolves only a session video attachment for Remotion', async () => {
    const workspace = await directory()
    const attachmentDirectory = await directory()
    const source = join(attachmentDirectory, 'attached.mp4')
    await makeVideo(source, [
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x480:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-c:a', 'aac', '-shortest'
    ])
    const tools = getVideoStudioTools({
      workspacePath: workspace,
      previewDir: workspace,
      remotionProjectRoot: join(process.cwd(), 'remotion-video'),
      resolveAttachment: async (id) => {
        if (id !== 'attached-video') throw new Error('附件不存在')
        return source
      }
    })
    const render = tools.find((tool) => tool.name === 'remotion_render')!
    const input = {
      attachmentId: 'attached-video',
      script: { scenes: [{ fromMs: 0, toMs: 1000, title: '测试口播', lines: ['重点'] }] },
      speed: 1.25
    }
    const result = await render.execute(input)
    expect(JSON.parse((result as { output: string }).output).width).toBe(1080)
    await expect(render.execute({ ...input, attachmentId: 'other-video' })).rejects.toThrow('附件不存在')
    await expect(render.execute({ ...input, sourceVideo: source })).rejects.toThrow('必须且只能提供一个')
  }, 180_000)
})
