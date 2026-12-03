import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { IPty } from 'node-pty'
import type { PermissionMode, TerminalSessionInfo } from '@shared/contracts'
import type { ToolSpec } from '../tools/types'
import { resolveToolPath } from '../tools/workspace'
import { commandExists } from '../runtime/process'

interface PendingWait {
  resolve: () => void
  timer: NodeJS.Timeout
}

interface ManagedTerminal {
  info: TerminalSessionInfo
  buffer: string
  baseOffset: number
  pty: IPty | null
  child: ChildProcessWithoutNullStreams | null
  waiters: Set<PendingWait>
  logPath: string
  log: ReturnType<typeof createWriteStream>
}

const MAX_BUFFER_CHARS = 2 * 1024 * 1024
const MAX_TOOL_OUTPUT = 50 * 1024

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function loadPty(): typeof import('node-pty') | null {
  try {
    return createRequire(__filename)('node-pty') as typeof import('node-pty')
  } catch {
    return null
  }
}

export class TerminalManager {
  private readonly sessions = new Map<string, ManagedTerminal>()
  private readonly pty = loadPty()

  constructor(private readonly root: string) {}

  async initialize(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    const index = join(this.root, 'sessions.json')
    if (!existsSync(index)) return
    try {
      const rows = JSON.parse(await readFile(index, 'utf8')) as TerminalSessionInfo[]
      for (const info of rows.slice(0, 100)) {
        if (info.status === 'running') {
          this.sessions.set(info.id, {
            info: {
              ...info,
              status: 'interrupted',
              pid: 0
            },
            buffer: '',
            baseOffset: 0,
            pty: null,
            child: null,
            waiters: new Set(),
            logPath: join(this.root, `${info.id}.log`),
            log: createWriteStream(join(this.root, `${info.id}.log`), {
              flags: 'a'
            })
          })
        }
      }
      await this.persist()
    } catch {
      // A damaged index must not prevent the application from starting.
    }
  }

  list(): TerminalSessionInfo[] {
    return [...this.sessions.values()]
      .map((item) => ({ ...item.info }))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  output(id: string, cursor = 0): { output: string; cursor: number } {
    const session = this.sessions.get(id)
    if (!session) throw new Error('终端会话不存在')
    const start = Math.max(session.baseOffset, Math.min(cursor, session.baseOffset + session.buffer.length))
    const offset = start - session.baseOffset
    const output = session.buffer.slice(offset, offset + MAX_TOOL_OUTPUT)
    return {
      output,
      cursor: start + output.length
    }
  }

  async terminate(id: string): Promise<void> {
    const session = this.sessions.get(id)
    if (!session) throw new Error('终端会话不存在')
    this.kill(session)
  }

  async closeAll(): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.info.status === 'running') this.kill(session)
      session.log.end()
    }
    await this.persist().catch(() => undefined)
  }

  getTools(workspacePath: string | null, permissionMode: PermissionMode): ToolSpec[] {
    const fullAccess = permissionMode === 'full'
    const resolveCwd = async (
      value: string,
      context?: { approved?: boolean; permissionMode?: PermissionMode }
    ): Promise<string> => {
      if (!value.trim()) {
        return workspacePath ?? process.cwd()
      }
      return (
        await resolveToolPath(workspacePath, value, {
          fullAccess,
          allowExternal:
            fullAccess ||
            context?.permissionMode === 'full' ||
            context?.approved === true,
          forWrite: false
        })
      ).target
    }

    const readTool = (
      name: string,
      displayName: string,
      description: string,
      accessKey: string
    ): ToolSpec => ({
      name,
      accessKey,
      displayName,
      description,
      source: 'terminal',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '终端会话 ID' },
          cursor: { type: 'integer', minimum: 0, description: '上次返回的 cursor' },
          waitMs: {
            type: 'integer',
            minimum: 0,
            maximum: 30000,
            description: '最多等待新输出多少毫秒'
          }
        },
        required: ['id'],
        additionalProperties: false
      },
      execute: async (input) => {
        const value = inputObject(input)
        const id = str(value.id)
        const cursor = Number(value.cursor ?? 0)
        const session = this.sessions.get(id)
        if (session?.info.status === 'running') {
          const current = this.output(id, cursor)
          if (current.output.length === 0) {
            await this.waitForOutput(session, Number(value.waitMs ?? 0))
          }
        }
        const result = this.output(id, cursor)
        return JSON.stringify(result, null, 2)
      }
    })

    return [
      {
        name: 'terminal_open',
        accessKey: 'terminal:open',
        displayName: '打开终端',
        description:
          '打开持久 PowerShell 会话。优先使用真 PTY，原生模块不可用时降级为管道模式。',
        source: 'terminal',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            shell: {
              type: 'string',
              description: '可选 shell 命令，默认自动选择 pwsh 或 powershell'
            },
            cwd: { type: 'string', description: '相对工作区的启动目录' },
            cols: { type: 'integer', minimum: 20, maximum: 400 },
            rows: { type: 'integer', minimum: 5, maximum: 200 },
            mode: {
              type: 'string',
              enum: ['auto', 'pty', 'pipe'],
              description: '默认 auto'
            }
          },
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const cwd = await resolveCwd(str(value.cwd), context)
          const shell =
            str(value.shell) ||
            ((await commandExists('pwsh')) ? 'pwsh.exe' : 'powershell.exe')
          const requested = str(value.mode, 'auto')
          return JSON.stringify(
            this.open({
              name: '交互终端',
              cwd,
              shell,
              cols: Number(value.cols ?? 120),
              rows: Number(value.rows ?? 30),
              mode:
                requested === 'pipe'
                  ? 'pipe'
                  : requested === 'pty'
                    ? this.pty
                      ? 'pty'
                      : 'pipe'
                    : this.pty
                      ? 'pty'
                      : 'pipe'
            }),
            null,
            2
          )
        }
      },
      {
        name: 'terminal_write',
        accessKey: 'terminal:write',
        displayName: '写入终端',
        description: '向持久终端发送原始键盘输入或命令，末尾请按需包含换行。',
        source: 'terminal',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            data: { type: 'string', description: '要写入终端的文本' }
          },
          required: ['id', 'data'],
          additionalProperties: false
        },
        describeInput: (input) => {
          const value = inputObject(input)
          return `终端输入：${str(value.data).slice(0, 200)}`
        },
        execute: async (input) => {
          const value = inputObject(input)
          const session = this.requireRunning(str(value.id))
          const data = str(value.data)
          if (session.pty) session.pty.write(data)
          else session.child?.stdin.write(data)
          return `已写入 ${data.length} 个字符`
        }
      },
      readTool(
        'terminal_read',
        '读取终端输出',
        '增量读取持久终端输出并返回新的 cursor。',
        'terminal:read'
      ),
      {
        name: 'terminal_resize',
        accessKey: 'terminal:resize',
        displayName: '调整终端尺寸',
        description: '调整 PTY 终端列数和行数。',
        source: 'terminal',
        risk: 'execute',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            cols: { type: 'integer', minimum: 20, maximum: 400 },
            rows: { type: 'integer', minimum: 5, maximum: 200 }
          },
          required: ['id', 'cols', 'rows'],
          additionalProperties: false
        },
        execute: async (input) => {
          const value = inputObject(input)
          const session = this.requireRunning(str(value.id))
          if (!session.pty) return '当前为管道模式，不支持调整 TTY 尺寸'
          session.pty.resize(Number(value.cols), Number(value.rows))
          return '终端尺寸已更新'
        }
      },
      {
        name: 'terminal_close',
        accessKey: 'terminal:close',
        displayName: '关闭终端',
        description: '终止并关闭指定终端会话。',
        source: 'terminal',
        risk: 'execute',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false
        },
        execute: async (input) => {
          this.terminate(str(inputObject(input).id))
          return '终端已终止'
        }
      },
      {
        name: 'terminal_list',
        accessKey: 'terminal:list',
        displayName: '列出终端',
        description: '列出当前应用中的所有终端和后台任务。',
        source: 'terminal',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        execute: async () => JSON.stringify(this.list(), null, 2)
      },
      {
        name: 'job_start',
        accessKey: 'job:start',
        displayName: '启动后台任务',
        description:
          '以管道模式启动无交互后台进程，适合构建、测试和长时间脚本。应用退出时任务会终止。',
        source: 'terminal',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            command: { type: 'string', description: '可执行文件或命令' },
            args: { type: 'array', items: { type: 'string' } },
            cwd: { type: 'string' }
          },
          required: ['command'],
          additionalProperties: false
        },
        describeInput: (input) => {
          const value = inputObject(input)
          return `后台任务：${str(value.command)} ${Array.isArray(value.args) ? value.args.join(' ') : ''}`.trim()
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const command = str(value.command)
          if (!command) throw new Error('缺少命令')
          const cwd = await resolveCwd(str(value.cwd), context)
          const args = Array.isArray(value.args)
            ? value.args.filter((item): item is string => typeof item === 'string')
            : []
          return JSON.stringify(
            this.startPipeJob({
              name: command,
              command,
              args,
              cwd
            }),
            null,
            2
          )
        }
      },
      readTool(
        'job_output',
        '读取后台任务输出',
        '增量读取后台任务输出。',
        'job:output'
      ),
      {
        name: 'job_stop',
        accessKey: 'job:stop',
        displayName: '停止后台任务',
        description: '终止指定后台任务。',
        source: 'terminal',
        risk: 'execute',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false
        },
        execute: async (input) => {
          this.terminate(str(inputObject(input).id))
          return '后台任务已终止'
        }
      },
      {
        name: 'job_list',
        accessKey: 'job:list',
        displayName: '列出后台任务',
        description: '列出当前终端和后台任务。',
        source: 'terminal',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        execute: async () => JSON.stringify(this.list(), null, 2)
      }
    ]
  }

  private open(input: {
    name: string
    cwd: string
    shell: string
    cols: number
    rows: number
    mode: 'pty' | 'pipe'
  }): TerminalSessionInfo {
    if (input.mode === 'pty' && this.pty) {
      const id = randomUUID()
      const pty = this.pty.spawn(input.shell, [], {
        name: 'xterm-256color',
        cols: input.cols,
        rows: input.rows,
        cwd: input.cwd,
        env: process.env as Record<string, string>
      })
      const session = this.createSession({
        id,
        name: input.name,
        mode: 'pty',
        cwd: input.cwd,
        pid: pty.pid,
        shell: input.shell
      })
      session.pty = pty
      pty.onData((data) => this.append(session, data))
      pty.onExit(({ exitCode }) => this.finish(session, exitCode))
      return session.info
    }
    const args =
      process.platform === 'win32'
        ? ['-NoLogo', '-NoProfile', '-Command', '-']
        : ['-i']
    const child = spawn(input.shell, args, {
      cwd: input.cwd,
      env: process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    return this.attachPipe(input.name, input.shell, input.cwd, child)
  }

  private startPipeJob(input: {
    name: string
    command: string
    args: string[]
    cwd: string
  }): TerminalSessionInfo {
    const child = spawn(input.command, input.args, {
      cwd: input.cwd,
      env: process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    return this.attachPipe(input.name, input.command, input.cwd, child)
  }

  private attachPipe(
    name: string,
    shell: string,
    cwd: string,
    child: ChildProcessWithoutNullStreams
  ): TerminalSessionInfo {
    const session = this.createSession({
      id: randomUUID(),
      name,
      mode: 'pipe',
      cwd,
      pid: child.pid ?? 0,
      shell
    })
    session.child = child
    child.stdout.on('data', (chunk: Buffer) => this.append(session, chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => this.append(session, chunk.toString('utf8')))
    child.on('exit', (code) => this.finish(session, code))
    child.on('error', () => this.finish(session, null))
    return session.info
  }

  private createSession(input: {
    id: string
    name: string
    mode: 'pty' | 'pipe'
    cwd: string
    pid: number
    shell: string
  }): ManagedTerminal {
    const now = new Date().toISOString()
    const logPath = join(this.root, `${input.id}.log`)
    const session: ManagedTerminal = {
      info: {
        ...input,
        status: 'running',
        createdAt: now,
        lastOutputAt: null,
        exitCode: null
      },
      buffer: '',
      baseOffset: 0,
      pty: null,
      child: null,
      waiters: new Set(),
      logPath,
      log: createWriteStream(logPath, { flags: 'a' })
    }
    this.sessions.set(input.id, session)
    void this.persist()
    return session
  }

  private append(session: ManagedTerminal, data: string): void {
    if (!data) return
    session.buffer += data
    if (session.buffer.length > MAX_BUFFER_CHARS) {
      const remove = session.buffer.length - MAX_BUFFER_CHARS
      session.buffer = session.buffer.slice(remove)
      session.baseOffset += remove
    }
    session.info.lastOutputAt = new Date().toISOString()
    session.log.write(data)
    for (const waiter of session.waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve()
    }
    session.waiters.clear()
  }

  private finish(session: ManagedTerminal, exitCode: number | null): void {
    if (session.info.status !== 'running') return
    session.info.status = session.info.status === 'running' ? 'exited' : session.info.status
    session.info.exitCode = exitCode
    session.log.end()
    for (const waiter of session.waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve()
    }
    session.waiters.clear()
    void this.persist()
  }

  private kill(session: ManagedTerminal): void {
    if (session.info.status !== 'running') return
    session.info.status = 'terminated'
    if (session.pty) session.pty.kill()
    else if (session.info.pid > 0) {
      spawn('taskkill', ['/pid', String(session.info.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
    } else {
      session.child?.kill()
    }
    session.log.end()
    void this.persist()
  }

  private requireRunning(id: string): ManagedTerminal {
    const session = this.sessions.get(id)
    if (!session) throw new Error('终端会话不存在')
    if (session.info.status !== 'running') throw new Error('终端会话已结束')
    return session
  }

  private async persist(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await writeFile(
      join(this.root, 'sessions.json'),
      JSON.stringify(this.list(), null, 2),
      'utf8'
    )
  }

  // Retained for future cursor waits without forced polling at the tool layer.
  private async waitForOutput(session: ManagedTerminal, ms: number): Promise<void> {
    if (ms <= 0) return
    await new Promise<void>((resolve) => {
      const waiter: PendingWait = {
        resolve,
        timer: setTimeout(() => {
          session.waiters.delete(waiter)
          resolve()
        }, ms)
      }
      session.waiters.add(waiter)
    })
  }
}
