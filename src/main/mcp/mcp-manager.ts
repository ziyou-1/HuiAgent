import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { McpServer, McpServerDraft, McpToolInfo } from '@shared/contracts'
import {
  APP_VERSION,
  MCP_CALL_TIMEOUT_MS,
  MCP_CONNECT_TIMEOUT_MS
} from '@shared/defaults'
import type { HuiDatabase, McpServerRecord } from '../db/database'
import type { SecretStore } from '../security/secret-store'
import type { ToolSpec } from '../tools/types'
import { abortError } from '../runtime/process'

interface ConnectedServer {
  record: McpServerRecord
  client: Client
  status: 'connected' | 'error'
  lastError: string | null
  tools: Array<{
    providerName: string
    name: string
    description?: string
    inputSchema: Record<string, unknown>
  }>
}

interface ToolRoute {
  serverId: string
  name: string
  providerName: string
}

function parseKeyValueText(text: string | undefined): Record<string, string> {
  if (!text?.trim()) return {}
  const result: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const index = line.indexOf('=')
    if (index <= 0) throw new Error(`环境变量或请求头格式错误：${line}`)
    const key = line.slice(0, index).trim()
    const value = line.slice(index + 1).trim()
    if (!key) throw new Error(`环境变量或请求头名称为空：${line}`)
    result[key] = value
  }
  return result
}

function safeSlug(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return slug || 'tool'
}

export function makeProviderToolName(serverId: string, serverName: string, toolName: string): string {
  const hash = createHash('sha1').update(`${serverId}:${toolName}`).digest('hex').slice(0, 8)
  const prefix = `mcp_${safeSlug(serverName).slice(0, 18)}_${hash}_`
  const remaining = 64 - prefix.length
  return `${prefix}${safeSlug(toolName).slice(0, Math.max(1, remaining))}`
}

function extractMcpOutput(result: Record<string, unknown>): string {
  const parts: string[] = []
  const content = result.content
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!item || typeof item !== 'object') continue
      const block = item as Record<string, unknown>
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      } else if (block.type === 'image' && typeof block.mimeType === 'string') {
        parts.push(`[图片输出: ${block.mimeType}]`)
      } else if (block.type === 'audio' && typeof block.mimeType === 'string') {
        parts.push(`[音频输出: ${block.mimeType}]`)
      } else if (block.type === 'resource' && typeof block.resource === 'object') {
        parts.push(JSON.stringify(block.resource, null, 2))
      }
    }
  }
  if (result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent, null, 2))
  }
  if (parts.length === 0) parts.push(JSON.stringify(result, null, 2))
  return parts.join('\n\n')
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  options: { signal?: AbortSignal; onTimeout?: () => void } = {}
): Promise<T> {
  if (options.signal?.aborted) throw abortError()
  let timer: NodeJS.Timeout | undefined
  let abortListener: (() => void) | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message))
      options.onTimeout?.()
    }, timeoutMs)
    abortListener = () => reject(abortError())
    options.signal?.addEventListener('abort', abortListener, { once: true })
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
    if (abortListener && options.signal) {
      options.signal.removeEventListener('abort', abortListener)
    }
  }
}

export class McpManager {
  private readonly connections = new Map<string, ConnectedServer>()
  private readonly routes = new Map<string, ToolRoute>()
  private readonly transientClients = new Set<Client>()

  constructor(
    private readonly db: HuiDatabase,
    private readonly secrets: SecretStore
  ) {}

  async connectEnabled(): Promise<void> {
    const servers = this.db.listMcpServers().filter((server) => server.enabled)
    await Promise.allSettled(servers.map((server) => this.connect(server)))
  }

  listServers(): McpServer[] {
    return this.db.listMcpServers().map((record) => this.toPublic(record))
  }

  getServer(id: string): McpServer {
    const record = this.db.getMcpServer(id)
    if (!record) throw new Error('MCP Server 不存在')
    return this.toPublic(record)
  }

  async save(draft: McpServerDraft): Promise<McpServer> {
    if (!draft.name.trim()) throw new Error('请填写 MCP Server 名称')
    if (draft.transport === 'stdio' && !draft.command?.trim()) {
      throw new Error('stdio 模式必须填写启动命令')
    }
    if (draft.transport === 'http') {
      const url = new URL(draft.url ?? '')
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('MCP URL 只支持 http 或 https')
      }
    }

    const existing = draft.id ? this.db.getMcpServer(draft.id) : null
    const env = draft.envText?.trim()
      ? parseKeyValueText(draft.envText)
      : this.decryptObject(existing?.envEncrypted)
    const headers = draft.headersText?.trim()
      ? parseKeyValueText(draft.headersText)
      : this.decryptObject(existing?.headersEncrypted)

    const record = this.db.saveMcpServer(draft, {
      envEncrypted: Object.keys(env).length > 0 ? this.secrets.encrypt(JSON.stringify(env)) : null,
      headersEncrypted:
        Object.keys(headers).length > 0 ? this.secrets.encrypt(JSON.stringify(headers)) : null
    })

    await this.disconnect(record.id)
    if (record.enabled) await this.connect(record)
    return this.toPublic(record)
  }

  async remove(id: string): Promise<void> {
    await this.disconnect(id)
    this.db.deleteMcpServer(id)
  }

  async restart(id: string): Promise<McpServer> {
    const record = this.db.getMcpServer(id)
    if (!record) throw new Error('MCP Server 不存在')
    await this.disconnect(id)
    if (record.enabled) await this.connect(record)
    return this.toPublic(record)
  }

  async test(draft: McpServerDraft): Promise<{ ok: boolean; message: string; tools: McpToolInfo[] }> {
    try {
      if (!draft.name.trim()) throw new Error('请填写 MCP Server 名称')
      const existing = draft.id ? this.db.getMcpServer(draft.id) : null
      const env = draft.envText?.trim()
        ? parseKeyValueText(draft.envText)
        : this.decryptObject(existing?.envEncrypted)
      const headers = draft.headersText?.trim()
        ? parseKeyValueText(draft.headersText)
        : this.decryptObject(existing?.headersEncrypted)
      const tempRecord: McpServerRecord = {
        id: existing?.id ?? '__test__',
        name: draft.name.trim(),
        transport: draft.transport,
        enabled: true,
        command: draft.command?.trim() || null,
        args: draft.args ?? [],
        cwd: draft.cwd?.trim() || null,
        url: draft.url?.trim() || null,
        hasSecrets: Object.keys(env).length > 0 || Object.keys(headers).length > 0,
        status: 'connecting',
        lastError: null,
        tools: [],
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        argsJson: JSON.stringify(draft.args ?? []),
        envEncrypted: null,
        headersEncrypted: null
      }
      const connection = await this.connectRecord(tempRecord, env, headers, true)
      const tools = connection.tools.map((tool) => ({
        name: tool.name,
        displayName: tool.name,
        description: tool.description
      }))
      await connection.client.close()
      this.transientClients.delete(connection.client)
      return {
        ok: true,
        message: tools.length > 0 ? `连接成功，发现 ${tools.length} 个工具` : '连接成功，但没有可用工具',
        tools
      }
    } catch (error) {
      return { ok: false, message: this.describeError(error), tools: [] }
    }
  }

  getToolSpecs(): ToolSpec[] {
    const specs: ToolSpec[] = []
    for (const connection of this.connections.values()) {
      if (connection.status !== 'connected') continue
      for (const tool of connection.tools) {
        specs.push({
          name: tool.providerName,
          accessKey: `mcp:${connection.record.id}:${tool.name}`,
          displayName: `${connection.record.name} / ${tool.name}`,
          description: tool.description || `来自 ${connection.record.name} 的 MCP 工具`,
          source: 'mcp',
          risk: 'network',
          approval: 'always',
          inputSchema: tool.inputSchema,
          execute: async (input, context) => {
            const controller = new AbortController()
            const forwardAbort = (): void => controller.abort()
            if (context?.signal?.aborted) controller.abort()
            else {
              context?.signal?.addEventListener('abort', forwardAbort, {
                once: true
              })
            }
            try {
              const result = await withTimeout(
                connection.client.callTool(
                  {
                    name: tool.name,
                    arguments:
                      input && typeof input === 'object' && !Array.isArray(input)
                        ? (input as Record<string, unknown>)
                        : {}
                  },
                  undefined,
                  { signal: controller.signal }
                ),
                MCP_CALL_TIMEOUT_MS,
                'MCP 工具调用超时',
                {
                  signal: context?.signal,
                  onTimeout: () => controller.abort()
                }
              )
              return extractMcpOutput(result as unknown as Record<string, unknown>)
            } finally {
              context?.signal?.removeEventListener('abort', forwardAbort)
            }
          }
        })
      }
    }
    return specs
  }

  async closeAll(): Promise<void> {
    const ids = [...this.connections.keys()]
    await Promise.allSettled(ids.map((id) => this.disconnect(id)))
    await Promise.allSettled([...this.transientClients].map((client) => client.close()))
  }

  private async connect(record: McpServerRecord): Promise<ConnectedServer> {
    const env = this.decryptObject(record.envEncrypted)
    const headers = this.decryptObject(record.headersEncrypted)
    try {
      const connection = await this.connectRecord(record, env, headers, false)
      this.connections.set(record.id, connection)
      for (const tool of connection.tools) {
        this.routes.set(tool.providerName, {
          serverId: record.id,
          name: tool.name,
          providerName: tool.providerName
        })
      }
      return connection
    } catch (error) {
      const failed: ConnectedServer = {
        record,
        client: null as unknown as Client,
        status: 'error',
        lastError: this.describeError(error),
        tools: []
      }
      this.connections.set(record.id, failed)
      return failed
    }
  }

  private async connectRecord(
    record: McpServerRecord,
    env: Record<string, string>,
    headers: Record<string, string>,
    transient: boolean
  ): Promise<ConnectedServer> {
    const client = new Client({ name: 'HuiAgent', version: APP_VERSION })
    let transport

    if (record.transport === 'stdio') {
      if (!record.command) throw new Error('缺少 stdio 启动命令')
      transport = new StdioClientTransport({
        command: record.command,
        args: record.args,
        cwd: record.cwd || undefined,
        env: { ...getDefaultEnvironment(), ...env },
        stderr: 'pipe'
      })
    } else {
      if (!record.url) throw new Error('缺少 MCP HTTP URL')
      transport = new StreamableHTTPClientTransport(new URL(record.url), {
        requestInit: { headers }
      })
    }

    try {
      await withTimeout(client.connect(transport), MCP_CONNECT_TIMEOUT_MS, 'MCP Server 连接超时')
      const listed = await withTimeout(
        client.listTools(),
        MCP_CONNECT_TIMEOUT_MS,
        '获取 MCP 工具列表超时'
      )
      const tools = listed.tools.map((tool) => ({
        providerName: makeProviderToolName(record.id, record.name, tool.name),
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as Record<string, unknown>
      }))
      if (transient) this.transientClients.add(client)
      return {
        record,
        client,
        status: 'connected',
        lastError: null,
        tools
      }
    } catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }
  }

  private async disconnect(id: string): Promise<void> {
    const connection = this.connections.get(id)
    this.connections.delete(id)
    for (const [name, route] of this.routes) {
      if (route.serverId === id) this.routes.delete(name)
    }
    if (connection?.client) {
      await connection.client.close().catch(() => undefined)
    }
  }

  private decryptObject(value: string | null | undefined): Record<string, string> {
    if (!value) return {}
    try {
      const parsed: unknown = JSON.parse(this.secrets.decrypt(value))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      return Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>)
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      )
    } catch {
      return {}
    }
  }

  private toPublic(record: McpServerRecord): McpServer {
    const runtime = this.connections.get(record.id)
    return {
      id: record.id,
      name: record.name,
      transport: record.transport,
      enabled: record.enabled,
      command: record.command,
      args: record.args,
      cwd: record.cwd,
      url: record.url,
      hasSecrets: record.hasSecrets,
      status: !record.enabled ? 'disabled' : (runtime?.status ?? 'connecting'),
      lastError: runtime?.lastError ?? null,
      tools:
        runtime?.tools.map((tool) => ({
          name: tool.name,
          displayName: tool.name,
          description: tool.description
        })) ?? [],
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    }
  }

  private describeError(error: unknown): string {
    if (error instanceof Error) {
      if (error.name === 'AbortError') return '操作已取消或超时'
      return error.message
    }
    return String(error)
  }
}
