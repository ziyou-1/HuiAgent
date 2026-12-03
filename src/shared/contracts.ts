export type ToolSource = 'local' | 'memory' | 'mcp'

export type ToolStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'denied'
  | 'error'
  | 'cancelled'

export interface TextPart {
  type: 'text'
  text: string
}

export interface ToolPart {
  type: 'tool'
  toolCallId: string
  toolName: string
  displayName: string
  source: ToolSource
  risk: 'read' | 'write' | 'execute' | 'network'
  input: unknown
  status: ToolStatus
  output?: string
  error?: string
}

export type MessagePart = TextPart | ToolPart

export interface ChatMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  parts: MessagePart[]
  createdAt: string
}

export interface Session {
  id: string
  title: string
  summary: string
  summaryCursor: number
  createdAt: string
  updatedAt: string
}

export interface ProviderProfile {
  id: string
  name: string
  baseUrl: string
  model: string
  apiKeyConfigured: boolean
  isDefault: boolean
  createdAt: string
  updatedAt: string
}

export interface ProviderDraft {
  id?: string
  name: string
  baseUrl: string
  model: string
  apiKey?: string
  isDefault?: boolean
}

export interface MemoryRecord {
  id: string
  scope: 'global' | 'workspace'
  workspacePath: string | null
  key: string
  content: string
  sourceSessionId: string | null
  createdAt: string
  updatedAt: string
}

export interface MemoryDraft {
  id?: string
  scope: 'global' | 'workspace'
  workspacePath?: string | null
  key: string
  content: string
  sourceSessionId?: string | null
}

export type McpTransport = 'stdio' | 'http'
export type McpStatus = 'disabled' | 'connecting' | 'connected' | 'error'

export interface McpToolInfo {
  name: string
  displayName: string
  description?: string
}

export interface McpServer {
  id: string
  name: string
  transport: McpTransport
  enabled: boolean
  command: string | null
  args: string[]
  cwd: string | null
  url: string | null
  hasSecrets: boolean
  status: McpStatus
  lastError: string | null
  tools: McpToolInfo[]
  createdAt: string
  updatedAt: string
}

export interface McpServerDraft {
  id?: string
  name: string
  transport: McpTransport
  enabled: boolean
  command?: string
  args?: string[]
  cwd?: string
  envText?: string
  url?: string
  headersText?: string
}

export interface AgentSettings {
  systemPrompt: string
  workspacePath: string | null
}

export interface BootstrapData {
  version: string
  platform: string
  dataDir: string
  settings: AgentSettings
  providers: ProviderProfile[]
  sessions: Session[]
}

export interface ChatSendInput {
  sessionId: string
  text: string
}

export interface ChatSendResult {
  runId: string
}

export interface ApprovalInput {
  runId: string
  toolCallId: string
  decision: 'allow' | 'deny'
}

export type ChatEvent =
  | {
      type: 'run-start'
      runId: string
      sessionId: string
      userMessage: ChatMessage
    }
  | {
      type: 'assistant-start'
      runId: string
      sessionId: string
      message: ChatMessage
    }
  | {
      type: 'text-delta'
      runId: string
      sessionId: string
      messageId: string
      delta: string
    }
  | {
      type: 'message-update'
      runId: string
      sessionId: string
      message: ChatMessage
    }
  | {
      type: 'run-complete'
      runId: string
      sessionId: string
    }
  | {
      type: 'run-cancelled'
      runId: string
      sessionId: string
    }
  | {
      type: 'run-error'
      runId: string
      sessionId: string
      error: string
    }

export interface HuiApi {
  bootstrap(): Promise<BootstrapData>
  providers: {
    list(): Promise<ProviderProfile[]>
    save(draft: ProviderDraft): Promise<ProviderProfile>
    remove(id: string): Promise<void>
    test(draft: ProviderDraft): Promise<{ ok: boolean; message: string }>
    setDefault(id: string): Promise<void>
  }
  workspace: {
    select(): Promise<string | null>
  }
  settings: {
    get(): Promise<AgentSettings>
    update(settings: AgentSettings): Promise<AgentSettings>
  }
  sessions: {
    list(): Promise<Session[]>
    create(title?: string): Promise<Session>
    rename(id: string, title: string): Promise<Session>
    remove(id: string): Promise<void>
    messages(id: string): Promise<ChatMessage[]>
  }
  chat: {
    send(input: ChatSendInput): Promise<ChatSendResult>
    stop(runId: string): Promise<void>
    approve(input: ApprovalInput): Promise<void>
    onEvent(listener: (event: ChatEvent) => void): () => void
  }
  memory: {
    list(): Promise<MemoryRecord[]>
    search(query: string, limit?: number): Promise<MemoryRecord[]>
    save(draft: MemoryDraft): Promise<MemoryRecord>
    remove(id: string): Promise<void>
  }
  mcp: {
    list(): Promise<McpServer[]>
    save(draft: McpServerDraft): Promise<McpServer>
    remove(id: string): Promise<void>
    test(draft: McpServerDraft): Promise<{ ok: boolean; message: string; tools: McpToolInfo[] }>
    restart(id: string): Promise<McpServer>
    tools(id: string): Promise<McpToolInfo[]>
  }
  app: {
    openDataDir(): Promise<void>
  }
}
