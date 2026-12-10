import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { FileAttachment, PermissionMode } from '@shared/contracts'
import { classifyAttachment } from '../attachments/attachment-types'
import { abortError, terminateProcessTree } from '../runtime/process'
import { isExternalToolPath, resolveToolPath } from './workspace'
import type { ToolSpec } from './types'

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const MAX_TOOL_OUTPUT_CHARS = 60_000

export interface ResolvedAudioAttachment {
  path: string
  attachment: FileAttachment
  sessionId: string
}

export interface AudioToolOptions {
  workspacePath: string | null
  permissionMode: PermissionMode
  /** Resolve an attachment from the current session chain; omit id for the latest audio. */
  resolveAttachment: (attachmentId?: string) => Promise<ResolvedAudioAttachment>
}

interface AudioScriptResult {
  ok: boolean
  error?: string
  input?: string
  language?: string
  languageProbability?: number
  durationSeconds?: number
  model?: string
  isolatedVocals?: boolean
  text?: string
  segments?: Array<{
    start: number
    end: number
    text: string
    words?: Array<{ start: number; end: number; word: string; probability?: number }>
  }>
  beats?: {
    tempoBpm?: number
    halfTimeBpm?: number | null
    beats?: number[]
    beatCount?: number
    error?: string
  }
  format?: {
    durationSeconds?: number
    formatName?: string
    codec?: string
    sampleRate?: number
    channels?: number
    bitRate?: number
  }
  warnings?: string[]
  elapsedSeconds?: number
}

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function textInput(input: Record<string, unknown>, key: string): string {
  const value = input[key]
  return typeof value === 'string' ? value.trim() : ''
}

function resolveScriptPath(): string {
  const candidates = [
    process.env.HUIAGENT_AUDIO_SCRIPT?.trim(),
    process.resourcesPath
      ? join(process.resourcesPath, 'audio', 'analyze_audio.py')
      : null,
    join(process.cwd(), 'resources', 'audio', 'analyze_audio.py'),
    join(__dirname, '..', '..', 'resources', 'audio', 'analyze_audio.py')
  ].filter((value): value is string => Boolean(value))
  const found = candidates.find((candidate) => existsSync(candidate))
  if (!found) {
    throw new Error(
      '音频分析脚本缺失（resources/audio/analyze_audio.py）。请重新安装完整版本，或设置 HUIAGENT_AUDIO_SCRIPT。'
    )
  }
  return found
}

function resolvePython(): string {
  const root =
    process.env.HUIAGENT_ROOT?.trim() ||
    process.env.HUIAGENT_DATA_DIR?.trim() ||
    'D:\\HuiAgent'
  const candidates = [
    process.env.HUIAGENT_AUDIO_PYTHON?.trim(),
    join(root, 'Runtimes', 'audio', 'python.exe'),
    join(root, 'Runtimes', 'audio', 'python', 'Scripts', 'python.exe'),
    'D:\\Projects\\AutoAgent\\OpenStoryline\\.venv\\Scripts\\python.exe'
  ].filter((value): value is string => Boolean(value))
  const found = candidates.find((candidate) => existsSync(candidate))
  return found ?? 'python.exe'
}

function resolveModel(): string {
  const configured = process.env.HUIAGENT_WHISPER_MODEL?.trim()
  if (configured) return configured
  const root =
    process.env.HUIAGENT_ROOT?.trim() ||
    process.env.HUIAGENT_DATA_DIR?.trim() ||
    'D:\\HuiAgent'
  const modelsRoot = join(root, 'Runtimes', 'audio', 'models')
  const candidates = [
    join(modelsRoot, 'faster-whisper-large-v3'),
    join(modelsRoot, 'faster-whisper-medium'),
    join(modelsRoot, 'faster-whisper-small'),
    'D:\\日常\\models\\faster-whisper-large-v3',
    'D:\\日常\\models\\faster-whisper-medium',
    'D:\\日常\\models\\faster-whisper-small'
  ].filter((value): value is string => Boolean(value))
  return (
    candidates.find((candidate) => existsSync(join(candidate, 'model.bin'))) ??
    'small'
  )
}

function timestamp(seconds: number): string {
  const safe = Math.max(0, seconds)
  const minutes = Math.floor(safe / 60)
  const rest = safe - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(3).padStart(6, '0')}`
}

function friendlyPythonError(error: string, stderr: string): string {
  const combined = `${error}\n${stderr}`
  if (/No module named ['"]faster_whisper['"]/i.test(combined)) {
    return '音频运行时缺少 faster-whisper。请安装依赖，或用 HUIAGENT_AUDIO_PYTHON 指向已安装 faster-whisper 的 Python。'
  }
  if (/No module named ['"]demucs['"]/i.test(combined)) {
    return '音频运行时缺少 Demucs 人声分离组件。可设置 isolateVocals=false 直接转写，或安装 demucs。'
  }
  if (/No module named ['"]librosa['"]/i.test(combined)) {
    return '音频运行时缺少 librosa，无法分析节拍；可设置 includeBeats=false 后重试。'
  }
  if (/ffmpeg|ffprobe/i.test(combined) && /not found|找不到|ENOENT/i.test(combined)) {
    return '找不到 FFmpeg/FFprobe。请安装 FFmpeg，或设置 FFMPEG_PATH 和 FFPROBE_PATH 后重试。'
  }
  if (/spawn .*python|ENOENT/i.test(combined)) {
    return '找不到可用的 Python 运行时。请设置 HUIAGENT_AUDIO_PYTHON 指向已安装 faster-whisper 的 python.exe。'
  }
  return error
}

function runScript(
  python: string,
  script: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const child = spawn(python, [script, ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        HF_ENDPOINT: process.env.HF_ENDPOINT?.trim() || 'https://hf-mirror.com'
      }
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let abortListener: (() => void) | null = null
    const append = (current: string, chunk: Buffer): string => {
      if (current.length >= MAX_TOOL_OUTPUT_CHARS) return current
      return (current + chunk.toString('utf8')).slice(0, MAX_TOOL_OUTPUT_CHARS)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk)
    })
    const timer = setTimeout(() => {
      timedOut = true
      terminateProcessTree(child)
    }, timeoutMs)
    const cleanup = (): void => {
      clearTimeout(timer)
      if (abortListener && signal) signal.removeEventListener('abort', abortListener)
    }
    abortListener = () => {
      if (settled) return
      settled = true
      cleanup()
      terminateProcessTree(child)
      reject(abortError())
    }
    signal?.addEventListener('abort', abortListener, { once: true })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    })
    child.on('close', () => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ stdout, stderr, timedOut })
    })
  })
}

function formatResult(
  result: AudioScriptResult,
  sourceName: string,
  includeWords: boolean
): string {
  const duration =
    result.durationSeconds ?? result.format?.durationSeconds ?? undefined
  const header = [
    `本地音频分析完成：${sourceName}`,
    `- 时长：${duration !== undefined ? `${duration.toFixed(2)} 秒` : '未知'}`,
    `- 语言：${result.language ?? '未知'}${
      result.languageProbability !== undefined
        ? `（置信度 ${(result.languageProbability * 100).toFixed(1)}%）`
        : ''
    }`,
    `- 人声分离：${result.isolatedVocals ? '是（Demucs）' : '否'}`,
    `- 转写模型：${result.model ?? 'faster-whisper'}`,
    `- 耗时：${result.elapsedSeconds ?? 0} 秒`
  ]
  if (result.format?.codec || result.format?.sampleRate) {
    header.push(
      `- 格式：${result.format?.formatName ?? '未知'} / ${
        result.format?.codec ?? '未知'
      } / ${result.format?.sampleRate ?? '?'} Hz / ${
        result.format?.channels ?? '?'
      } 声道`
    )
  }
  const beats = result.beats
  if (beats?.error) {
    header.push(`- 节拍：分析失败（${beats.error}）`)
  } else if (beats?.tempoBpm) {
    header.push(
      `- 节拍：约 ${beats.tempoBpm} BPM${
        beats.halfTimeBpm ? `（半拍 ${beats.halfTimeBpm} BPM）` : ''
      }，共 ${beats.beatCount ?? beats.beats?.length ?? 0} 拍`
    )
  }

  const lines = [...header, '', '## 带时间戳的转写']
  if (!result.segments || result.segments.length === 0) {
    lines.push('（未识别到人声）')
  } else {
    for (const segment of result.segments) {
      lines.push(
        `[${timestamp(segment.start)} → ${timestamp(segment.end)}] ${segment.text}`
      )
      if (includeWords && segment.words && segment.words.length > 0) {
        lines.push(
          `  词：${segment.words
            .map((word) => `${word.word.trim()}(${word.start.toFixed(2)}-${word.end.toFixed(2)})`)
            .join(' ')}`
        )
      }
    }
  }
  if (beats?.beats && beats.beats.length > 0) {
    lines.push('', '## 节拍时间点（秒，可直接用于卡点）')
    lines.push(beats.beats.map((value) => value.toFixed(3)).join(', '))
  }
  if (result.text && result.text.length > 0) {
    lines.push('', '## 完整文本')
    lines.push(result.text)
  }
  if (result.warnings && result.warnings.length > 0) {
    lines.push('', '## 注意事项')
    lines.push(...result.warnings.map((warning) => `- ${warning}`))
  }
  lines.push(
    '',
    '## 使用提示',
    '- 歌曲、说唱、合唱或强伴奏场景的识别结果可能有误，引用歌词前请结合原音频核对。',
    '- 时间戳和节拍均基于原音频起点；做分镜卡点时可直接使用这些秒数。'
  )
  return lines.join('\n').slice(0, MAX_TOOL_OUTPUT_CHARS)
}

export function getAudioTools(options: AudioToolOptions): ToolSpec[] {
  const fullAccess = options.permissionMode === 'full'
  return [
    {
      name: 'audio_analyze',
      displayName: '识别本地音频',
      description:
        '用本机 Whisper 识别音频中的人声并返回带时间戳的文本、语言、时长，可选 BPM 和逐拍时间点。用户上传音频（mp3/wav/m4a/flac 等）时优先调用本工具，不要声称模型不支持音频。分析歌曲或音乐时设置 isolateVocals=true 先分离人声；歌词识别可能有误，需要核对。',
      source: 'local',
      risk: 'read',
      approval: 'dynamic',
      requiresApproval: async (input) => {
        const args = inputObject(input)
        const path = textInput(args, 'path')
        if (!path) return false
        return isExternalToolPath(options.workspacePath, path, false)
      },
      inputSchema: {
        type: 'object',
        properties: {
          attachmentId: {
            type: 'string',
            description:
              '音频附件 ID。省略时自动使用当前会话（含父会话）最新的音频附件。'
          },
          path: {
            type: 'string',
            description:
              '可选：工作区内的音频文件路径。与 attachmentId 二选一；工作区外路径需要批准。'
          },
          language: {
            type: 'string',
            description:
              '可选：语言代码，如 zh、en、ja；省略时自动检测。'
          },
          isolateVocals: {
            type: 'boolean',
            description:
              '歌曲/音乐/强伴奏建议为 true，先用 Demucs 分离人声再识别；纯口播留空或 false。'
          },
          includeBeats: {
            type: 'boolean',
            description: '是否分析 BPM 和逐拍时间点，默认 true。'
          },
          includeWords: {
            type: 'boolean',
            description: '是否返回逐词时间戳，默认 false。'
          },
          prompt: {
            type: 'string',
            description: '可选：给识别器的提示词，例如已知歌名、专有名词或歌词主题。'
          }
        },
        additionalProperties: false
      },
      describeInput(input) {
        const args = input as Record<string, unknown>
        const attachmentId = textInput(args, 'attachmentId')
        const path = textInput(args, 'path')
        return attachmentId
          ? `识别音频附件 ${attachmentId}`
          : path
            ? `识别音频 ${path}`
            : '识别当前会话最新音频'
      },
      async execute(input, context) {
        const args = inputObject(input)
        const attachmentId = textInput(args, 'attachmentId')
        const requestedPath = textInput(args, 'path')
        if (attachmentId && requestedPath) {
          throw new Error('attachmentId 和 path 只能填写一个')
        }
        let audioPath: string
        let sourceName: string
        if (requestedPath) {
          const resolved = await resolveToolPath(options.workspacePath, requestedPath, {
            fullAccess,
            allowExternal:
              fullAccess ||
              context?.permissionMode === 'full' ||
              context?.approved === true,
            forWrite: false
          })
          const info = await stat(resolved.target)
          if (!info.isFile()) throw new Error('目标不是文件')
          if (classifyAttachment(resolved.target) !== 'audio') {
            throw new Error(
              `不是受支持的音频文件：${extname(resolved.target) || '无扩展名'}`
            )
          }
          audioPath = resolved.target
          sourceName = requestedPath
        } else {
          const resolved = await options.resolveAttachment(attachmentId || undefined)
          if (resolved.attachment.kind !== 'audio') {
            throw new Error('所选附件不是音频')
          }
          audioPath = resolved.path
          sourceName = resolved.attachment.name
        }

        const script = resolveScriptPath()
        const outputPath = join(
          tmpdir(),
          `huiagent-audio-${randomUUID()}.json`
        )
        const isolateVocals = args.isolateVocals === true
        const includeBeats = args.includeBeats !== false
        const includeWords = args.includeWords === true
        const language = textInput(args, 'language')
        const prompt = textInput(args, 'prompt')
        const scriptArgs = [
          '--input',
          audioPath,
          '--output',
          outputPath,
          '--model',
          resolveModel()
        ]
        if (language) scriptArgs.push('--language', language)
        if (prompt) scriptArgs.push('--prompt', prompt)
        if (isolateVocals) scriptArgs.push('--isolate-vocals')
        if (includeBeats) scriptArgs.push('--include-beats')
        if (includeWords) scriptArgs.push('--include-words')
        const configuredTimeout = Number(process.env.HUIAGENT_AUDIO_TIMEOUT_MS)
        const timeoutMs =
          Number.isFinite(configuredTimeout) && configuredTimeout >= 30_000
            ? Math.floor(configuredTimeout)
            : DEFAULT_TIMEOUT_MS
        try {
          const execution = await runScript(
            resolvePython(),
            script,
            scriptArgs,
            timeoutMs,
            context?.signal
          )
          if (execution.timedOut) {
            throw new Error(
              `音频分析超时（${Math.round(timeoutMs / 1000)} 秒）。首次运行需要加载模型或分离人声，可尝试关闭 isolateVocals，或设置 HUIAGENT_AUDIO_TIMEOUT_MS 延长超时。`
            )
          }
          let payload: AudioScriptResult
          try {
            payload = JSON.parse(await readFile(outputPath, 'utf8')) as AudioScriptResult
          } catch {
            const detail = execution.stderr.trim().slice(-800)
            throw new Error(
              `音频分析未生成结果${detail ? `：${detail}` : '，请检查本地音频运行时。'}`
            )
          }
          if (!payload.ok) {
            throw new Error(
              friendlyPythonError(
                payload.error ?? '音频分析失败',
                execution.stderr
              )
            )
          }
          return formatResult(payload, sourceName, includeWords)
        } catch (caught) {
          if (
            caught instanceof Error &&
            /ENOENT|spawn .*python/i.test(caught.message) &&
            caught.name !== 'AbortError'
          ) {
            throw new Error(friendlyPythonError(caught.message, ''), {
              cause: caught
            })
          }
          throw caught
        } finally {
          await rm(outputPath, { force: true }).catch(() => undefined)
        }
      }
    }
  ]
}
