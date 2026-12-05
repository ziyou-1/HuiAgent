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
  ownerSessionId: string
  buffer: string
  baseOffset: number
  pty: IPty | null
  child: ChildProcessWithoutNullStreams | null
  waiters: Set<PendingWait>
  logPath: string
  log: ReturnType<typeof createWriteStream>
}

interface StoredTerminalInfo extends TerminalSessionInfo {
  ownerSessionId?: string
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
  private readonly lastOpenByOwner = new Map<
    string,
    {
      cwd: string
      shell: string
      cols: number
      rows: number
      mode: 'pty' | 'pipe'
    }
  >()
  private readonly redirects = new Map<string, string>()
  private readonly pty = loadPty()

  constructor(private readonly root: string) {}

  async initialize(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    const index = join(this.root, 'sessions.json')
    if (!existsSync(index)) return
    try {
      const rows = JSON.parse(await readFile(index, 'utf8')) as StoredTerminalInfo[]
      for (const info of rows.slice(0, 100)) {
        if (info.status === 'running') {
          const { ownerSessionId, ...terminalInfo } = info
          this.sessions.set(info.id, {
            info: {
              ...terminalInfo,
              status: 'interrupted',
              pid: 0
            },
            ownerSessionId: ownerSessionId ?? '',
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

  listForSession(ownerSessionId: string): TerminalSessionInfo[] {
    return [...this.sessions.values()]
      .filter((item) => item.ownerSessionId === ownerSessionId)
      .map((item) => ({ ...item.info }))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  output(
    id: string,
    cursor = 0,
    ownerSessionId?: string
  ): { output: string; cursor: number } {
    const session = ownerSessionId
      ? this.requireOwned(id, ownerSessionId)
      : this.sessions.get(id)
    if (!session) throw new Error('终端会话不存在')
    const start = Math.max(session.baseOffset, Math.min(cursor, session.baseOffset + session.buffer.length))
    const offset = start - session.baseOffset
    const output = session.buffer.slice(offset, offset + MAX_TOOL_OUTPUT)
    return {
      output,
      cursor: start + output.length
    }
  }

  async terminate(id: string, ownerSessionId?: string): Promise<void> {
    const session = ownerSessionId
      ? this.requireOwned(id, ownerSessionId)
      : this.sessions.get(id)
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

  getTools(
    workspacePath: string | null,
    permissionMode: PermissionMode,
    ownerSessionId = ''
  ): ToolSpec[] {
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
      execute: async (input, context) => {
        const value = inputObject(input)
        const id = str(value.id)
        const cursor = Number(value.cursor ?? 0)
        const session = this.requireOwned(id, ownerSessionId)
        if (session?.info.status === 'running') {
          const current = this.output(id, cursor, ownerSessionId)
          if (current.output.length === 0) {
            await this.waitForOutput(
              session,
              Number(value.waitMs ?? 0),
              context?.signal
            )
          }
        }
        const result = this.output(id, cursor, ownerSessionId)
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
            this.open(ownerSessionId, {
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
        description:
          '向持久终端发送原始键盘输入或命令，末尾请按需包含换行。终端 ID 只在本次应用运行期间有效；传入已失效的 ID 时会自动重开终端并返回新的 id。',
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
          const requestedId = str(value.id)
          const data = str(value.data)
          let session: ManagedTerminal
          let reopened = false
          try {
            session = this.requireOwnedRunning(requestedId, ownerSessionId)
          } catch (error) {
            if (!this.canRecoverTerminal(requestedId, ownerSessionId)) throw error
            const recovered = await this.reopenTerminal(
              ownerSessionId,
              workspacePath
            )
            this.redirects.set(
              this.redirectKey(ownerSessionId, requestedId),
              recovered.id
            )
            this.trimRedirects()
            session = this.requireOwnedRunning(recovered.id, ownerSessionId)
            reopened = true
          }
          if (session.pty) session.pty.write(data)
          else session.child?.stdin.write(data)
          if (reopened) {
            return JSON.stringify(
              {
                id: session.info.id,
                reopened: true,
                written: data.length,
                message:
                  `旧终端 ${requestedId} 已失效，已自动重开并在新终端执行。` +
                  `后续 terminal_read / terminal_write 必须使用 id=${session.info.id}。`
              },
              null,
              2
            )
          }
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
          const session = this.requireOwnedRunning(str(value.id), ownerSessionId)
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
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false
        },
        execute: async (input) => {
          await this.terminate(str(inputObject(input).id), ownerSessionId)
          return '终端已终止'
        }
      },
      {
        name: 'terminal_list',
        accessKey: 'terminal:list',
        displayName: '列出终端',
        description: '列出当前会话中的终端和后台任务。',
        source: 'terminal',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        execute: async () =>
          JSON.stringify(this.listForSession(ownerSessionId), null, 2)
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
            this.startPipeJob(ownerSessionId, {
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
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false
        },
        execute: async (input) => {
          await this.terminate(str(inputObject(input).id), ownerSessionId)
          return '后台任务已终止'
        }
      },
      {
        name: 'job_list',
        accessKey: 'job:list',
        displayName: '列出后台任务',
        description: '列出当前会话的终端和后台任务。',
        source: 'terminal',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        execute: async () =>
          JSON.stringify(this.listForSession(ownerSessionId), null, 2)
      }
    ]
  }

  private open(ownerSessionId: string, input: {
    name: string
    cwd: string
    shell: string
    cols: number
    rows: number
    mode: 'pty' | 'pipe'
  }): TerminalSessionInfo {
    this.lastOpenByOwner.set(ownerSessionId, {
      cwd: input.cwd,
      shell: input.shell,
      cols: input.cols,
      rows: input.rows,
      mode: input.mode
    })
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
        ownerSessionId,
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
    return this.attachPipe(
      ownerSessionId,
      input.name,
      input.shell,
      input.cwd,
      child
    )
  }

  private startPipeJob(ownerSessionId: string, input: {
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
    return this.attachPipe(
      ownerSessionId,
      input.name,
      input.command,
      input.cwd,
      child
    )
  }

  private attachPipe(
    ownerSessionId: string,
    name: string,
    shell: string,
    cwd: string,
    child: ChildProcessWithoutNullStreams
  ): TerminalSessionInfo {
    const session = this.createSession({
      id: randomUUID(),
      ownerSessionId,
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
    ownerSessionId: string
    name: string
    mode: 'pty' | 'pipe'
    cwd: string
    pid: number
    shell: string
  }): ManagedTerminal {
    const now = new Date().toISOString()
    const logPath = join(this.root, `${input.id}.log`)
    const { ownerSessionId, ...infoInput } = input
    const session: ManagedTerminal = {
      info: {
        ...infoInput,
        status: 'running',
        createdAt: now,
        lastOutputAt: null,
        exitCode: null
      },
      ownerSessionId,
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

  private requireOwned(id: string, ownerSessionId: string): ManagedTerminal {
    const resolvedId =
      this.redirects.get(this.redirectKey(ownerSessionId, id)) ?? id
    const session = this.sessions.get(resolvedId)
    if (!session) {
      throw new Error(
        `终端会话不存在或已失效：${id}。终端 ID 只在当前 HuiAgent 运行期间有效，请调用 terminal_open 获取新终端。`
      )
    }
    if (session.ownerSessionId !== ownerSessionId) {
      throw new Error(`终端会话不属于当前会话：${id}`)
    }
    return session
  }

  private requireOwnedRunning(id: string, ownerSessionId: string): ManagedTerminal {
    const session = this.requireOwned(id, ownerSessionId)
    if (session.info.status !== 'running') {
      throw new Error(
        `终端会话已结束：${id}。终端 ID 只在当前 HuiAgent 运行期间有效，请调用 terminal_open 获取新终端。`
      )
    }
    return session
  }

  private canRecoverTerminal(id: string, ownerSessionId: string): boolean {
    const resolvedId =
      this.redirects.get(this.redirectKey(ownerSessionId, id)) ?? id
    const session = this.sessions.get(resolvedId)
    return !session || session.ownerSessionId === ownerSessionId
  }

  private async reopenTerminal(
    ownerSessionId: string,
    workspacePath: string | null
  ): Promise<TerminalSessionInfo> {
    const previous = this.lastOpenByOwner.get(ownerSessionId)
    const cwd =
      previous?.cwd ??
      workspacePath ??
      process.env.USERPROFILE ??
      process.cwd()
    const shell =
      previous?.shell ??
      ((await commandExists('pwsh')) ? 'pwsh.exe' : 'powershell.exe')
    return this.open(ownerSessionId, {
      name: '交互终端（自动恢复）',
      cwd,
      shell,
      cols: previous?.cols ?? 120,
      rows: previous?.rows ?? 30,
      mode: previous?.mode ?? (this.pty ? 'pty' : 'pipe')
    })
  }

  private redirectKey(ownerSessionId: string, id: string): string {
    return `${ownerSessionId}:${id}`
  }

  private trimRedirects(): void {
    while (this.redirects.size > 200) {
      const oldest = this.redirects.keys().next().value
      if (typeof oldest !== 'string') break
      this.redirects.delete(oldest)
    }
  }

  private async persist(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await writeFile(
      join(this.root, 'sessions.json'),
      JSON.stringify(
        [...this.sessions.values()].map((session) => ({
          ...session.info,
          ownerSessionId: session.ownerSessionId
        })),
        null,
        2
      ),
      'utf8'
    )
  }

  // Retained for future cursor waits without forced polling at the tool layer.
  private async waitForOutput(
    session: ManagedTerminal,
    ms: number,
    signal?: AbortSignal
  ): Promise<void> {
    if (ms <= 0) return
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(waiter.timer)
        session.waiters.delete(waiter)
        signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve()
      }
      const onAbort = (): void =>
        finish(new DOMException('Aborted', 'AbortError'))
      const waiter: PendingWait = {
        resolve: () => finish(),
        timer: setTimeout(() => finish(), ms)
      }
      session.waiters.add(waiter)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}
