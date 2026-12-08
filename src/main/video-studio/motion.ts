import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { probeVideo, runBinary } from './media'

export interface MotionRenderOptions {
  html?: string
  htmlPath?: string
  outputRoot: string
  allowedRoots: string[]
  durationMs: number
  fps: number
  width: number
  height: number
  audioPath?: string
  outputName?: string
  waitMs?: number
  signal?: AbortSignal
}

export interface MotionRenderResult {
  outputPath: string
  outputRelativePath: string
  previewPath: string
  compositionPath: string
  durationMs: number
  width: number
  height: number
  fps: number
  frames: number
  bytes: number
}

export async function renderMotionHtml(
  options: MotionRenderOptions
): Promise<MotionRenderResult> {
  if (!options.html && !options.htmlPath) {
    throw new Error('必须提供 html 或 htmlPath')
  }
  const durationMs = Math.max(500, Math.min(120_000, Math.round(options.durationMs)))
  const fps = Math.max(6, Math.min(60, Math.round(options.fps)))
  const width = Math.max(320, Math.min(3_840, Math.round(options.width)))
  const height = Math.max(320, Math.min(3_840, Math.round(options.height)))
  await mkdir(options.outputRoot, { recursive: true })
  const safeName = safeSegment(options.outputName || 'motion')
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .replace('Z', '')
  const outputDir = join(
    options.outputRoot,
    'motion-output',
    `${safeName}-${stamp}-${randomUUID().slice(0, 6)}`
  )
  const framesDir = join(outputDir, 'frames')
  await mkdir(framesDir, { recursive: true })
  let compositionPath: string
  if (options.htmlPath) {
    compositionPath = await resolveReadablePath(
      options.htmlPath,
      options.allowedRoots
    )
  } else {
    compositionPath = join(outputDir, 'composition.html')
    await writeFile(compositionPath, options.html ?? '', 'utf8')
  }
  const audioPath = options.audioPath
    ? await resolveReadablePath(options.audioPath, options.allowedRoots)
    : undefined
  const outputPath = join(outputDir, `${safeName}.mp4`)
  const frameCount = Math.max(2, Math.round((durationMs / 1000) * fps))
  const browser = await launchBrowser()
  try {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1
    })
    await page.goto(pathToFileURL(compositionPath).href, {
      waitUntil: 'load',
      timeout: 30_000
    })
    await page.evaluate(
      'document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true'
    )
    const seekable = await page.evaluate(
      "typeof window.__seek === 'function'"
    )
    if (!seekable) {
      throw new Error(
        'HTML 动效必须定义 window.__seek(timeMs) 函数，渲染器会逐帧调用它'
      )
    }
    const waitMs = Math.max(0, Math.min(5_000, Math.round(options.waitMs ?? 120)))
    if (waitMs > 0) await page.waitForTimeout(waitMs)
    for (let index = 0; index < frameCount; index += 1) {
      if (options.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const timeMs = Math.round((index * 1000) / fps)
      await page.evaluate(`window.__seek(${timeMs})`)
      await page.evaluate(
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'
      )
      const frame = await page.screenshot({ type: 'jpeg', quality: 92 })
      await writeFile(
        join(framesDir, `frame-${String(index + 1).padStart(5, '0')}.jpg`),
        frame
      )
    }
  } finally {
    await browser.close().catch(() => undefined)
  }
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-framerate',
    String(fps),
    '-start_number',
    '1',
    '-i',
    join(framesDir, 'frame-%05d.jpg')
  ]
  if (audioPath) args.push('-i', audioPath)
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart'
  )
  if (audioPath) {
    args.push('-c:a', 'aac', '-b:a', '192k', '-shortest')
  }
  args.push(outputPath)
  await runBinary('ffmpeg', args, {
    timeoutMs: 10 * 60_000,
    signal: options.signal,
    maxBytes: 16 * 1024 * 1024
  })
  const previewPath = join(outputDir, 'poster.jpg')
  await copyFile(join(framesDir, 'frame-00001.jpg'), previewPath)
  await rm(framesDir, { recursive: true, force: true })
  const probe = await probeVideo(outputPath, options.signal)
  return {
    outputPath,
    outputRelativePath: relative(options.outputRoot, outputPath),
    previewPath,
    compositionPath,
    durationMs: Math.round(probe.durationSeconds * 1000),
    width: probe.width || width,
    height: probe.height || height,
    fps: probe.fps || fps,
    frames: frameCount,
    bytes: probe.sizeBytes
  }
}

async function launchBrowser() {
  try {
    return await chromium.launch({ channel: 'msedge', headless: true })
  } catch {
    return chromium.launch({ headless: true })
  }
}

export async function resolveReadablePath(
  input: string,
  roots: string[]
): Promise<string> {
  const trimmed = input.trim()
  if (!trimmed) throw new Error('路径不能为空')
  const rootList = roots.filter(Boolean).map((root) => resolve(root))
  const candidate = isAbsolute(trimmed)
    ? resolve(trimmed)
    : resolve(rootList[0] ?? process.cwd(), trimmed)
  const realCandidate = await realpath(candidate).catch(() => null)
  if (!realCandidate) throw new Error(`文件不存在：${input}`)
  for (const root of rootList) {
    const realRoot = await realpath(root).catch(() => null)
    if (!realRoot) continue
    const rel = relative(realRoot, realCandidate)
    if (!rel.startsWith('..') && !isAbsolute(rel)) return realCandidate
  }
  throw new Error(`只能读取工作区或审核目录内的文件：${input}`)
}

export function safeSegment(value: string): string {
  const cleaned = value
    .trim()
    .split('')
    .map((character) =>
      character.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(character)
        ? '-'
        : character
    )
    .join('')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80)
  return cleaned || 'motion'
}
