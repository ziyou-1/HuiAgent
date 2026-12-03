import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LspServerInfo } from '@shared/contracts'
import type { HuiDatabase } from '../db/database'
import type { ToolSpec } from '../tools/types'
import { relativeWorkspacePath, resolveInsideWorkspace } from '../tools/workspace'

interface ServerDefinition {
  id: string
  name: string
  languageId: string
  extensions: string[]
  bundled: boolean
  resolveCommand: () => Promise<{ command: string; args: string[]; env?: NodeJS.ProcessEnv } | null>
}

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id?: number | string | null
  method?: string
  result?: unknown
  error?: { code: number; message: string }
  params?: unknown
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface LspClient {
  process: ChildProcessWithoutNullStreams
  initialized: Promise<void>
  pending: Map<number, PendingRequest>
  diagnostics: Map<string, unknown[]>
  documents: Map<string, number>
  state: { nextId: number; closed: boolean }
  dispose: () => Promise<void>
}

interface PositionInput {
  path: string
  line: number
  character: number
}

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function uriToPath(uri: string): string {
  try {
    return decodeURIComponent(new URL(uri).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  } catch {
    return uri
  }
}

function languageForPath(path: string): string {
  const extension = extname(path).toLowerCase()
  if (['.ts', '.tsx', '.mts', '.cts'].includes(extension)) return 'typescript'
  if (['.js', '.jsx', '.mjs', '.cjs'].includes(extension)) {
    return extension === '.jsx' ? 'javascriptreact' : 'javascript'
  }
  if (extension === '.py') return 'python'
  if (extension === '.go') return 'go'
  if (extension === '.rs') return 'rust'
  return 'plaintext'
}

export class LspManager {
  private readonly clients = new Map<string, LspClient>()

  constructor(
    private readonly db: HuiDatabase,
    private readonly runtimesRoot: string
  ) {}

  async list(): Promise<LspServerInfo[]> {
    const result: LspServerInfo[] = []
    for (const definition of this.definitions()) {
      const command = await definition.resolveCommand()
      const enabled = this.db.getSetting(`lsp.enabled.${definition.id}`) !== 'false'
      result.push({
        id: definition.id,
        name: definition.name,
        languageId: definition.languageId,
        extensions: definition.extensions,
        command: command ? [command.command, ...command.args].join(' ') : '',
        args: command?.args ?? [],
        enabled,
        status: definition.bundled
          ? command
            ? 'bundled'
            : 'error'
          : command
            ? 'ready'
            : 'not-installed',
        lastError: command ? null : '语言服务器未安装',
        bundled: definition.bundled
      })
    }
    return result
  }

  async setEnabled(id: string, enabled: boolean): Promise<LspServerInfo> {
    this.definition(id)
    this.db.setSetting(`lsp.enabled.${id}`, enabled ? 'true' : 'false')
    if (!enabled) await this.stopServer(id)
    const item = (await this.list()).find((server) => server.id === id)
    if (!item) throw new Error('语言服务器不存在')
    return item
  }

  async restart(id: string): Promise<LspServerInfo> {
    this.definition(id)
    await this.stopServer(id)
    const item = (await this.list()).find((server) => server.id === id)
    if (!item) throw new Error('语言服务器不存在')
    return item
  }

  getTools(workspacePath: string | null): ToolSpec[] {
    if (!workspacePath) return []
    const positionTool = (
      name: string,
      displayName: string,
      description: string,
      method: 'definition' | 'references' | 'hover'
    ): ToolSpec => ({
      name,
      accessKey: `lsp:${method}`,
      displayName,
      description,
      source: 'lsp',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的文件路径' },
          line: { type: 'integer', minimum: 1, description: '从 1 开始的行号' },
          character: {
            type: 'integer',
            minimum: 1,
            description: '从 1 开始的列号'
          }
        },
        required: ['path', 'line', 'character'],
        additionalProperties: false
      },
      describeInput: (input) => {
        const value = inputObject(input)
        return `${displayName}：${str(value.path)}:${Number(value.line ?? 1)}:${Number(value.character ?? 1)}`
      },
      execute: async (input) => {
        const value = inputObject(input)
        const position = await this.preparePosition(workspacePath, value)
        const client = await this.getClient(workspacePath, position.path)
        if (method === 'definition') {
          const result = await this.request(client, 'textDocument/definition', {
            textDocument: { uri: pathToFileURL(position.path).toString() },
            position: { line: position.line - 1, character: position.character - 1 }
          })
          return this.formatLocations(workspacePath, result, '没有找到定义')
        }
        if (method === 'references') {
          const result = await this.request(client, 'textDocument/references', {
            textDocument: { uri: pathToFileURL(position.path).toString() },
            position: { line: position.line - 1, character: position.character - 1 },
            context: { includeDeclaration: true }
          })
          return this.formatLocations(workspacePath, result, '没有找到引用')
        }
        const result = await this.request(client, 'textDocument/hover', {
          textDocument: { uri: pathToFileURL(position.path).toString() },
          position: { line: position.line - 1, character: position.character - 1 }
        })
        const hover = result as { contents?: unknown } | null
        if (!hover?.contents) return '没有悬停信息'
        return JSON.stringify(hover.contents, null, 2)
      }
    })

    return [
      {
        name: 'lsp_diagnostics',
        accessKey: 'lsp:diagnostics',
        displayName: 'LSP 诊断',
        description: '获取指定文件的编译诊断和错误位置。',
        source: 'lsp',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '相对工作区的文件路径' }
          },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input) => {
          const relative = str(inputObject(input).path)
          const absolute = await resolveInsideWorkspace(workspacePath, relative)
          const client = await this.getClient(workspacePath, absolute)
          await this.openDocument(client, absolute)
          await new Promise((resolve) => setTimeout(resolve, 900))
          const diagnostics = client.diagnostics.get(absolute) ?? []
          return diagnostics.length > 0
            ? JSON.stringify(diagnostics, null, 2)
            : '没有诊断错误'
        }
      },
      positionTool(
        'lsp_definition',
        'LSP 跳转定义',
        '查找符号定义位置。',
        'definition'
      ),
      positionTool(
        'lsp_references',
        'LSP 查找引用',
        '查找符号在工作区中的引用位置。',
        'references'
      ),
      positionTool(
        'lsp_hover',
        'LSP 悬停信息',
        '读取符号类型和文档说明。',
        'hover'
      ),
      {
        name: 'lsp_symbols',
        accessKey: 'lsp:symbols',
        displayName: 'LSP 文件符号',
        description: '列出文件中的类、函数、变量等符号。',
        source: 'lsp',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '相对工作区的文件路径' }
          },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input) => {
          const relative = str(inputObject(input).path)
          const absolute = await resolveInsideWorkspace(workspacePath, relative)
          const client = await this.getClient(workspacePath, absolute)
          await this.openDocument(client, absolute)
          const result = await this.request(client, 'textDocument/documentSymbol', {
            textDocument: { uri: pathToFileURL(absolute).toString() }
          })
          return this.formatSymbols(result)
        }
      },
      {
        name: 'lsp_workspace_symbols',
        accessKey: 'lsp:workspace-symbols',
        displayName: 'LSP 工作区符号',
        description: '按名称搜索整个工作区中的符号。',
        source: 'lsp',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '符号名称或关键词' }
          },
          required: ['query'],
          additionalProperties: false
        },
        execute: async (input) => {
          const client = await this.getClient(
            workspacePath,
            workspacePath,
            'lsp-typescript'
          )
          const result = await this.request(client, 'workspace/symbol', {
            query: str(inputObject(input).query)
          })
          return this.formatSymbols(result, workspacePath)
        }
      },
      {
        name: 'lsp_restart',
        accessKey: 'lsp:restart',
        displayName: '重启语言服务器',
        description: '停止并重新启动当前工作区的语言服务器。',
        source: 'lsp',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        execute: async () => {
          for (const [key, client] of this.clients) {
            if (key.startsWith(`${workspacePath}|`)) {
              await client.dispose()
              this.clients.delete(key)
            }
          }
          return '语言服务器已停止，将在下次请求时重新启动'
        }
      }
    ]
  }

  async closeAll(): Promise<void> {
    const clients = [...this.clients.values()]
    this.clients.clear()
    await Promise.allSettled(clients.map((client) => client.dispose()))
  }

  private definitions(): ServerDefinition[] {
    const pythonRoot = join(this.runtimesRoot, 'lsp-python')
    const goRoot = join(this.runtimesRoot, 'lsp-go')
    const rustRoot = join(this.runtimesRoot, 'lsp-rust')
    return [
      {
        id: 'lsp-typescript',
        name: 'TypeScript / JavaScript',
        languageId: 'typescript',
        extensions: ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'],
        bundled: true,
        resolveCommand: async () => {
          try {
            return {
              command: process.execPath,
              args: [require.resolve('typescript-language-server/lib/cli.mjs'), '--stdio'],
              env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
            }
          } catch {
            return null
          }
        }
      },
      {
        id: 'lsp-python',
        name: 'Python',
        languageId: 'python',
        extensions: ['.py'],
        bundled: false,
        resolveCommand: async () => {
          const command = join(pythonRoot, 'venv', 'Scripts', 'pylsp.exe')
          return existsSync(command) ? { command, args: [] } : null
        }
      },
      {
        id: 'lsp-go',
        name: 'Go',
        languageId: 'go',
        extensions: ['.go'],
        bundled: false,
        resolveCommand: async () => {
          const command = join(goRoot, 'bin', 'gopls.exe')
          return existsSync(command) ? { command, args: [] } : null
        }
      },
      {
        id: 'lsp-rust',
        name: 'Rust',
        languageId: 'rust',
        extensions: ['.rs'],
        bundled: false,
        resolveCommand: async () => {
          const command = join(rustRoot, 'bin', 'rust-analyzer.exe')
          return existsSync(command) ? { command, args: [] } : null
        }
      }
    ]
  }

  private definition(id: string): ServerDefinition {
    const found = this.definitions().find((server) => server.id === id)
    if (!found) throw new Error(`未知语言服务器：${id}`)
    return found
  }

  private async getClient(
    workspacePath: string,
    filePath: string,
    serverId?: string
  ): Promise<LspClient> {
    const definition = serverId
      ? this.definition(serverId)
      : this.definitionForFile(filePath)
    if (this.db.getSetting(`lsp.enabled.${definition.id}`) === 'false') {
      throw new Error(`${definition.name} 语言服务器已停用`)
    }
    const key = `${workspacePath}|${definition.id}`
    const existing = this.clients.get(key)
    if (existing && !existing.state.closed) {
      await existing.initialized
      return existing
    }
    const resolved = await definition.resolveCommand()
    if (!resolved) throw new Error(`${definition.name} 语言服务器未安装`)
    const client = this.startClient(workspacePath, resolved)
    this.clients.set(key, client)
    try {
      await client.initialized
      return client
    } catch (error) {
      this.clients.delete(key)
      await client.dispose()
      throw error
    }
  }

  private definitionForFile(filePath: string): ServerDefinition {
    const extension = extname(filePath).toLowerCase()
    const found = this.definitions().find((server) =>
      server.extensions.includes(extension)
    )
    if (!found) throw new Error(`没有适用于 ${extension || '该文件'} 的语言服务器`)
    return found
  }

  private startClient(
    workspacePath: string,
    command: { command: string; args: string[]; env?: NodeJS.ProcessEnv }
  ): LspClient {
    const child = spawn(command.command, command.args, {
      cwd: workspacePath,
      env: command.env ?? process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const pending = new Map<number, PendingRequest>()
    const diagnostics = new Map<string, unknown[]>()
    const documents = new Map<string, number>()
    let nextId = 1
    let buffer = Buffer.alloc(0)
    let closed = false
    let stderr = ''
    const state = { nextId: 2, closed: false }

    const send = (message: object): void => {
      const body = JSON.stringify(message)
      child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`)
    }
    const request = (method: string, params: unknown): Promise<unknown> =>
      new Promise((resolve, reject) => {
        const id = nextId++
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`LSP 请求超时：${method}`))
        }, 20_000)
        pending.set(id, { resolve, reject, timer })
        send({ jsonrpc: '2.0', id, method, params })
      })
    const notify = (method: string, params: unknown): void => {
      send({ jsonrpc: '2.0', method, params })
    }

    const onMessage = (message: JsonRpcResponse): void => {
      if (message.id !== undefined && pending.has(Number(message.id))) {
        const item = pending.get(Number(message.id))!
        pending.delete(Number(message.id))
        clearTimeout(item.timer)
        if (message.error) item.reject(new Error(message.error.message))
        else item.resolve(message.result)
        return
      }
      if (message.method === 'textDocument/publishDiagnostics') {
        const params = message.params as
          | { uri?: string; diagnostics?: unknown[] }
          | undefined
        if (params?.uri) {
          diagnostics.set(uriToPath(params.uri), params.diagnostics ?? [])
        }
        return
      }
      if (message.id !== undefined && message.method) {
        send({
          jsonrpc: '2.0',
          id: message.id,
          result: null
        })
      }
    }

    child.stdout.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        const headerEnd = buffer.indexOf('\r\n\r\n')
        if (headerEnd < 0) return
        const header = buffer.subarray(0, headerEnd).toString('ascii')
        const match = /Content-Length:\s*(\d+)/i.exec(header)
        if (!match) {
          buffer = buffer.subarray(headerEnd + 4)
          continue
        }
        const length = Number(match[1])
        const total = headerEnd + 4 + length
        if (buffer.length < total) return
        const body = buffer.subarray(headerEnd + 4, total).toString('utf8')
        buffer = buffer.subarray(total)
        try {
          onMessage(JSON.parse(body) as JsonRpcResponse)
        } catch {
          // Ignore malformed notifications from third-party servers.
        }
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-4_000)
    })
    const rejectPending = (): void => {
      if (closed) return
      closed = true
      state.closed = true
      for (const item of pending.values()) {
        clearTimeout(item.timer)
        item.reject(new Error(`语言服务器已退出${stderr ? `：${stderr}` : ''}`))
      }
      pending.clear()
    }
    child.on('exit', rejectPending)
    child.on('error', rejectPending)

    const initialized = request('initialize', {
      processId: process.pid,
      rootUri: pathToFileURL(workspacePath).toString(),
      capabilities: {
        workspace: { configuration: false, workspaceFolders: false },
        textDocument: {
          hover: { contentFormat: ['markdown', 'plaintext'] },
          definition: {},
          references: {},
          documentSymbol: {},
          publishDiagnostics: {}
        }
      },
      workspaceFolders: [
        {
          uri: pathToFileURL(workspacePath).toString(),
          name: workspacePath.split(/[\\/]/).pop() ?? 'workspace'
        }
      ]
    }).then(() => {
      notify('initialized', {})
    })

    return {
      process: child,
      initialized,
      pending,
      diagnostics,
      documents,
      state,
      dispose: async () => {
        if (!closed) {
          try {
            await request('shutdown', {})
            notify('exit', {})
          } catch {
            // The server may already be gone.
          }
        }
        rejectPending()
        if (child.exitCode === null) {
          child.kill()
          await Promise.race([
            once(child, 'exit').then(() => undefined),
            new Promise<void>((resolve) => setTimeout(resolve, 1_500))
          ])
        }
      }
    }
  }

  private async request(
    client: LspClient,
    method: string,
    params: unknown
  ): Promise<unknown> {
    if (client.state.closed) throw new Error('语言服务器已退出')
    const id = client.state.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        client.pending.delete(id)
        reject(new Error(`LSP 请求超时：${method}`))
      }, 20_000)
      client.pending.set(id, { resolve, reject, timer })
      const body = JSON.stringify({ jsonrpc: '2.0', id, method, params })
      client.process.stdin.write(
        `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`
      )
    })
  }

  private async openDocument(client: LspClient, path: string): Promise<void> {
    const previous = client.documents.get(path) ?? 0
    const content = await readFile(path, 'utf8')
    const body = JSON.stringify({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: pathToFileURL(path).toString(),
          languageId: languageForPath(path),
          version: previous + 1,
          text: content
        }
      }
    })
    client.documents.set(path, previous + 1)
    client.process.stdin.write(
      `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`
    )
  }

  private async preparePosition(
    workspacePath: string,
    input: Record<string, unknown>
  ): Promise<PositionInput> {
    const path = await resolveInsideWorkspace(workspacePath, str(input.path))
    const line = Number(input.line)
    const character = Number(input.character)
    if (!Number.isInteger(line) || line < 1) throw new Error('line 必须是正整数')
    if (!Number.isInteger(character) || character < 1) {
      throw new Error('character 必须是正整数')
    }
    return { path, line, character }
  }

  private formatLocations(
    workspacePath: string,
    raw: unknown,
    emptyMessage: string
  ): string {
    const values = Array.isArray(raw) ? raw : raw ? [raw] : []
    if (values.length === 0) return emptyMessage
    const lines = values.slice(0, 100).map((item) => {
      const value = item as {
        uri?: string
        targetUri?: string
        range?: { start?: { line?: number; character?: number } }
        targetSelectionRange?: { start?: { line?: number; character?: number } }
      }
      const uri = value.uri ?? value.targetUri ?? ''
      const range = value.range ?? value.targetSelectionRange
      const line = (range?.start?.line ?? 0) + 1
      const character = (range?.start?.character ?? 0) + 1
      const absolute = uriToPath(uri)
      const relative = absolute.startsWith(workspacePath)
        ? relativeWorkspacePath(workspacePath, absolute)
        : absolute
      return `${relative}:${line}:${character}`
    })
    return lines.join('\n')
  }

  private formatSymbols(raw: unknown, workspacePath?: string): string {
    const values = Array.isArray(raw) ? raw : []
    if (values.length === 0) return '没有找到符号'
    const lines = values.slice(0, 200).map((item) => {
      const value = item as {
        name?: string
        kind?: number
        location?: { uri?: string; range?: { start?: { line?: number } } }
        range?: { start?: { line?: number } }
      }
      const line = (value.location?.range?.start?.line ?? value.range?.start?.line ?? 0) + 1
      const uri = value.location?.uri ?? ''
      const absolute = uriToPath(uri)
      const location =
        workspacePath && absolute.startsWith(workspacePath)
          ? `${relativeWorkspacePath(workspacePath, absolute)}:${line}`
          : absolute
      return `${value.name ?? '(未命名)'}  ${location}`.trim()
    })
    return lines.join('\n')
  }

  private async stopServer(id: string): Promise<void> {
    for (const [key, client] of this.clients) {
      if (key.endsWith(`|${id}`)) {
        this.clients.delete(key)
        await client.dispose()
      }
    }
  }
}
