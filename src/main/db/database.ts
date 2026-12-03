import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AgentSettings,
  ChatMessage,
  McpServerDraft,
  McpServer,
  McpTransport,
  MemoryDraft,
  MemoryRecord,
  MessagePart,
  ProviderDraft,
  ProviderProfile,
  Session
} from '@shared/contracts'
import { DEFAULT_SESSION_TITLE, DEFAULT_SYSTEM_PROMPT } from '@shared/defaults'

export interface ProviderRecord extends ProviderProfile {
  apiKeyEncrypted: string
}

export interface McpServerRecord extends McpServer {
  argsJson: string
  envEncrypted: string | null
  headersEncrypted: string | null
}

type Row = Record<string, unknown>

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' ? value : Number(value ?? fallback)
}

function safeParseParts(value: unknown): MessagePart[] {
  if (typeof value !== 'string') return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as MessagePart[]) : []
  } catch {
    return []
  }
}

export class HuiDatabase {
  private readonly db: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true })
    }
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model TEXT NOT NULL,
        api_key TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        summary_cursor INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        parts_json TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session_sequence
        ON messages(session_id, sequence);

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        workspace_path TEXT,
        key TEXT NOT NULL,
        content TEXT NOT NULL,
        source_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        id UNINDEXED,
        key,
        content,
        tokenize = 'trigram'
      );

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        cwd TEXT,
        env_encrypted TEXT,
        url TEXT,
        headers_encrypted TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
  }

  close(): void {
    this.db.close()
  }

  getSettings(): AgentSettings {
    const prompt = this.getSetting('systemPrompt') ?? DEFAULT_SYSTEM_PROMPT
    const workspacePath = this.getSetting('workspacePath')
    return { systemPrompt: prompt, workspacePath }
  }

  saveSettings(settings: AgentSettings): AgentSettings {
    this.setSetting('systemPrompt', settings.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT)
    this.setSetting('workspacePath', settings.workspacePath ?? '')
    return this.getSettings()
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined
    if (!row) return null
    const value = asString(row.value)
    return value === '' ? null : value
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value)
  }

  listProviders(): ProviderRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM providers ORDER BY is_default DESC, created_at ASC')
      .all() as Row[]
    return rows.map((row) => this.mapProvider(row))
  }

  getProvider(id: string): ProviderRecord | null {
    const row = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Row | undefined
    return row ? this.mapProvider(row) : null
  }

  getDefaultProvider(): ProviderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM providers ORDER BY is_default DESC, created_at ASC LIMIT 1')
      .get() as Row | undefined
    return row ? this.mapProvider(row) : null
  }

  saveProvider(draft: ProviderDraft, apiKeyEncrypted: string): ProviderRecord {
    const now = new Date().toISOString()
    const existing = draft.id ? this.getProvider(draft.id) : null
    const id = draft.id ?? randomUUID()
    const makeDefault = draft.isDefault === true || this.listProviders().length === 0

    this.db.exec('BEGIN')
    try {
      if (makeDefault) {
        this.db.prepare('UPDATE providers SET is_default = 0').run()
      }
      if (existing) {
        this.db
          .prepare(
            `UPDATE providers
             SET name = ?, base_url = ?, model = ?, api_key = ?, is_default = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            draft.name.trim(),
            draft.baseUrl.trim().replace(/\/+$/, ''),
            draft.model.trim(),
            apiKeyEncrypted,
            makeDefault || existing.isDefault ? 1 : 0,
            now,
            id
          )
      } else {
        this.db
          .prepare(
            `INSERT INTO providers
              (id, name, base_url, model, api_key, is_default, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            draft.name.trim(),
            draft.baseUrl.trim().replace(/\/+$/, ''),
            draft.model.trim(),
            apiKeyEncrypted,
            makeDefault ? 1 : 0,
            now,
            now
          )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.getProvider(id)!
  }

  setDefaultProvider(id: string): void {
    const provider = this.getProvider(id)
    if (!provider) throw new Error('模型配置不存在')
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE providers SET is_default = 0').run()
      this.db.prepare('UPDATE providers SET is_default = 1, updated_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        id
      )
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  deleteProvider(id: string): void {
    const provider = this.getProvider(id)
    this.db.prepare('DELETE FROM providers WHERE id = ?').run(id)
    if (provider?.isDefault) {
      const next = this.listProviders()[0]
      if (next) this.setDefaultProvider(next.id)
    }
  }

  private mapProvider(row: Row): ProviderRecord {
    return {
      id: asString(row.id),
      name: asString(row.name),
      baseUrl: asString(row.base_url),
      model: asString(row.model),
      apiKeyConfigured: Boolean(asString(row.api_key)),
      isDefault: asNumber(row.is_default) === 1,
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
      apiKeyEncrypted: asString(row.api_key)
    }
  }

  listSessions(): Session[] {
    const rows = this.db
      .prepare('SELECT * FROM sessions ORDER BY updated_at DESC')
      .all() as Row[]
    return rows.map((row) => this.mapSession(row))
  }

  getSession(id: string): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined
    return row ? this.mapSession(row) : null
  }

  createSession(title = DEFAULT_SESSION_TITLE): Session {
    const id = randomUUID()
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO sessions (id, title, summary, summary_cursor, created_at, updated_at)
         VALUES (?, ?, '', 0, ?, ?)`
      )
      .run(id, title, now, now)
    return this.getSession(id)!
  }

  renameSession(id: string, title: string): Session {
    const cleanTitle = title.trim().slice(0, 120) || DEFAULT_SESSION_TITLE
    this.db
      .prepare('UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?')
      .run(cleanTitle, new Date().toISOString(), id)
    const session = this.getSession(id)
    if (!session) throw new Error('会话不存在')
    return session
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
  }

  touchSession(id: string): void {
    this.db
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id)
  }

  updateSessionSummary(id: string, summary: string, cursor: number): void {
    this.db
      .prepare(
        'UPDATE sessions SET summary = ?, summary_cursor = ?, updated_at = ? WHERE id = ?'
      )
      .run(summary, cursor, new Date().toISOString(), id)
  }

  private mapSession(row: Row): Session {
    return {
      id: asString(row.id),
      title: asString(row.title),
      summary: asString(row.summary),
      summaryCursor: asNumber(row.summary_cursor),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
    }
  }

  addMessage(
    sessionId: string,
    role: ChatMessage['role'],
    parts: MessagePart[]
  ): ChatMessage {
    const id = randomUUID()
    const now = new Date().toISOString()
    const content = parts
      .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('\n\n')
    const row = this.db
      .prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM messages WHERE session_id = ?')
      .get(sessionId) as Row
    const sequence = asNumber(row.next, 1)
    this.db
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, parts_json, sequence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, sessionId, role, content, JSON.stringify(parts), sequence, now)
    this.touchSession(sessionId)
    return { id, sessionId, role, content, parts, createdAt: now }
  }

  updateMessage(message: ChatMessage): void {
    const content = message.parts
      .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('\n\n')
    this.db
      .prepare('UPDATE messages SET content = ?, parts_json = ? WHERE id = ?')
      .run(content, JSON.stringify(message.parts), message.id)
  }

  getMessages(sessionId: string): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY sequence ASC')
      .all(sessionId) as Row[]
    return rows.map((row) => this.mapMessage(row))
  }

  getRecentMessages(sessionId: string, limit: number): ChatMessage[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM messages WHERE session_id = ? ORDER BY sequence DESC LIMIT ?'
      )
      .all(sessionId, limit) as Row[]
    return rows.reverse().map((row) => this.mapMessage(row))
  }

  countMessages(sessionId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS total FROM messages WHERE session_id = ?')
      .get(sessionId) as Row
    return asNumber(row.total)
  }

  getMessagesBetween(sessionId: string, afterSequence: number, throughSequence: number): ChatMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE session_id = ? AND sequence > ? AND sequence <= ?
         ORDER BY sequence ASC`
      )
      .all(sessionId, afterSequence, throughSequence) as Row[]
    return rows.map((row) => this.mapMessage(row))
  }

  private mapMessage(row: Row): ChatMessage {
    return {
      id: asString(row.id),
      sessionId: asString(row.session_id),
      role: asString(row.role) === 'assistant' ? 'assistant' : 'user',
      content: asString(row.content),
      parts: safeParseParts(row.parts_json),
      createdAt: asString(row.created_at)
    }
  }

  listMemories(): MemoryRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM memories ORDER BY updated_at DESC')
      .all() as Row[]
    return rows.map((row) => this.mapMemory(row))
  }

  saveMemory(draft: MemoryDraft): MemoryRecord {
    const id = draft.id ?? randomUUID()
    const now = new Date().toISOString()
    const existing = draft.id
      ? (this.db.prepare('SELECT * FROM memories WHERE id = ?').get(draft.id) as Row | undefined)
      : undefined
    const workspacePath = draft.scope === 'workspace' ? (draft.workspacePath ?? null) : null
    if (draft.scope === 'workspace' && !workspacePath) {
      throw new Error('工作区记忆必须指定工作区')
    }
    if (existing) {
      this.db
        .prepare(
          `UPDATE memories
           SET scope = ?, workspace_path = ?, key = ?, content = ?, source_session_id = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          draft.scope,
          workspacePath,
          draft.key.trim(),
          draft.content.trim(),
          draft.sourceSessionId ?? asNullableString(existing.source_session_id),
          now,
          id
        )
      this.db.prepare('DELETE FROM memory_fts WHERE id = ?').run(id)
    } else {
      this.db
        .prepare(
          `INSERT INTO memories
            (id, scope, workspace_path, key, content, source_session_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          draft.scope,
          workspacePath,
          draft.key.trim(),
          draft.content.trim(),
          draft.sourceSessionId ?? null,
          now,
          now
        )
    }
    this.db
      .prepare('INSERT INTO memory_fts (id, key, content) VALUES (?, ?, ?)')
      .run(id, draft.key.trim(), draft.content.trim())
    return this.getMemory(id)!
  }

  getMemory(id: string): MemoryRecord | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Row | undefined
    return row ? this.mapMemory(row) : null
  }

  deleteMemory(id: string): void {
    this.db.prepare('DELETE FROM memory_fts WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM memories WHERE id = ?').run(id)
  }

  searchMemoriesFts(query: string, workspacePath: string | null, limit: number): MemoryRecord[] {
    const phrase = `"${query.replace(/"/g, '""')}"`
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memory_fts f
         JOIN memories m ON m.id = f.id
         WHERE memory_fts MATCH ?
           AND (m.scope = 'global' OR (m.scope = 'workspace' AND m.workspace_path = ?))
         ORDER BY rank
         LIMIT ?`
      )
      .all(phrase, workspacePath, limit) as Row[]
    return rows.map((row) => this.mapMemory(row))
  }

  searchMemoriesLike(query: string, workspacePath: string | null, limit: number): MemoryRecord[] {
    const like = `%${query.replace(/[%_]/g, (match) => `\\${match}`)}%`
    const rows = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE (key LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
           AND (scope = 'global' OR (scope = 'workspace' AND workspace_path = ?))
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(like, like, workspacePath, limit) as Row[]
    return rows.map((row) => this.mapMemory(row))
  }

  private mapMemory(row: Row): MemoryRecord {
    return {
      id: asString(row.id),
      scope: asString(row.scope) === 'workspace' ? 'workspace' : 'global',
      workspacePath: asNullableString(row.workspace_path),
      key: asString(row.key),
      content: asString(row.content),
      sourceSessionId: asNullableString(row.source_session_id),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
    }
  }

  listMcpServers(): McpServerRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC')
      .all() as Row[]
    return rows.map((row) => this.mapMcpServer(row))
  }

  getMcpServer(id: string): McpServerRecord | null {
    const row = this.db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined
    return row ? this.mapMcpServer(row) : null
  }

  saveMcpServer(
    draft: McpServerDraft,
    secrets: { envEncrypted: string | null; headersEncrypted: string | null }
  ): McpServerRecord {
    const id = draft.id ?? randomUUID()
    const now = new Date().toISOString()
    const existing = draft.id ? this.getMcpServer(draft.id) : null
    const argsJson = JSON.stringify(draft.args ?? [])
    if (existing) {
      this.db
        .prepare(
          `UPDATE mcp_servers
           SET name = ?, transport = ?, enabled = ?, command = ?, args_json = ?, cwd = ?,
               env_encrypted = ?, url = ?, headers_encrypted = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          draft.name.trim(),
          draft.transport,
          draft.enabled ? 1 : 0,
          draft.command?.trim() || null,
          argsJson,
          draft.cwd?.trim() || null,
          secrets.envEncrypted ?? existing.envEncrypted,
          draft.url?.trim() || null,
          secrets.headersEncrypted ?? existing.headersEncrypted,
          now,
          id
        )
    } else {
      this.db
        .prepare(
          `INSERT INTO mcp_servers
            (id, name, transport, enabled, command, args_json, cwd, env_encrypted, url,
             headers_encrypted, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          draft.name.trim(),
          draft.transport,
          draft.enabled ? 1 : 0,
          draft.command?.trim() || null,
          argsJson,
          draft.cwd?.trim() || null,
          secrets.envEncrypted,
          draft.url?.trim() || null,
          secrets.headersEncrypted,
          now,
          now
        )
    }
    return this.getMcpServer(id)!
  }

  deleteMcpServer(id: string): void {
    this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id)
  }

  private mapMcpServer(row: Row): McpServerRecord {
    const transport: McpTransport = asString(row.transport) === 'http' ? 'http' : 'stdio'
    const envEncrypted = asNullableString(row.env_encrypted)
    const headersEncrypted = asNullableString(row.headers_encrypted)
    return {
      id: asString(row.id),
      name: asString(row.name),
      transport,
      enabled: asNumber(row.enabled) === 1,
      command: asNullableString(row.command),
      args: this.parseStringArray(row.args_json),
      cwd: asNullableString(row.cwd),
      url: asNullableString(row.url),
      hasSecrets: Boolean(envEncrypted || headersEncrypted),
      status: 'disabled',
      lastError: null,
      tools: [],
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
      argsJson: asString(row.args_json, '[]'),
      envEncrypted,
      headersEncrypted
    }
  }

  private parseStringArray(value: unknown): string[] {
    if (typeof value !== 'string') return []
    try {
      const parsed: unknown = JSON.parse(value)
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
      return []
    }
  }
}
