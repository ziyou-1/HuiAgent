import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { probeVideo, runBinary } from './media'
import { resolveReadablePath, safeSegment } from './motion'

const run = promisify(execFile)
const sceneSchema = z.object({
  fromMs: z.number().int().min(0),
  toMs: z.number().int().positive(),
  title: z.string().trim().min(1).max(120),
  lines: z.array(z.string().trim().min(1).max(150)).min(1).max(6),
  emphasis: z.string().trim().max(60).optional()
})
const scriptSchema = z.object({ scenes: z.array(sceneSchema).min(1).max(30) })

export interface RemotionRenderOptions {
  projectRoot: string
  outputRoot: string
  allowedRoots: string[]
  sourceVideo: string
  trustedSourceVideo?: boolean
  audio?: string
  script?: unknown
  scriptPath?: string
  speed?: number
  aspect?: '9:16' | '16:9'
  pip?: { right?: number; bottom?: number; width?: number; height?: number }
  outputName?: string
  browserExecutable?: string
  signal?: AbortSignal
}

export async function renderRemotionVideo(options: RemotionRenderOptions) {
  const projectRoot = await realpath(options.projectRoot).catch(() => null)
  if (!projectRoot || !(await stat(join(projectRoot, 'src', 'index.ts')).catch(() => null)) ||
    !(await stat(join(projectRoot, 'node_modules', '@remotion', 'cli', 'remotion-cli.js')).catch(() => null))) {
    throw new Error('Remotion 工程或依赖不可用，请在设置中选择工程目录并执行 npm install')
  }
  if (options.script !== undefined && options.scriptPath) throw new Error('script 与 scriptPath 只能提供一个')
  const roots = options.allowedRoots.length ? options.allowedRoots : [options.outputRoot]
  const sourcePath = options.trustedSourceVideo
    ? await realpath(options.sourceVideo)
    : await resolveReadablePath(options.sourceVideo, roots)
  const audioPath = options.audio ? await resolveReadablePath(options.audio, roots) : sourcePath
  const source = await probeVideo(sourcePath, options.signal)
  if (!source.hasVideo || !source.durationSeconds || source.durationSeconds > 600) {
    throw new Error('源视频必须有画面，且时长在 0 到 10 分钟之间')
  }
  if (!options.audio && !source.hasAudio) throw new Error('源视频无音轨，请提供 audio')
  if (options.audio && !(await probeVideo(audioPath, options.signal)).hasAudio) {
    throw new Error('audio 文件没有音轨')
  }
  const speed = options.speed ?? 1
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) throw new Error('speed 必须在 0.5 到 2 之间')
  const durationMs = Math.round(source.durationSeconds * 1000 / speed)
  const rawScript = options.scriptPath
    ? JSON.parse(await readFile(await resolveReadablePath(options.scriptPath, roots), 'utf8'))
    : options.script
  if (rawScript === undefined) throw new Error('必须提供 script 或 scriptPath')
  const script = scriptSchema.parse(rawScript)
  let previousEnd = 0
  const scenes = script.scenes.map((scene) => {
    if (scene.fromMs !== previousEnd || scene.toMs <= scene.fromMs || scene.toMs > Math.ceil(source.durationSeconds * 1000) + 100) {
      throw new Error('分镜时间必须按源视频时间轴连续排列，且不能超过源片时长')
    }
    previousEnd = scene.toMs
    return { ...scene, fromMs: Math.round(scene.fromMs / speed),
      toMs: Math.min(durationMs, Math.round(scene.toMs / speed)) }
  })
  if (scenes[0]?.fromMs !== 0 || Math.abs(previousEnd - source.durationSeconds * 1000) > 150) {
    throw new Error('分镜需从 0 开始并覆盖完整原片时间轴')
  }
  const width = options.aspect === '16:9' ? 1920 : 1080
  const height = options.aspect === '16:9' ? 1080 : 1920
  const pip = { right: options.pip?.right ?? 44, bottom: options.pip?.bottom ?? 48,
    width: options.pip?.width ?? 300, height: options.pip?.height ?? 533 }
  if (Object.values(pip).some((value) => !Number.isInteger(value) || value < 0) ||
    pip.width < 100 || pip.height < 100 || pip.width + pip.right > width || pip.height + pip.bottom > height) {
    throw new Error('pip 尺寸或位置超出了画布')
  }
  const name = safeSegment(options.outputName || 'talk-pip')
  const id = randomUUID()
  const mediaBase = `render-jobs/${id}`
  const mediaDir = join(projectRoot, 'public', 'render-jobs', id)
  const mediaParent = resolve(projectRoot, 'public', 'render-jobs')
  if (relative(mediaParent, resolve(mediaDir)).startsWith('..') || isAbsolute(relative(mediaParent, resolve(mediaDir)))) {
    throw new Error('临时媒体路径无效')
  }
  const outputDir = join(options.outputRoot, 'remotion-output', `${name}-${id}`)
  await mkdir(mediaParent, { recursive: true })
  await mkdir(join(options.outputRoot, 'remotion-output'), { recursive: true })
  await mkdir(mediaDir)
  await mkdir(outputDir)
  const outputPath = join(outputDir, `${name}.mp4`)
  const posterPath = join(outputDir, 'poster.jpg')
  const voicePath = join(outputDir, 'voice.m4a')
  const propsPath = join(outputDir, 'props.json')
  const browserPath = options.browserExecutable
    ? await resolveReadablePath(options.browserExecutable, roots)
    : process.platform === 'win32'
      ? await realpath('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe').catch(() => undefined)
      : undefined
  try {
    await runBinary('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourcePath,
      '-vf', `setpts=PTS/${speed},scale=${pip.width}:${pip.height}:force_original_aspect_ratio=increase,crop=${pip.width}:${pip.height},fps=30,setsar=1`,
      '-an', '-t', String(durationMs / 1000), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-pix_fmt', 'yuv420p', join(mediaDir, 'source-pip.mp4')],
    { timeoutMs: 10 * 60_000, signal: options.signal, maxBytes: 16 * 1024 * 1024 })
    await runBinary('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', audioPath,
      '-vn', '-af', `atempo=${speed}`, '-t', String(durationMs / 1000), '-c:a', 'aac',
      '-b:a', '192k', join(mediaDir, 'voice.m4a')],
    { timeoutMs: 10 * 60_000, signal: options.signal, maxBytes: 16 * 1024 * 1024 })
    await copyFile(join(mediaDir, 'voice.m4a'), voicePath)
    await writeFile(propsPath, JSON.stringify({ durationMs, fps: 30, width, height, mediaBase,
      scenes, pip }, null, 2))
    const args = [join(projectRoot, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'), 'render',
      'src/index.ts', 'TalkPip', outputPath, `--props=${propsPath}`, '--concurrency=4',
      ...(browserPath ? [`--browser-executable=${browserPath}`] : [])]
    try {
      await run('node', args, { cwd: projectRoot, windowsHide: true, timeout: 20 * 60_000,
        signal: options.signal, maxBuffer: 32 * 1024 * 1024 })
    } catch (error) {
      const detail = error as Error & { stderr?: string }
      throw new Error(`Remotion 渲染失败：${detail.stderr?.slice(-2000) || detail.message}`, { cause: error })
    }
    await runBinary('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '0.2',
      '-i', outputPath, '-frames:v', '1', posterPath],
    { timeoutMs: 60_000, signal: options.signal, maxBytes: 8 * 1024 * 1024 })
    const probe = await probeVideo(outputPath, options.signal)
    if (!probe.hasVideo || !probe.hasAudio) throw new Error('Remotion 成片缺少视频或音频流')
    return { outputPath, outputRelativePath: relative(options.outputRoot, outputPath),
      posterPath, propsPath, voicePath, durationMs: Math.round(probe.durationSeconds * 1000),
      width: probe.width, height: probe.height, fps: probe.fps, bytes: probe.sizeBytes }
  } finally {
    const resolvedParent = await realpath(mediaParent).catch(() => null)
    const resolvedMedia = await realpath(mediaDir).catch(() => null)
    if (resolvedParent && resolvedMedia && relative(resolvedParent, resolvedMedia) === id) {
      await rm(mediaDir, { recursive: true, force: true })
    }
  }
}
