import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { ToolSpec } from './types'
import { resolveInsideWorkspace } from './workspace'
import {
  COMMAND_TIMEOUT_MS,
  MAX_COMMAND_OUTPUT,
  MAX_FILE_BYTES
} from '@shared/defaults'

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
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

async function runCommand(workspacePath: string, command: string): Promise<string> {
  const script = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n${command}`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')

  return new Promise((resolve, reject) => {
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
      if (child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        })
      } else {
        child.kill()
      }
    }, COMMAND_TIMEOUT_MS)

    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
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

export function getLocalTools(workspacePath: string | null): ToolSpec[] {
  if (!workspacePath) return []

  return [
    {
      name: 'list_directory',
      displayName: '浏览工作区目录',
      description: '列出当前工作区中的文件和目录。路径必须位于工作区内。',
      source: 'local',
      risk: 'read',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的目录路径，默认 .' },
          depth: { type: 'integer', minimum: 1, maximum: 3, description: '递归深度，默认 1' }
        }
      },
      async execute(input) {
        const args = inputObject(input)
        const requested = textInput(args, 'path', '.') || '.'
        const depth = Math.min(3, Math.max(1, Number(args.depth ?? 1)))
        const target = await resolveInsideWorkspace(workspacePath, requested)
        const info = await stat(target)
        if (!info.isDirectory()) throw new Error('目标不是目录')
        const lines: string[] = [`工作区: ${workspacePath}`, `目录: ${requested}`]
        await listTree(workspacePath, target, 1, depth, lines, { remaining: 300 })
        return lines.join('\n')
      }
    },
    {
      name: 'read_file',
      displayName: '读取文件',
      description: '读取工作区内的 UTF-8 文本文件，可指定起止行。',
      source: 'local',
      risk: 'read',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的文件路径' },
          startLine: { type: 'integer', minimum: 1, description: '起始行，可选' },
          endLine: { type: 'integer', minimum: 1, description: '结束行，可选' }
        },
        required: ['path']
      },
      async execute(input) {
        const args = inputObject(input)
        const requested = textInput(args, 'path')
        if (!requested) throw new Error('缺少文件路径')
        const target = await resolveInsideWorkspace(workspacePath, requested)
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
      displayName: '写入文件',
      description: '在工作区内创建或覆盖 UTF-8 文本文件，并自动创建父目录。',
      source: 'local',
      risk: 'write',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的文件路径' },
          content: { type: 'string', description: '要写入的完整文件内容' }
        },
        required: ['path', 'content']
      },
      async execute(input) {
        const args = inputObject(input)
        const requested = textInput(args, 'path')
        const content = textInput(args, 'content')
        if (!requested) throw new Error('缺少文件路径')
        if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
          throw new Error('写入内容超过 1 MB')
        }
        const target = await resolveInsideWorkspace(workspacePath, requested, true)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, content, 'utf8')
        return `已写入 ${requested}（${Buffer.byteLength(content, 'utf8')} 字节）`
      }
    },
    {
      name: 'run_command',
      displayName: '执行 PowerShell 命令',
      description:
        '在当前工作区运行 PowerShell 命令。命令会完整展示给用户审批，默认超时 120 秒。',
      source: 'local',
      risk: 'execute',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的完整 PowerShell 命令' }
        },
        required: ['command']
      },
      async execute(input) {
        const args = inputObject(input)
        const command = textInput(args, 'command')
        if (!command.trim()) throw new Error('缺少命令')
        const target = await resolveInsideWorkspace(workspacePath, '.')
        try {
          await access(target, constants.R_OK)
        } catch {
          throw new Error('工作区不可访问')
        }
        return runCommand(target, command)
      }
    }
  ]
}
