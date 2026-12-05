import { mkdir, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import sharp from 'sharp'
import type { PermissionMode, ToolAttachment } from '@shared/contracts'
import type { ToolSpec } from '../tools/types'
import { isExternalToolPath, resolveToolPath } from '../tools/workspace'
import { runProcess } from '../runtime/process'

interface OfficeBridgeResult {
  ok: boolean
  result?: unknown
  error?: string
}

const MAX_ATTACHMENT_EDGE = 1600
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export class OfficeManager {
  constructor(
    private readonly runtimeRoot: string,
    private readonly bridgeScript: string,
    private readonly artifactsDir: string
  ) {}

  async extractText(path: string, maxChars = 100_000): Promise<string> {
    const raw = await this.callRaw('read', { path, maxChars })
    return typeof raw.result === 'string'
      ? raw.result
      : JSON.stringify(raw.result ?? '', null, 2)
  }

  getTools(workspacePath: string | null, permissionMode: PermissionMode): ToolSpec[] {
    const fullAccess = permissionMode === 'full'
    const resolvePath = (
      value: string,
      forWrite: boolean,
      context?: { approved?: boolean; permissionMode?: PermissionMode }
    ) =>
      resolveToolPath(workspacePath, value, {
        fullAccess,
        allowExternal:
          fullAccess ||
          context?.permissionMode === 'full' ||
          context?.approved === true,
        forWrite
      })

    return [
      {
        name: 'office_inspect',
        accessKey: 'office:inspect',
        displayName: '检查 Office 文档',
        description: '读取 docx、xlsx、pptx 或 PDF 的类型、大小和结构概览。',
        source: 'office',
        risk: 'read',
        approval: 'dynamic',
        requiresApproval: (input) =>
          isExternalToolPath(
            workspacePath,
            str(inputObject(input).path),
            false
          ),
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '相对工作区的文件路径' }
          },
          required: ['path'],
          additionalProperties: false
        },
        describeInput: (input) =>
          `检查文档：${str(inputObject(input).path).slice(0, 240)}`,
        execute: async (input, context) => {
          const value = inputObject(input)
          const target = (await resolvePath(str(value.path), false, context)).target
          return this.call('inspect', { path: target }, context?.signal)
        }
      },
      {
        name: 'office_read',
        accessKey: 'office:read',
        displayName: '读取 Office 文档',
        description:
          '提取 Word 段落和表格、Excel 单元格、PowerPoint 文本或 PDF 页面文本。',
        source: 'office',
        risk: 'read',
        approval: 'dynamic',
        requiresApproval: (input) =>
          isExternalToolPath(
            workspacePath,
            str(inputObject(input).path),
            false
          ),
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            sheet: { type: 'string', description: 'Excel 工作表名称，可选' },
            start: { type: 'integer', minimum: 1, description: 'PDF 起始页' },
            end: { type: 'integer', minimum: 1, description: 'PDF 结束页' },
            maxChars: {
              type: 'integer',
              minimum: 1000,
              maximum: 100000
            }
          },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const target = (await resolvePath(str(value.path), false, context)).target
          return this.call('read', { ...value, path: target }, context?.signal)
        }
      },
      {
        name: 'office_create',
        accessKey: 'office:create',
        displayName: '创建 Office 文档',
        description:
          '创建 docx、xlsx 或 pptx。docx 使用 content，xlsx 使用 sheets，pptx 使用 slides。',
        source: 'office',
        risk: 'write',
        approval: 'dynamic',
        requiresApproval: (input) =>
          isExternalToolPath(
            workspacePath,
            str(inputObject(input).path),
            true
          ),
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            kind: { type: 'string', enum: ['docx', 'xlsx', 'pptx'] },
            title: { type: 'string' },
            content: { type: 'string', description: 'docx 文本，空行分段' },
            sheets: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  rows: { type: 'array', items: { type: 'array' } }
                }
              }
            },
            slides: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  bullets: { type: 'array', items: { type: 'string' } }
                }
              }
            }
          },
          required: ['path', 'kind'],
          additionalProperties: false
        },
        describeInput: (input) => {
          const value = inputObject(input)
          return `创建 ${str(value.kind)}：${str(value.path)}`
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const target = (await resolvePath(str(value.path), true, context)).target
          await mkdir(dirname(target), { recursive: true })
          return this.call('create', { ...value, path: target }, context?.signal)
        }
      },
      {
        name: 'office_edit',
        accessKey: 'office:edit',
        displayName: '编辑 Office 文档',
        description:
          '在 docx 中替换或追加段落、在 xlsx 中设置单元格、在 pptx 中追加幻灯片。',
        source: 'office',
        risk: 'write',
        approval: 'dynamic',
        requiresApproval: (input) =>
          isExternalToolPath(
            workspacePath,
            str(inputObject(input).path),
            true
          ),
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            replacements: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  find: { type: 'string' },
                  replace: { type: 'string' }
                },
                required: ['find', 'replace']
              }
            },
            appendParagraphs: {
              type: 'array',
              items: { type: 'string' }
            },
            cells: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  sheet: { type: 'string' },
                  cell: { type: 'string' },
                  value: {}
                },
                required: ['sheet', 'cell', 'value']
              }
            },
            appendSlides: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  bullets: { type: 'array', items: { type: 'string' } }
                }
              }
            }
          },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const target = (await resolvePath(str(value.path), true, context)).target
          return this.call('edit', { ...value, path: target }, context?.signal)
        }
      },
      {
        name: 'office_convert',
        accessKey: 'office:convert',
        displayName: '转换 Office 文档',
        description: '使用 LibreOffice 将 Office 文档转换为 PDF。',
        source: 'office',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            outputPath: {
              type: 'string',
              description: '可选的 PDF 输出路径；默认保存到 HuiAgent 产物目录'
            }
          },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const source = (await resolvePath(str(value.path), false, context)).target
          const requestedOutput = str(value.outputPath)
          const output = requestedOutput
            ? (await resolvePath(requestedOutput, true, context)).target
            : join(this.artifactsDir, `${Date.now()}.pdf`)
          await mkdir(dirname(output), { recursive: true })
          const outputDir = dirname(output)
          const raw = await this.callRaw(
            'convert',
            {
              path: source,
              outputDir
            },
            context?.signal
          )
          const result = raw.result as { path?: string } | undefined
          if (!result?.path) throw new Error('转换没有返回输出文件')
          if (result.path !== output) {
            await rename(result.path, output)
          }
          return JSON.stringify({ ok: true, path: output }, null, 2)
        }
      },
      {
        name: 'office_render',
        accessKey: 'office:render',
        displayName: '渲染 Office 页面',
        description:
          '将 PDF 直接渲染为图片，或先用 LibreOffice 转换 Office 文件再渲染页面。',
        source: 'office',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            pages: {
              type: 'array',
              items: { type: 'integer', minimum: 1 },
              description: '要渲染的页码，最多 20 页'
            }
          },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const source = (await resolvePath(str(value.path), false, context)).target
          const outputDir = join(
            this.artifactsDir,
            `render-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          )
          await mkdir(outputDir, { recursive: true })
          const raw = await this.callRaw(
            'render',
            {
              path: source,
              pages: Array.isArray(value.pages) ? value.pages : [1],
              outputDir
            },
            context?.signal
          )
          const result = raw.result as { images?: string[] } | undefined
          const images = result?.images ?? []
          if (images.length === 0) throw new Error('没有生成页面图片')
          const attachments: ToolAttachment[] = []
          for (const imagePath of images) {
            const image = await sharp(imagePath)
              .rotate()
              .resize({
                width: MAX_ATTACHMENT_EDGE,
                height: MAX_ATTACHMENT_EDGE,
                fit: 'inside',
                withoutEnlargement: true
              })
              .png()
              .toBuffer({ resolveWithObject: true })
            if (image.data.byteLength > MAX_ATTACHMENT_BYTES) continue
            attachments.push({
              type: 'image',
              mimeType: 'image/png',
              data: image.data.toString('base64'),
              width: image.info.width,
              height: image.info.height
            })
          }
          return {
            output: `已渲染 ${attachments.length} 页\n${images.join('\n')}`,
            attachments
          }
        }
      }
    ]
  }

  private async call(
    action: string,
    input: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    const raw = await this.callRaw(action, input, signal)
    return JSON.stringify(raw, null, 2)
  }

  private async callRaw(
    action: string,
    input: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<OfficeBridgeResult> {
    const python = join(this.runtimeRoot, 'venv', 'Scripts', 'python.exe')
    try {
      await stat(python)
    } catch {
      throw new Error(
        'Office 运行时尚未安装。请先到“设置 → 能力”安装 Office 文档运行时。'
      )
    }
    const result = await runProcess(python, [this.bridgeScript], {
      timeoutMs: 180_000,
      maxOutputChars: 200_000,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      input: JSON.stringify({ action, ...input }),
      signal
    })
    let parsed: OfficeBridgeResult
    try {
      parsed = JSON.parse(result.stdout) as OfficeBridgeResult
    } catch {
      throw new Error(
        `Office 运行时返回了无效结果（退出码 ${result.code}）\n${result.stderr.slice(-4_000)}`
      )
    }
    if (!parsed.ok) throw new Error(parsed.error || 'Office 操作失败')
    return parsed
  }
}
