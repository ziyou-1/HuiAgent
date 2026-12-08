import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import sharp from 'sharp'
import type {
  ImageGenerationSettings,
  ImageGenerationSettingsDraft,
  PermissionMode,
  ToolAttachment
} from '@shared/contracts'
import type { HuiDatabase } from '../db/database'
import type { SecretStore } from '../security/secret-store'
import type { ToolSpec } from '../tools/types'
import { isExternalToolPath, resolveToolPath } from '../tools/workspace'
import { fetchNetworkResource, readFetchBodyLimited } from '../web/safe-fetch'
import { analyzeImageQuality } from './image-quality'

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_IMAGE_API_BYTES = 40 * 1024 * 1024
const MAX_IMAGE_EDGE = 1024

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export class ImageManager {
  constructor(
    private readonly db: HuiDatabase,
    private readonly secrets: SecretStore,
    private readonly imageDir: string
  ) {}

  getSettings(): ImageGenerationSettings {
    return {
      baseUrl: this.db.getSetting('image.baseUrl') ?? 'https://api.openai.com/v1',
      model: this.db.getSetting('image.model') ?? 'gpt-image-1',
      defaultSize: this.db.getSetting('image.size') ?? '1024x1024',
      apiKeyConfigured: Boolean(this.db.getSetting('image.apiKeyEncrypted'))
    }
  }

  saveSettings(draft: ImageGenerationSettingsDraft): ImageGenerationSettings {
    const baseUrl = draft.baseUrl.trim() || 'https://api.openai.com/v1'
    const url = new URL(baseUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('图像 API 地址只支持 http 或 https')
    }
    if (!draft.model.trim()) throw new Error('请填写图像模型')
    this.db.setSetting('image.baseUrl', baseUrl.replace(/\/+$/, ''))
    this.db.setSetting('image.model', draft.model.trim())
    this.db.setSetting('image.size', draft.defaultSize.trim() || '1024x1024')
    if (draft.apiKey?.trim()) {
      this.db.setSetting(
        'image.apiKeyEncrypted',
        this.secrets.encrypt(draft.apiKey.trim())
      )
    }
    return this.getSettings()
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    const settings = this.getSettings()
    if (!settings.apiKeyConfigured) return { ok: false, message: '尚未配置图像 API Key' }
    const key = this.getApiKey()
    const response = await fetch(`${settings.baseUrl}/models`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000)
    }).catch((error: unknown) => {
      throw new Error(
        `无法连接图像 API：${error instanceof Error ? error.message : String(error)}`
      )
    })
    if (response.ok) return { ok: true, message: '图像 API 连接成功' }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: '图像 API 密钥无效或没有权限' }
    }
    return {
      ok: true,
      message: `图像 API 可访问（模型列表返回 HTTP ${response.status}，生成时仍会实际校验配置）`
    }
  }

  getTools(workspacePath: string | null, permissionMode: PermissionMode): ToolSpec[] {
    const fullAccess = permissionMode === 'full'
    const resolvePath = (
      input: Record<string, unknown>,
      key: string,
      forWrite: boolean,
      context?: { approved?: boolean; permissionMode?: PermissionMode }
    ) =>
      resolveToolPath(workspacePath, text(input[key], '.'), {
        fullAccess,
        allowExternal:
          fullAccess ||
          context?.permissionMode === 'full' ||
          context?.approved === true,
        forWrite
      })

    return [
      {
        name: 'read_image',
        accessKey: 'image:read',
        displayName: '读取图片',
        description:
          '读取工作区内的 PNG、JPEG、WebP 或 GIF，缩放后作为多模态图片返回。',
        source: 'image',
        risk: 'read',
        approval: 'dynamic',
        requiresApproval: (input) =>
          isExternalToolPath(
            workspacePath,
            text(inputObject(input).path, '.'),
            false
          ),
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '相对工作区的图片路径' }
          },
          required: ['path'],
          additionalProperties: false
        },
        describeInput: (input) =>
          `读取图片：${text(inputObject(input).path).slice(0, 240)}`,
        execute: async (input, context) => {
          const value = inputObject(input)
          const requested = text(value.path)
          if (!requested) throw new Error('缺少图片路径')
          const target = (await resolvePath(value, 'path', false, context)).target
          const info = await stat(target)
          if (!info.isFile()) throw new Error('目标不是文件')
          if (info.size > MAX_IMAGE_BYTES) throw new Error('图片超过 20 MiB')
          const extension = extname(target).toLowerCase()
          if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extension)) {
            throw new Error('仅支持 PNG、JPEG、WebP 或 GIF')
          }
          const bytes = await readFile(target)
          const quality = await analyzeImageQuality(bytes).catch(() => null)
          const attachment = await this.toAttachment(bytes)
          const qualityWarning =
            quality?.blank === true
              ? `\n警告：检测到图片近似全黑或纯色（亮度 ${Math.round(
                  quality.meanBrightness
                )}，色差 ${quality.maxChannelDeviation.toFixed(1)}）。这通常表示裁剪区域无效或页面尚未渲染；不要继续微调坐标重复裁剪同一截图，请改读原始附件或向用户报告。`
              : ''
          return {
            output: `已读取图片：${requested}（${info.size} 字节）${qualityWarning}`,
            attachments: [attachment]
          }
        }
      },
      {
        name: 'generate_image',
        accessKey: 'image:generate',
        displayName: '生成图片',
        description:
          '调用已配置的 OpenAI 兼容图像接口生成图片。该操作会产生网络请求和潜在费用。',
        source: 'image',
        risk: 'network',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: '图片提示词' },
            size: {
              type: 'string',
              description: '图片尺寸，例如 1024x1024；默认使用设置值'
            },
            outputPath: {
              type: 'string',
              description: '可选的工作区输出路径；默认保存到 HuiAgent 图片产物目录'
            }
          },
          required: ['prompt'],
          additionalProperties: false
        },
        describeInput: (input) => {
          const value = inputObject(input)
          return `生成图片：${text(value.prompt).slice(0, 240)}`
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const prompt = text(value.prompt).trim()
          if (!prompt) throw new Error('缺少图片提示词')
          const settings = this.getSettings()
          const key = this.getApiKey()
          if (!key) throw new Error('请先在设置中配置图像 API Key')
          const size = text(value.size, settings.defaultSize)
          const requestSignal = context?.signal
            ? AbortSignal.any([
                context.signal,
                AbortSignal.timeout(180_000)
              ])
            : AbortSignal.timeout(180_000)
          const response = await fetch(`${settings.baseUrl}/images/generations`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${key}`,
              'content-type': 'application/json'
            },
            body: JSON.stringify({
              model: settings.model,
              prompt,
              size,
              n: 1,
              response_format: 'b64_json'
            }),
            signal: requestSignal
          })
          const raw = (
            await readFetchBodyLimited(
              response,
              MAX_IMAGE_API_BYTES,
              '图片接口响应超过 40 MiB'
            )
          ).toString('utf8')
          if (!response.ok) {
            throw new Error(`图片生成失败：HTTP ${response.status}\n${raw.slice(0, 2_000)}`)
          }
          let payload: {
            data?: Array<{ b64_json?: string; url?: string }>
          }
          try {
            payload = JSON.parse(raw) as typeof payload
          } catch {
            throw new Error('图片接口返回了无效 JSON')
          }
          const item = payload.data?.[0]
          if (!item) throw new Error('图片接口没有返回结果')
          let bytes: Buffer
          if (item.b64_json) {
            bytes = Buffer.from(item.b64_json, 'base64')
          } else if (item.url) {
            const download = await fetchNetworkResource(item.url, {
              allowPrivateNetwork:
                this.db.getSetting('web.allowPrivateNetwork') === 'true',
              maxBytes: MAX_IMAGE_BYTES,
              timeoutMs: 60_000,
              tooLargeMessage: '生成图片超过 20 MiB',
              signal: context?.signal
            })
            if (download.status < 200 || download.status >= 300) {
              throw new Error(`图片下载失败：HTTP ${download.status}`)
            }
            bytes = download.body
          } else {
            throw new Error('图片接口返回既没有 b64_json 也没有 url')
          }
          if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('生成图片超过 20 MiB')

          let outputPath: string
          if (text(value.outputPath).trim()) {
            outputPath = (await resolvePath(value, 'outputPath', true, context)).target
          } else {
            await mkdir(this.imageDir, { recursive: true })
            outputPath = join(this.imageDir, `${randomUUID()}.png`)
          }
          await mkdir(dirname(outputPath), { recursive: true })
          const png = await sharp(bytes).png().toBuffer()
          await writeFile(outputPath, png)
          const attachment = await this.toAttachment(png)
          return {
            output: `图片已生成：${outputPath}`,
            attachments: [attachment]
          }
        }
      }
    ]
  }

  private async toAttachment(bytes: Buffer): Promise<ToolAttachment> {
    const output = await sharp(bytes, { animated: false })
      .rotate()
      .resize({
        width: MAX_IMAGE_EDGE,
        height: MAX_IMAGE_EDGE,
        fit: 'inside',
        withoutEnlargement: true
      })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer({ resolveWithObject: true })
    return {
      type: 'image',
      mimeType: 'image/jpeg',
      data: output.data.toString('base64'),
      width: output.info.width,
      height: output.info.height
    }
  }

  private getApiKey(): string {
    const encrypted = this.db.getSetting('image.apiKeyEncrypted')
    return encrypted ? this.secrets.decrypt(encrypted) : ''
  }
}
