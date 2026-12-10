import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import type { PermissionMode } from '@shared/contracts'
import type { ToolSpec } from './types'
import {
  isExternalToolPath,
  resolveToolPath
} from './workspace'
import {
  COMMAND_TIMEOUT_MS,
  MAX_COMMAND_OUTPUT,
  MAX_FILE_BYTES
} from '@shared/defaults'
import { abortError, terminateProcessTree } from '../runtime/process'
import { applyPatch, parsePatch, patchFilePaths } from './apply-patch'

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(
      typeof input === 'string'
        ? '工具参数 JSON 不完整或无效，通常表示单次输出被截断。请改用 apply_patch 分多次小补丁完成。'
        : '工具参数必须是对象'
    )
  }
  return input as Record<string, unknown>
}

function textInput(input: Record<string, unknown>, key: string, fallback = ''): string {
  const value = input[key]
  return typeof value === 'string' ? value : fallback
}

async function listTree(
  root: string,
  current: string,
  depth: number,
  maxDepth: number,
  lines: string[],
  budget: { remaining: number }
): Promise<void> {
  if (depth > maxDepth || budget.remaining <= 0) return
  const entries = await readdir(current, { withFileTypes: true })
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (budget.remaining-- <= 0) {
      lines.push('... 已截断')
      return
    }
    const fullPath = join(current, entry.name)
    const rel = relative(root, fullPath).split('\\').join('/')
    if (entry.isSymbolicLink()) {
      lines.push(`🔗 ${rel}`)
      continue
    }
    if (entry.isDirectory()) {
      lines.push(`📁 ${rel}/`)
      if (depth < maxDepth) {
        await listTree(root, fullPath, depth + 1, maxDepth, lines, budget)
      }
      continue
    }
    try {
      const info = await stat(fullPath)
      lines.push(`📄 ${rel} (${info.size} B)`)
    } catch {
      lines.push(`📄 ${rel}`)
    }
  }
}

async function runCommand(
  workspacePath: string,
  command: string,
  signal?: AbortSignal
): Promise<string> {
  const script = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n${command}`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        cwd: workspacePath,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let abortListener: (() => void) | null = null

    const append = (current: string, chunk: Buffer): string => {
      const next = current + chunk.toString('utf8')
      return next.length > MAX_COMMAND_OUTPUT ? next.slice(0, MAX_COMMAND_OUTPUT) : next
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
    }, COMMAND_TIMEOUT_MS)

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

    child.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(
        JSON.stringify(
          {
            exitCode: code,
            timedOut,
            stdout: stdout || '(无输出)',
            stderr: stderr || '(无错误输出)'
          },
          null,
          2
        )
      )
    })
  })
}

function todoTool(): ToolSpec {
  return {
    name: 'todo_write',
    displayName: '更新任务待办',
    description:
      '维护当前任务的结构化待办清单。多步骤、跨文件或需要长时间执行的任务应先建立清单，并在每一步完成后更新状态。最多一个事项处于 in_progress；这不是向用户提问的工具。',
    source: 'local',
    risk: 'read',
    approval: 'never',
    inputSchema: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              content: {
                type: 'string',
                description: '简洁、可验证的任务描述'
              },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'completed']
              }
            },
            required: ['content', 'status'],
            additionalProperties: false
          }
        }
      },
      required: ['todos'],
      additionalProperties: false
    },
    describeInput(input) {
      const args = inputObject(input)
      const todos = Array.isArray(args.todos) ? args.todos : []
      const completed = todos.filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          (item as Record<string, unknown>).status === 'completed'
      ).length
      return `更新待办：${completed}/${todos.length} 完成`
    },
    async execute(input) {
      const args = inputObject(input)
      if (!Array.isArray(args.todos) || args.todos.length === 0) {
        throw new Error('todos 必须是非空数组')
      }
      if (args.todos.length > 50) throw new Error('待办事项不能超过 50 条')
      const todos = args.todos.map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error(`第 ${index + 1} 条待办必须是对象`)
        }
        const value = item as Record<string, unknown>
        const content =
          typeof value.content === 'string' ? value.content.trim() : ''
        if (!content) throw new Error(`第 ${index + 1} 条待办缺少内容`)
        if (content.length > 500) {
          throw new Error(`第 ${index + 1} 条待办超过 500 字符`)
        }
        const status = value.status
        if (
          status !== 'pending' &&
          status !== 'in_progress' &&
          status !== 'completed'
        ) {
          throw new Error(`第 ${index + 1} 条待办状态无效`)
        }
        return { content, status }
      })
      if (
        todos.filter((item) => item.status === 'in_progress').length > 1
      ) {
        throw new Error('最多只能有一个待办处于 in_progress')
      }
      const completed = todos.filter(
        (item) => item.status === 'completed'
      ).length
      const lines = todos.map((item) => {
        const mark =
          item.status === 'completed'
            ? '[x]'
            : item.status === 'in_progress'
              ? '[~]'
              : '[ ]'
        return `${mark} ${item.content}`
      })
      return `待办事项（${completed}/${todos.length} 完成）\n${lines.join('\n')}`
    }
  }
}

function questionTool(): ToolSpec {
  return {
    name: 'ask_user_question',
    displayName: '询问用户',
    description:
      '暂停当前任务，向用户提出一个结构化的澄清或决策问题，并等待回答后继续。只在信息缺失、存在互斥方案或需要用户确认时使用；不要用它询问审批，也不要一次提出多个问题。',
    source: 'local',
    risk: 'read',
    approval: 'never',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: '需要用户回答的单个问题'
        },
        header: {
          type: 'string',
          description: '可选短标题，最多 20 字符'
        },
        options: {
          type: 'array',
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '选项文本' },
              description: {
                type: 'string',
                description: '选项影响和取舍说明'
              }
            },
            required: ['label'],
            additionalProperties: false
          }
        },
        allowOther: {
          type: 'boolean',
          description: '是否允许自由输入，默认 true'
        }
      },
      required: ['question'],
      additionalProperties: false
    },
    describeInput(input) {
      const args = inputObject(input)
      const question = textInput(args, 'question').replace(/\s+/g, ' ')
      return `询问用户：${question.slice(0, 120)}`
    },
    async execute(input, context) {
      const args = inputObject(input)
      const question = textInput(args, 'question').trim()
      if (!question) throw new Error('缺少问题内容')
      if (question.length > 2_000) throw new Error('问题不能超过 2000 字符')
      const header = textInput(args, 'header').trim()
      if (header.length > 20) throw new Error('问题标题不能超过 20 字符')
      const rawOptions = Array.isArray(args.options) ? args.options : []
      if (rawOptions.length > 3) throw new Error('最多提供 3 个选项')
      const options = rawOptions.map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error(`第 ${index + 1} 个选项必须是对象`)
        }
        const value = item as Record<string, unknown>
        const label =
          typeof value.label === 'string' ? value.label.trim() : ''
        if (!label) throw new Error(`第 ${index + 1} 个选项缺少文本`)
        if (label.length > 80) {
          throw new Error(`第 ${index + 1} 个选项超过 80 字符`)
        }
        const description =
          typeof value.description === 'string'
            ? value.description.trim().slice(0, 300)
            : undefined
        return { label, description }
      })
      const allowOther = options.length === 0 || args.allowOther !== false
      if (!context?.onQuestion) {
        throw new Error('当前环境不支持向用户提问')
      }
      const answer = await context.onQuestion({
        question,
        header: header || undefined,
        options: options.length > 0 ? options : undefined,
        allowOther
      })
      if (answer === null) {
        throw new Error('用户未在有效时间内回答')
      }
      return `用户回答：${answer}`
    }
  }
}

export function getLocalTools(
  workspacePath: string | null,
  permissionMode: PermissionMode = 'ask'
): ToolSpec[] {
  const fullAccess = permissionMode === 'full'
  if (!workspacePath && !fullAccess) return [todoTool(), questionTool()]

  const resolvePath = async (
    input: Record<string, unknown>,
    key: string,
    forWrite: boolean,
    context?: { approved?: boolean; permissionMode?: PermissionMode },
    explicitPath?: string
  ) =>
    resolveToolPath(workspacePath, explicitPath ?? textInput(input, key, '.'), {
      fullAccess,
      allowExternal:
        fullAccess ||
        context?.permissionMode === 'full' ||
        context?.approved === true,
      forWrite
    })

  const requiresExternalApproval = async (
    input: unknown,
    key: string,
    forWrite: boolean
  ): Promise<boolean> =>
    isExternalToolPath(
      workspacePath,
      textInput(inputObject(input), key, '.'),
      forWrite
    )

  return [
    todoTool(),
    questionTool(),
    {
      name: 'list_directory',
      displayName: '浏览工作区目录',
      description:
        '列出当前工作区中的文件和目录。工作区外路径仅在获得本次批准或完全访问模式下可用。',
      source: 'local',
      risk: 'read',
      approval: 'dynamic',
      requiresApproval: (input) =>
        requiresExternalApproval(input, 'path', false),
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的目录路径，默认 .' },
          depth: { type: 'integer', minimum: 1, maximum: 3, description: '递归深度，默认 1' }
        }
      },
      async execute(input, context) {
        const args = inputObject(input)
        const requested = textInput(args, 'path', '.') || '.'
        const depth = Math.min(3, Math.max(1, Number(args.depth ?? 1)))
        const resolved = await resolvePath(args, 'path', false, context)
        const target = resolved.target
        const info = await stat(target)
        if (!info.isDirectory()) throw new Error('目标不是目录')
        const base = workspacePath ?? homedir()
        const lines: string[] = [`工作区: ${base}`, `目录: ${requested}`]
        await listTree(base, target, 1, depth, lines, { remaining: 300 })
        return lines.join('\n')
      }
    },
    {
      name: 'read_file',
      displayName: '读取文件',
      description:
        '读取 UTF-8 文本文件，可指定起止行。工作区外文件仅在获得本次批准或完全访问模式下可用。',
      source: 'local',
      risk: 'read',
      approval: 'dynamic',
      requiresApproval: (input) =>
        requiresExternalApproval(input, 'path', false),
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的文件路径' },
          startLine: { type: 'integer', minimum: 1, description: '起始行，可选' },
          endLine: { type: 'integer', minimum: 1, description: '结束行，可选' }
        },
        required: ['path']
      },
      async execute(input, context) {
        const args = inputObject(input)
        const requested = textInput(args, 'path')
        if (!requested) throw new Error('缺少文件路径')
        const target = (await resolvePath(args, 'path', false, context)).target
        const info = await stat(target)
        if (!info.isFile()) throw new Error('目标不是文件')
        if (info.size > MAX_FILE_BYTES) throw new Error('文件超过 1 MB，暂不支持读取')
        const raw = await readFile(target, 'utf8')
        const lines = raw.split(/\r?\n/)
        const start = Math.max(1, Number(args.startLine ?? 1))
        const end = Math.min(lines.length, Number(args.endLine ?? lines.length))
        if (start > end) throw new Error('起始行不能大于结束行')
        return `文件: ${requested}\n行: ${start}-${end}/${lines.length}\n\n${lines
          .slice(start - 1, end)
          .join('\n')}`
      }
    },
    {
      name: 'write_file',
      displayName: '创建新文件',
      description:
        '创建全新的 UTF-8 文本文件并自动创建父目录。已有文件不能覆盖；修改现有文件必须使用 apply_patch。工作区外写入仅在获得本次批准或完全访问模式下可用。',
      source: 'local',
      risk: 'write',
      approval: 'dynamic',
      requiresApproval: (input) =>
        requiresExternalApproval(input, 'path', true),
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的文件路径' },
          content: { type: 'string', description: '要写入的完整文件内容' }
        },
        required: ['path', 'content']
      },
      async execute(input, context) {
        const args = inputObject(input)
        const requested = textInput(args, 'path')
        const content = textInput(args, 'content')
        if (!requested) throw new Error('缺少文件路径')
        if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
          throw new Error('写入内容超过 1 MB')
        }
        const target = (await resolvePath(args, 'path', true, context)).target
        const existing = await stat(target).catch(() => null)
        if (existing) {
          throw new Error(
            `目标文件已存在：${requested}。请使用 apply_patch 做最小修改，不要整文件覆盖。`
          )
        }
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, content, 'utf8')
        return `已写入 ${requested}（${Buffer.byteLength(content, 'utf8')} 字节）`
      }
    },
    {
      name: 'apply_patch',
      displayName: '应用代码补丁',
      description:
        '用受控的 Begin/Update/Delete Patch 格式修改工作区文件。支持新增、更新、删除和移动文件；补丁上下文必须与当前文件完全匹配，避免整文件覆盖。格式示例：\n*** Begin Patch\n*** Update File: src/app.ts\n@@ function main()\n-  old\n+  new\n*** Add File: src/new.ts\n+export {}\n*** End Patch',
      source: 'local',
      risk: 'write',
      approval: 'dynamic',
      requiresApproval: async (input) => {
        const args = inputObject(input)
        const patch = textInput(args, 'patch')
        if (!patch) return false
        let paths: string[]
        try {
          paths = patchFilePaths(patch)
        } catch {
          return false
        }
        for (const path of paths) {
          if (await isExternalToolPath(workspacePath, path, true)) return true
        }
        return false
      },
      inputSchema: {
        type: 'object',
        properties: {
          patch: {
            type: 'string',
            description:
              '以 *** Begin Patch 开头、*** End Patch 结尾的补丁文本'
          }
        },
        required: ['patch'],
        additionalProperties: false
      },
      describeInput(input) {
        const args = inputObject(input)
        try {
          const patches = parsePatch(textInput(args, 'patch'))
          const paths = patches.map((item) => item.path)
          return `应用补丁：${paths.slice(0, 4).join('、')}${
            paths.length > 4 ? ` 等 ${paths.length} 个文件` : ''
          }`
        } catch {
          return '应用代码补丁'
        }
      },
      async execute(input, context) {
        const args = inputObject(input)
        const patch = textInput(args, 'patch')
        if (!patch) throw new Error('缺少 patch')
        return applyPatch(patch, async (path, forWrite) => {
          const resolved = await resolvePath(
            args,
            'patch',
            forWrite,
            context,
            path
          )
          return resolved.target
        })
      }
    },
    {
      name: 'run_command',
      displayName: '执行 PowerShell 命令',
      description:
        '在当前工作区运行 PowerShell 命令。命令会完整展示给用户审批，默认超时 120 秒；完全访问模式下以用户主目录为默认目录。',
      source: 'local',
      risk: 'execute',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的完整 PowerShell 命令' }
        },
        required: ['command']
      },
      describeInput(input) {
        const args = input as Record<string, unknown>
        return `执行命令：${textInput(args, 'command').slice(0, 240)}`
      },
      async execute(input, context) {
        const args = inputObject(input)
        const command = textInput(args, 'command')
        if (!command.trim()) throw new Error('缺少命令')
        const target =
          workspacePath ??
          (fullAccess || context?.permissionMode === 'full' ? homedir() : null)
        if (!target) throw new Error('请先在设置中选择工作区')
        try {
          await access(target, constants.R_OK)
        } catch {
          throw new Error('工作区不可访问')
        }
        let exitCode: number | null = null
        let timedOut = false
        let outputChars = 0
        let error: string | null = null
        try {
          const result = await runCommand(target, command, context?.signal)
          const parsed = JSON.parse(result) as {
            exitCode?: number | null
            timedOut?: boolean
            stdout?: string
            stderr?: string
          }
          exitCode = typeof parsed.exitCode === 'number' ? parsed.exitCode : null
          timedOut = Boolean(parsed.timedOut)
          outputChars =
            (parsed.stdout?.length ?? 0) + (parsed.stderr?.length ?? 0)
          return result
        } catch (caught) {
          error = caught instanceof Error ? caught.message : String(caught)
          throw caught
        } finally {
          if (context?.auditCommand) {
            await context.auditCommand({
              command,
              workspace: target,
              permissionMode: context.permissionMode ?? 'ask',
              exitCode,
              timedOut,
              outputChars,
              error
            })
          }
        }
      }
    }
  ]
}
