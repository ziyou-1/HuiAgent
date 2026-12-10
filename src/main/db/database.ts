import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AgentProfile,
  AgentProfileDraft,
  AgentSettings,
  ChatMessage,
  ComputerTarget,
  CutOutputProfileSettings,
  McpServerDraft,
  McpServer,
  McpTransport,
  MemoryDraft,
  MemoryRecord,
  MessagePart,
  PermissionMode,
  PluginFormat,
  PluginSource,
  ProviderDraft,
  ProviderModelOption,
  ProviderProfile,
  ReasoningEffort,
  Session,
  SessionKind,
  SessionRunStatus,
  SkillSource,
  TrendlumeGenerationProfile,
  VideoArtifactView,
  VideoJobStatus
} from '@shared/contracts'
import {
  normalizeCutOutputProfile,
  normalizeTrendlumeGenerationProfile
} from '@shared/contracts'
import { DEFAULT_SESSION_TITLE, DEFAULT_SYSTEM_PROMPT } from '@shared/defaults'

const REASONING_EFFORTS: ReasoningEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

export interface ProviderRecord extends ProviderProfile {
  apiKeyEncrypted: string
}

export interface McpServerRecord extends McpServer {
  argsJson: string
  envEncrypted: string | null
  headersEncrypted: string | null
}

export interface PluginRecord {
  id: string
  packageName: string
  name: string
  version: string
  description: string
  source: PluginSource
  spec: string
  format: PluginFormat
  homePath: string
  packagePath: string
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface SkillRecord {
  id: string
  name: string
  description: string
  source: SkillSource
  spec: string
  rootPath: string
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface CapabilityPackRecord {
  id: string
  version: string
  rootPath: string
  status: 'not-installed' | 'installing' | 'ready' | 'error'
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export interface VideoJobRecord {
  id: string
  autovideoJobId: string
  sessionId: string
  toolCallId: string | null
  title: string
  status: VideoJobStatus
  progress: number
  error: string | null
  artifacts: VideoArtifactView[]
  localOutputPath: string | null
  notified: boolean
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export type TrendlumeCheckStatus = 'passed' | 'failed' | 'pending'

export interface TrendlumeReviewRecord {
  id: string
  sessionId: string
  projectId: string
  taskId: string
  jobId: string
  artifactId: string
  technicalStatus: TrendlumeCheckStatus
  contentStatus: TrendlumeCheckStatus
  overallStatus: TrendlumeCheckStatus
  report: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface TrendlumeReviewDraft {
  sessionId: string
  projectId: string
  taskId: string
  jobId: string
  artifactId: string
  technicalStatus: TrendlumeCheckStatus
  contentStatus: TrendlumeCheckStatus
  overallStatus: TrendlumeCheckStatus
  report: Record<string, unknown>
}

export interface TrendlumeTaskRecord {
  id: string
  sessionId: string
  projectId: string
  taskId: string
  title: string
  mode: string
  editorialStatus: string
  productionStatus: string
  createdAt: string
  updatedAt: string
}

export interface TrendlumeTaskDraft {
  sessionId: string
  projectId: string
  taskId: string
  title: string
  mode: string
  editorialStatus?: string
  productionStatus?: string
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

function asCheckStatus(value: unknown): TrendlumeCheckStatus {
  return value === 'passed' || value === 'failed' || value === 'pending'
    ? value
    : 'pending'
}

function safeParseRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

const SESSION_RUN_STATUSES: SessionRunStatus[] = [
  'idle',
  'running',
  'completed',
  'error',
  'cancelled',
  'interrupted'
]

function asSessionRunStatus(value: unknown): SessionRunStatus {
  return SESSION_RUN_STATUSES.includes(value as SessionRunStatus)
    ? (value as SessionRunStatus)
    : 'idle'
}

const VIDEO_JOB_STATUSES: VideoJobStatus[] = [
  'PENDING',
  'QUEUED',
  'RUNNING',
  'RETRYING',
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
  'TIMEOUT',
  'UNKNOWN'
]

function asVideoJobStatus(value: unknown): VideoJobStatus {
  return VIDEO_JOB_STATUSES.includes(value as VideoJobStatus)
    ? (value as VideoJobStatus)
    : 'UNKNOWN'
}

export function isTerminalVideoStatus(status: VideoJobStatus): boolean {
  return ['SUCCEEDED', 'FAILED', 'CANCELED', 'TIMEOUT'].includes(status)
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

function safeParseModels(value: unknown): ProviderModelOption[] {
  if (typeof value !== 'string') return []
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is ProviderModelOption =>
          Boolean(
            item &&
              typeof item === 'object' &&
              typeof (item as ProviderModelOption).id === 'string' &&
              typeof (item as ProviderModelOption).name === 'string'
          )
      )
      .map((item) => ({
        id: item.id,
        name: item.name,
        owner: typeof item.owner === 'string' ? item.owner : '',
        ...(typeof item.maxOutputTokens === 'number' &&
        Number.isFinite(item.maxOutputTokens) &&
        item.maxOutputTokens > 0
          ? { maxOutputTokens: Math.floor(item.maxOutputTokens) }
          : {}),
        ...(item.reasoning === true ? { reasoning: true } : {})
      }))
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
        models_json TEXT NOT NULL DEFAULT '[]',
        api_key TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        system_prompt TEXT NOT NULL,
        provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE RESTRICT,
        model TEXT NOT NULL,
        workspace_path TEXT,
        video_profile_json TEXT,
        allowed_tools_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        summary_cursor INTEGER NOT NULL DEFAULT 0,
        model TEXT,
        reasoning_effort TEXT,
        workspace_path TEXT,
        video_profile_json TEXT,
        trendlume_profile_json TEXT,
        permission_mode TEXT NOT NULL DEFAULT 'ask',
        goal TEXT,
        plan_mode INTEGER NOT NULL DEFAULT 0,
        computer_target TEXT NOT NULL DEFAULT 'agent',
        agent_profile_id TEXT,
        parent_session_id TEXT,
        parent_run_id TEXT,
        delegation_tool_call_id TEXT,
        kind TEXT NOT NULL DEFAULT 'root',
        run_status TEXT NOT NULL DEFAULT 'idle',
        run_error TEXT,
        run_step INTEGER NOT NULL DEFAULT 0,
        run_started_at TEXT,
        run_finished_at TEXT,
        pinned_at TEXT,
        unread INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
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
        owner_agent_id TEXT,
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

      CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY,
        package_name TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        spec TEXT NOT NULL,
        format TEXT NOT NULL DEFAULT 'huiagent',
        home_path TEXT NOT NULL,
        package_path TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        spec TEXT NOT NULL,
        root_path TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS capability_packs (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL DEFAULT '',
        root_path TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'not-installed',
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS video_jobs (
        id TEXT PRIMARY KEY,
        autovideo_job_id TEXT NOT NULL UNIQUE,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        tool_call_id TEXT,
        title TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'PENDING',
        progress REAL NOT NULL DEFAULT 0,
        error TEXT,
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        local_output_path TEXT,
        notified INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_video_jobs_status
        ON video_jobs(status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_video_jobs_session
        ON video_jobs(session_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS trendlume_reviews (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        job_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        technical_status TEXT NOT NULL DEFAULT 'pending',
        content_status TEXT NOT NULL DEFAULT 'pending',
        overall_status TEXT NOT NULL DEFAULT 'pending',
        report_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(session_id, task_id, job_id, artifact_id)
      );

      CREATE INDEX IF NOT EXISTS idx_trendlume_reviews_lookup
        ON trendlume_reviews(session_id, task_id, job_id, artifact_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS trendlume_tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT '',
        editorial_status TEXT NOT NULL DEFAULT '',
        production_status TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(session_id, task_id)
      );

      CREATE INDEX IF NOT EXISTS idx_trendlume_tasks_session
        ON trendlume_tasks(session_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_trendlume_tasks_task
        ON trendlume_tasks(task_id);
    `)

    const providerColumns = this.db.prepare('PRAGMA table_info(providers)').all() as Row[]
    if (!providerColumns.some((column) => column.name === 'models_json')) {
      this.db.exec(`ALTER TABLE providers ADD COLUMN models_json TEXT NOT NULL DEFAULT '[]'`)
    }
    const sessionColumns = this.db.prepare('PRAGMA table_info(sessions)').all() as Row[]
    const agentColumns = this.db.prepare('PRAGMA table_info(agent_profiles)').all() as Row[]
    if (!agentColumns.some((column) => column.name === 'video_profile_json')) {
      this.db.exec(`ALTER TABLE agent_profiles ADD COLUMN video_profile_json TEXT`)
    }
    const hadRunStatus = sessionColumns.some((column) => column.name === 'run_status')
    if (!sessionColumns.some((column) => column.name === 'model')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN model TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'reasoning_effort')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN reasoning_effort TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'video_profile_json')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN video_profile_json TEXT`)
    }
    if (
      !sessionColumns.some((column) => column.name === 'trendlume_profile_json')
    ) {
      this.db.exec(
        `ALTER TABLE sessions ADD COLUMN trendlume_profile_json TEXT`
      )
    }
    if (!sessionColumns.some((column) => column.name === 'computer_target')) {
      this.db.exec(
        `ALTER TABLE sessions ADD COLUMN computer_target TEXT NOT NULL DEFAULT 'agent'`
      )
    }
    if (!sessionColumns.some((column) => column.name === 'agent_profile_id')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN agent_profile_id TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'parent_session_id')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN parent_session_id TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'parent_run_id')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN parent_run_id TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'delegation_tool_call_id')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN delegation_tool_call_id TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'kind')) {
      this.db.exec(
        `ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'root'`
      )
    }
    if (!sessionColumns.some((column) => column.name === 'workspace_path')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN workspace_path TEXT`)
      const defaultWorkspace = this.getSetting('workspacePath')
      if (defaultWorkspace) {
        this.db
          .prepare(
            `UPDATE sessions SET workspace_path = ?
             WHERE workspace_path IS NULL AND kind = 'root'`
          )
          .run(defaultWorkspace)
      }
    }
    if (!sessionColumns.some((column) => column.name === 'permission_mode')) {
      this.db.exec(
        `ALTER TABLE sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'ask'`
      )
    }
    if (!sessionColumns.some((column) => column.name === 'goal')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN goal TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'plan_mode')) {
      this.db.exec(
        `ALTER TABLE sessions ADD COLUMN plan_mode INTEGER NOT NULL DEFAULT 0`
      )
    }
    if (!hadRunStatus) {
      this.db.exec(
        `ALTER TABLE sessions ADD COLUMN run_status TEXT NOT NULL DEFAULT 'idle'`
      )
    }
    if (!sessionColumns.some((column) => column.name === 'run_error')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN run_error TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'run_step')) {
      this.db.exec(
        `ALTER TABLE sessions ADD COLUMN run_step INTEGER NOT NULL DEFAULT 0`
      )
    }
    if (!sessionColumns.some((column) => column.name === 'run_started_at')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN run_started_at TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'run_finished_at')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN run_finished_at TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'pinned_at')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN pinned_at TEXT`)
    }
    if (!sessionColumns.some((column) => column.name === 'unread')) {
      this.db.exec(
        `ALTER TABLE sessions ADD COLUMN unread INTEGER NOT NULL DEFAULT 0`
      )
    }
    if (!sessionColumns.some((column) => column.name === 'archived_at')) {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN archived_at TEXT`)
    }
    if (!hadRunStatus) {
      this.db.exec(`
        UPDATE sessions
        SET run_status = CASE
              WHEN EXISTS (
                SELECT 1 FROM messages WHERE messages.session_id = sessions.id
              ) THEN 'completed'
              ELSE 'idle'
            END,
            run_finished_at = CASE
              WHEN EXISTS (
                SELECT 1 FROM messages WHERE messages.session_id = sessions.id
              ) THEN updated_at
              ELSE NULL
            END
      `)
    }
    this.db.exec(`
      UPDATE sessions
      SET run_status = 'interrupted',
          run_error = 'HuiAgent 退出时任务仍在执行，已标记为中断',
          run_finished_at = COALESCE(run_finished_at, updated_at)
      WHERE run_status = 'running'
    `)
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_sessions_agent_updated
        ON sessions(agent_profile_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sessions_parent
        ON sessions(parent_session_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_workspace_updated
        ON sessions(workspace_path, updated_at DESC);
    `)
    const memoryColumns = this.db.prepare('PRAGMA table_info(memories)').all() as Row[]
    if (!memoryColumns.some((column) => column.name === 'owner_agent_id')) {
      this.db.exec(`ALTER TABLE memories ADD COLUMN owner_agent_id TEXT`)
    }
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
    const modelsJson = JSON.stringify(draft.models ?? existing?.models ?? [])

    this.db.exec('BEGIN')
    try {
      if (makeDefault) {
        this.db.prepare('UPDATE providers SET is_default = 0').run()
      }
      if (existing) {
        this.db
          .prepare(
            `UPDATE providers
             SET name = ?, base_url = ?, model = ?, models_json = ?, api_key = ?, is_default = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            draft.name.trim(),
            draft.baseUrl.trim().replace(/\/+$/, ''),
            draft.model.trim(),
            modelsJson,
            apiKeyEncrypted,
            makeDefault || existing.isDefault ? 1 : 0,
            now,
            id
          )
      } else {
        this.db
          .prepare(
            `INSERT INTO providers
              (id, name, base_url, model, models_json, api_key, is_default, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            draft.name.trim(),
            draft.baseUrl.trim().replace(/\/+$/, ''),
            draft.model.trim(),
            modelsJson,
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

  countAgentProfilesForProvider(providerId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS total FROM agent_profiles WHERE provider_id = ?')
      .get(providerId) as Row
    return asNumber(row.total)
  }

  listAgentProfiles(): AgentProfile[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_profiles ORDER BY created_at ASC')
      .all() as Row[]
    return rows.map((row) => this.mapAgentProfile(row))
  }

  getAgentProfile(id: string): AgentProfile | null {
    const row = this.db
      .prepare('SELECT * FROM agent_profiles WHERE id = ?')
      .get(id) as Row | undefined
    return row ? this.mapAgentProfile(row) : null
  }

  getAgentProfileByName(name: string): AgentProfile | null {
    const row = this.db
      .prepare('SELECT * FROM agent_profiles WHERE name = ? COLLATE NOCASE')
      .get(name.trim()) as Row | undefined
    return row ? this.mapAgentProfile(row) : null
  }

  saveAgentProfile(
    draft: AgentProfileDraft & { id?: string },
    existing?: AgentProfile | null
  ): AgentProfile {
    const id = existing?.id ?? draft.id ?? randomUUID()
    const now = new Date().toISOString()
    const values = [
      draft.name.trim(),
      draft.description.trim(),
      draft.systemPrompt.trim(),
      draft.providerId,
      draft.model.trim(),
      draft.workspacePath?.trim() || null,
      draft.videoProfile
        ? JSON.stringify(normalizeCutOutputProfile(draft.videoProfile))
        : null,
      JSON.stringify(draft.allowedTools),
      draft.enabled ? 1 : 0
    ] as const
    if (existing) {
      this.db
        .prepare(
          `UPDATE agent_profiles
           SET name = ?, description = ?, system_prompt = ?, provider_id = ?, model = ?,
               workspace_path = ?, video_profile_json = ?, allowed_tools_json = ?,
               enabled = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(...values, now, id)
    } else {
      this.db
        .prepare(
          `INSERT INTO agent_profiles
            (id, name, description, system_prompt, provider_id, model, workspace_path,
             video_profile_json, allowed_tools_json, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, ...values, now, now)
    }
    return this.getAgentProfile(id)!
  }

  setAgentProfileEnabled(id: string, enabled: boolean): AgentProfile {
    const result = this.db
      .prepare(
        'UPDATE agent_profiles SET enabled = ?, updated_at = ? WHERE id = ?'
      )
      .run(enabled ? 1 : 0, new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('子 Agent 不存在')
    return this.getAgentProfile(id)!
  }

  deleteAgentProfile(id: string): void {
    this.db.prepare('DELETE FROM agent_profiles WHERE id = ?').run(id)
  }

  countSessionsForAgent(id: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS total FROM sessions WHERE agent_profile_id = ?')
      .get(id) as Row
    return asNumber(row.total)
  }

  listTrendlumeTasks(sessionId: string): TrendlumeTaskRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM trendlume_tasks
         WHERE session_id = ?
         ORDER BY created_at DESC`
      )
      .all(sessionId) as Row[]
    return rows.map((row) => this.mapTrendlumeTask(row))
  }

  saveTrendlumeTask(draft: TrendlumeTaskDraft): TrendlumeTaskRecord {
    const now = new Date().toISOString()
    const existing = this.db
      .prepare(
        'SELECT * FROM trendlume_tasks WHERE session_id = ? AND task_id = ?'
      )
      .get(draft.sessionId, draft.taskId) as Row | undefined
    if (existing) {
      this.db
        .prepare(
          `UPDATE trendlume_tasks
           SET project_id = ?, title = ?, mode = ?, editorial_status = ?,
               production_status = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          draft.projectId,
          draft.title,
          draft.mode,
          draft.editorialStatus ?? asString(existing.editorial_status),
          draft.productionStatus ?? asString(existing.production_status),
          now,
          asString(existing.id)
        )
      return this.getTrendlumeTask(asString(existing.id))!
    }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO trendlume_tasks
          (id, session_id, project_id, task_id, title, mode,
           editorial_status, production_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        draft.sessionId,
        draft.projectId,
        draft.taskId,
        draft.title,
        draft.mode,
        draft.editorialStatus ?? '',
        draft.productionStatus ?? '',
        now,
        now
      )
    return this.getTrendlumeTask(id)!
  }

  private getTrendlumeTask(id: string): TrendlumeTaskRecord | null {
    const row = this.db
      .prepare('SELECT * FROM trendlume_tasks WHERE id = ?')
      .get(id) as Row | undefined
    return row ? this.mapTrendlumeTask(row) : null
  }

  private mapTrendlumeTask(row: Row): TrendlumeTaskRecord {
    return {
      id: asString(row.id),
      sessionId: asString(row.session_id),
      projectId: asString(row.project_id),
      taskId: asString(row.task_id),
      title: asString(row.title),
      mode: asString(row.mode),
      editorialStatus: asString(row.editorial_status),
      productionStatus: asString(row.production_status),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
    }
  }

  getTrendlumeReview(input: {
    sessionId: string
    taskId: string
    jobId: string
    artifactId: string
  }): TrendlumeReviewRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM trendlume_reviews
         WHERE session_id = ? AND task_id = ? AND job_id = ? AND artifact_id = ?
         ORDER BY updated_at DESC LIMIT 1`
      )
      .get(input.sessionId, input.taskId, input.jobId, input.artifactId) as
      | Row
      | undefined
    return row ? this.mapTrendlumeReview(row) : null
  }

  saveTrendlumeReview(draft: TrendlumeReviewDraft): TrendlumeReviewRecord {
    const now = new Date().toISOString()
    const existing = this.getTrendlumeReview(draft)
    const report = JSON.stringify(draft.report)
    if (existing) {
      this.db
        .prepare(
          `UPDATE trendlume_reviews
           SET project_id = ?, technical_status = ?, content_status = ?,
               overall_status = ?, report_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          draft.projectId,
          draft.technicalStatus,
          draft.contentStatus,
          draft.overallStatus,
          report,
          now,
          existing.id
        )
      return this.getTrendlumeReview(draft)!
    }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO trendlume_reviews
          (id, session_id, project_id, task_id, job_id, artifact_id,
           technical_status, content_status, overall_status, report_json,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        draft.sessionId,
        draft.projectId,
        draft.taskId,
        draft.jobId,
        draft.artifactId,
        draft.technicalStatus,
        draft.contentStatus,
        draft.overallStatus,
        report,
        now,
        now
      )
    return this.getTrendlumeReview(draft)!
  }

  private mapTrendlumeReview(row: Row): TrendlumeReviewRecord {
    const report = safeParseRecord(row.report_json)
    return {
      id: asString(row.id),
      sessionId: asString(row.session_id),
      projectId: asString(row.project_id),
      taskId: asString(row.task_id),
      jobId: asString(row.job_id),
      artifactId: asString(row.artifact_id),
      technicalStatus: asCheckStatus(row.technical_status),
      contentStatus: asCheckStatus(row.content_status),
      overallStatus: asCheckStatus(row.overall_status),
      report,
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
    }
  }

  private mapAgentProfile(row: Row): AgentProfile {
    return {
      id: asString(row.id),
      name: asString(row.name),
      description: asString(row.description),
      systemPrompt: asString(row.system_prompt),
      providerId: asString(row.provider_id),
      model: asString(row.model),
      workspacePath: asNullableString(row.workspace_path),
      videoProfile:
        row.video_profile_json === null || row.video_profile_json === undefined
          ? null
          : normalizeCutOutputProfile(safeParseRecord(row.video_profile_json)),
      allowedTools: this.parseStringArray(row.allowed_tools_json),
      enabled: asNumber(row.enabled) === 1,
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
    }
  }

  private mapProvider(row: Row): ProviderRecord {
    return {
      id: asString(row.id),
      name: asString(row.name),
      baseUrl: asString(row.base_url),
      model: asString(row.model),
      models: safeParseModels(row.models_json),
      apiKeyConfigured: Boolean(asString(row.api_key)),
      isDefault: asNumber(row.is_default) === 1,
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
      apiKeyEncrypted: asString(row.api_key)
    }
  }

  listSessions(): Session[] {
    const rows = this.db
      .prepare("SELECT * FROM sessions WHERE kind != 'delegated' ORDER BY updated_at DESC")
      .all() as Row[]
    return rows.map((row) => this.mapSession(row))
  }

  getSession(id: string): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined
    return row ? this.mapSession(row) : null
  }

  createSession(
    title = DEFAULT_SESSION_TITLE,
    agentProfileId: string | null = null,
    workspacePath: string | null = null,
    permissionMode: PermissionMode = 'ask'
  ): Session {
    const id = randomUUID()
    const now = new Date().toISOString()
    const kind: SessionKind = agentProfileId ? 'standalone' : 'root'
    this.db
      .prepare(
        `INSERT INTO sessions
          (id, title, summary, summary_cursor, model, workspace_path, computer_target,
           permission_mode, agent_profile_id, parent_session_id, parent_run_id,
           delegation_tool_call_id, kind, created_at, updated_at)
         VALUES (?, ?, '', 0, NULL, ?, 'agent', ?, ?, NULL, NULL, NULL, ?, ?, ?)`
      )
      .run(
        id,
        title,
        workspacePath,
        permissionMode,
        agentProfileId,
        kind,
        now,
        now
      )
    return this.getSession(id)!
  }

  createDelegatedSession(input: {
    agentProfileId: string
    title: string
    parentSessionId: string
    parentRunId: string
    delegationToolCallId: string
    permissionMode?: PermissionMode
  }): Session {
    const id = randomUUID()
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO sessions
          (id, title, summary, summary_cursor, model, computer_target,
           permission_mode, agent_profile_id, parent_session_id, parent_run_id,
           delegation_tool_call_id, kind, created_at, updated_at)
         VALUES (?, ?, '', 0, NULL, 'agent', ?, ?, ?, ?, ?, 'delegated', ?, ?)`
      )
      .run(
        id,
        input.title.trim().slice(0, 120) || DEFAULT_SESSION_TITLE,
        input.permissionMode ?? 'ask',
        input.agentProfileId,
        input.parentSessionId,
        input.parentRunId,
        input.delegationToolCallId,
        now,
        now
      )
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

  setSessionPinned(id: string, pinned: boolean): Session {
    const result = this.db
      .prepare('UPDATE sessions SET pinned_at = ? WHERE id = ?')
      .run(pinned ? new Date().toISOString() : null, id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionUnread(id: string, unread: boolean): Session {
    const result = this.db
      .prepare('UPDATE sessions SET unread = ? WHERE id = ?')
      .run(unread ? 1 : 0, id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionArchived(id: string, archived: boolean): Session {
    const result = this.db
      .prepare('UPDATE sessions SET archived_at = ? WHERE id = ?')
      .run(archived ? new Date().toISOString() : null, id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  branchSession(
    sourceId: string,
    throughMessageId: string | null = null
  ): Session {
    const source = this.getSession(sourceId)
    if (!source) throw new Error('会话不存在')
    if (source.kind === 'delegated') {
      throw new Error('委派子会话不能创建分支')
    }

    let throughSequence: number
    if (throughMessageId) {
      const row = this.db
        .prepare(
          'SELECT sequence FROM messages WHERE id = ? AND session_id = ?'
        )
        .get(throughMessageId, sourceId) as Row | undefined
      if (!row) throw new Error('分支消息不属于当前会话')
      throughSequence = asNumber(row.sequence)
    } else {
      const row = this.db
        .prepare(
          'SELECT COALESCE(MAX(sequence), 0) AS sequence FROM messages WHERE session_id = ?'
        )
        .get(sourceId) as Row
      throughSequence = asNumber(row.sequence)
    }

    const sourceRow = this.db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(sourceId) as Row
    const id = randomUUID()
    const now = new Date().toISOString()
    const title = `${source.title} · 分支`.trim().slice(0, 120)

    this.db.exec('BEGIN')
    try {
      this.db
        .prepare(
          `INSERT INTO sessions
            (id, title, summary, summary_cursor, model, reasoning_effort, workspace_path,
             video_profile_json, trendlume_profile_json, permission_mode, goal,
             plan_mode, computer_target, agent_profile_id, parent_session_id,
             parent_run_id, delegation_tool_call_id, kind, run_status,
             run_error, run_step, run_started_at, run_finished_at,
             pinned_at, unread, archived_at, created_at, updated_at)
           VALUES (?, ?, '', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL,
                   ?, 'idle', NULL, 0, NULL, NULL, NULL, 0, NULL, ?, ?)`
        )
        .run(
          id,
          title,
          asNullableString(sourceRow.model),
          asNullableString(sourceRow.reasoning_effort),
          asNullableString(sourceRow.workspace_path),
          asNullableString(sourceRow.video_profile_json),
          asNullableString(sourceRow.trendlume_profile_json),
          asString(sourceRow.permission_mode, 'ask'),
          asNullableString(sourceRow.goal),
          asNumber(sourceRow.plan_mode) === 1 ? 1 : 0,
          asString(sourceRow.computer_target, 'agent'),
          asNullableString(sourceRow.agent_profile_id),
          source.kind,
          now,
          now
        )

      const rows = this.db
        .prepare(
          `SELECT * FROM messages
           WHERE session_id = ? AND sequence <= ?
           ORDER BY sequence ASC`
        )
        .all(sourceId, throughSequence) as Row[]
      const insert = this.db.prepare(
        `INSERT INTO messages
          (id, session_id, role, content, parts_json, sequence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      for (const row of rows) {
        insert.run(
          randomUUID(),
          id,
          asString(row.role, 'user'),
          asString(row.content),
          asString(row.parts_json, '[]'),
          asNumber(row.sequence),
          asString(row.created_at, now)
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }

    return this.getSession(id)!
  }

  setSessionModel(id: string, model: string): Session {
    const selected = model.trim()
    if (!selected) throw new Error('模型名称不能为空')
    const result = this.db
      .prepare('UPDATE sessions SET model = ?, updated_at = ? WHERE id = ?')
      .run(selected, new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionReasoningEffort(id: string, effort: ReasoningEffort | null): Session {
    if (effort !== null && !REASONING_EFFORTS.includes(effort)) {
      throw new Error('不支持的思考档位')
    }
    const result = this.db
      .prepare('UPDATE sessions SET reasoning_effort = ?, updated_at = ? WHERE id = ?')
      .run(effort, new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionVideoProfile(
    id: string,
    videoProfile: CutOutputProfileSettings
  ): Session {
    const normalized = normalizeCutOutputProfile(videoProfile)
    const result = this.db
      .prepare(
        'UPDATE sessions SET video_profile_json = ?, updated_at = ? WHERE id = ?'
      )
      .run(JSON.stringify(normalized), new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionTrendlumeProfile(
    id: string,
    profile: TrendlumeGenerationProfile
  ): Session {
    const normalized = normalizeTrendlumeGenerationProfile(profile)
    const result = this.db
      .prepare(
        'UPDATE sessions SET trendlume_profile_json = ?, updated_at = ? WHERE id = ?'
      )
      .run(JSON.stringify(normalized), new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionPermissionMode(id: string, mode: PermissionMode): Session {
    if (mode !== 'ask' && mode !== 'auto' && mode !== 'full') {
      throw new Error('会话权限模式无效')
    }
    const result = this.db
      .prepare(
        'UPDATE sessions SET permission_mode = ?, updated_at = ? WHERE id = ?'
      )
      .run(mode, new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionGoal(id: string, goal: string | null): Session {
    const clean = goal?.trim().slice(0, 4_000) || null
    const result = this.db
      .prepare('UPDATE sessions SET goal = ?, updated_at = ? WHERE id = ?')
      .run(clean, new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionPlanMode(id: string, enabled: boolean): Session {
    const result = this.db
      .prepare('UPDATE sessions SET plan_mode = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  setSessionComputerTarget(id: string, target: ComputerTarget): Session {
    if (target !== 'agent' && target !== 'host') throw new Error('电脑目标无效')
    const result = this.db
      .prepare('UPDATE sessions SET computer_target = ?, updated_at = ? WHERE id = ?')
      .run(target, new Date().toISOString(), id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
    return this.getSession(id)!
  }

  deleteSession(id: string): void {
    const deleteOne = this.db.prepare('DELETE FROM sessions WHERE id = ?')
    for (const sessionId of this.getSessionTreeIds(id).reverse()) {
      deleteOne.run(sessionId)
    }
  }

  getSessionTreeIds(id: string): string[] {
    const rows = this.db
      .prepare(
        `WITH RECURSIVE tree(id) AS (
           SELECT id FROM sessions WHERE id = ?
           UNION ALL
           SELECT sessions.id FROM sessions
           JOIN tree ON sessions.parent_session_id = tree.id
         )
         SELECT id FROM tree`
      )
      .all(id) as Row[]
    return rows.map((row) => asString(row.id))
  }

  promoteDelegatedSession(id: string): Session {
    const session = this.getSession(id)
    if (!session) throw new Error('会话不存在')
    if (session.kind !== 'delegated') throw new Error('该会话不是委派子会话')
    if (!session.agentProfileId) throw new Error('子会话缺少 Agent 配置')
    this.db
      .prepare(
        `UPDATE sessions
         SET kind = 'standalone', parent_session_id = NULL, parent_run_id = NULL,
             delegation_tool_call_id = NULL, updated_at = ?
         WHERE id = ?`
      )
      .run(new Date().toISOString(), id)
    return this.getSession(id)!
  }

  touchSession(id: string): void {
    this.db
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id)
  }

  startSessionRun(id: string): void {
    const now = new Date().toISOString()
    const result = this.db
      .prepare(
        `UPDATE sessions
         SET run_status = 'running', run_error = NULL, run_step = 0,
             run_started_at = ?, run_finished_at = NULL, updated_at = ?
         WHERE id = ?`
      )
      .run(now, now, id)
    if (Number(result.changes) === 0) throw new Error('会话不存在')
  }

  updateSessionRunProgress(id: string, step: number): void {
    this.db
      .prepare(
        `UPDATE sessions
         SET run_step = ?
         WHERE id = ? AND run_status = 'running'`
      )
      .run(Math.max(0, Math.floor(step)), id)
  }

  finishSessionRun(
    id: string,
    status: Extract<SessionRunStatus, 'completed' | 'error' | 'cancelled'>,
    error: string | null = null
  ): void {
    const now = new Date().toISOString()
    this.db
      .prepare(
        `UPDATE sessions
         SET run_status = ?, run_error = ?, run_finished_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(status, error?.trim() || null, now, now, id)
  }

  updateSessionSummary(id: string, summary: string, cursor: number): void {
    this.db
      .prepare(
        'UPDATE sessions SET summary = ?, summary_cursor = ?, updated_at = ? WHERE id = ?'
      )
      .run(summary, cursor, new Date().toISOString(), id)
  }

  private mapSession(row: Row): Session {
    const kind = asString(row.kind)
    return {
      id: asString(row.id),
      title: asString(row.title),
      summary: asString(row.summary),
      summaryCursor: asNumber(row.summary_cursor),
      model: asNullableString(row.model),
      reasoningEffort: REASONING_EFFORTS.find((effort) => effort === row.reasoning_effort) ?? null,
      workspacePath: asNullableString(row.workspace_path),
      videoProfile:
        row.video_profile_json === null || row.video_profile_json === undefined
          ? null
          : normalizeCutOutputProfile(safeParseRecord(row.video_profile_json)),
      trendlumeProfile:
        row.trendlume_profile_json === null ||
        row.trendlume_profile_json === undefined
          ? null
          : normalizeTrendlumeGenerationProfile(
              safeParseRecord(row.trendlume_profile_json)
            ),
      permissionMode:
        row.permission_mode === 'auto' || row.permission_mode === 'full'
          ? row.permission_mode
          : 'ask',
      goal: asNullableString(row.goal),
      planMode: asNumber(row.plan_mode) === 1,
      computerTarget: asString(row.computer_target) === 'host' ? 'host' : 'agent',
      agentProfileId: asNullableString(row.agent_profile_id),
      parentSessionId: asNullableString(row.parent_session_id),
      parentRunId: asNullableString(row.parent_run_id),
      delegationToolCallId: asNullableString(row.delegation_tool_call_id),
      kind:
        kind === 'delegated' || kind === 'standalone' ? kind : 'root',
      runStatus: asSessionRunStatus(row.run_status),
      runError: asNullableString(row.run_error),
      runStep: asNumber(row.run_step),
      runStartedAt: asNullableString(row.run_started_at),
      runFinishedAt: asNullableString(row.run_finished_at),
      pinnedAt: asNullableString(row.pinned_at),
      unread: asNumber(row.unread) === 1,
      archivedAt: asNullableString(row.archived_at),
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

  getVideoJobByAutovideoId(autovideoJobId: string): VideoJobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM video_jobs WHERE autovideo_job_id = ?')
      .get(autovideoJobId) as Row | undefined
    return row ? this.mapVideoJob(row) : null
  }

  saveVideoJob(input: {
    autovideoJobId: string
    sessionId: string
    toolCallId?: string | null
    title?: string
    status: VideoJobStatus
    progress?: number
    error?: string | null
    artifacts?: VideoArtifactView[]
    localOutputPath?: string | null
    finishedAt?: string | null
  }): VideoJobRecord {
    const existing = this.getVideoJobByAutovideoId(input.autovideoJobId)
    const now = new Date().toISOString()
    if (existing) {
      this.db
        .prepare(
          `UPDATE video_jobs
           SET title = ?, status = ?, progress = ?, error = ?, artifacts_json = ?,
               local_output_path = ?, updated_at = ?, finished_at = ?
           WHERE autovideo_job_id = ?`
        )
        .run(
          input.title?.trim() || existing.title,
          input.status,
          input.progress ?? existing.progress,
          input.error === undefined ? existing.error : input.error,
          JSON.stringify(input.artifacts ?? existing.artifacts),
          input.localOutputPath === undefined
            ? existing.localOutputPath
            : input.localOutputPath,
          now,
          input.finishedAt === undefined ? existing.finishedAt : input.finishedAt,
          input.autovideoJobId
        )
      return this.getVideoJobByAutovideoId(input.autovideoJobId)!
    }
    const id = randomUUID()
    const finishedAt =
      input.finishedAt === undefined
        ? isTerminalVideoStatus(input.status)
          ? now
          : null
        : input.finishedAt
    this.db
      .prepare(
        `INSERT INTO video_jobs
          (id, autovideo_job_id, session_id, tool_call_id, title, status, progress,
           error, artifacts_json, local_output_path, notified, created_at, updated_at,
           finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(
        id,
        input.autovideoJobId,
        input.sessionId,
        input.toolCallId ?? null,
        input.title?.trim() ?? '',
        input.status,
        input.progress ?? 0,
        input.error ?? null,
        JSON.stringify(input.artifacts ?? []),
        input.localOutputPath ?? null,
        now,
        now,
        finishedAt
      )
    return this.getVideoJobByAutovideoId(input.autovideoJobId)!
  }

  updateVideoJob(
    autovideoJobId: string,
    patch: {
      status?: VideoJobStatus
      progress?: number
      error?: string | null
      artifacts?: VideoArtifactView[]
      localOutputPath?: string | null
      finishedAt?: string | null
      notified?: boolean
      title?: string
    }
  ): VideoJobRecord {
    const existing = this.getVideoJobByAutovideoId(autovideoJobId)
    if (!existing) throw new Error('视频任务记录不存在')
    const status = patch.status ?? existing.status
    const now = new Date().toISOString()
    this.db
      .prepare(
        `UPDATE video_jobs
         SET title = ?, status = ?, progress = ?, error = ?, artifacts_json = ?,
             local_output_path = ?, notified = ?, updated_at = ?, finished_at = ?
         WHERE autovideo_job_id = ?`
      )
      .run(
        patch.title?.trim() || existing.title,
        status,
        patch.progress ?? existing.progress,
        patch.error === undefined ? existing.error : patch.error,
        JSON.stringify(patch.artifacts ?? existing.artifacts),
        patch.localOutputPath === undefined
          ? existing.localOutputPath
          : patch.localOutputPath,
        (patch.notified ?? existing.notified) ? 1 : 0,
        now,
        patch.finishedAt === undefined
          ? isTerminalVideoStatus(status) && !existing.finishedAt
            ? now
            : existing.finishedAt
          : patch.finishedAt,
        autovideoJobId
      )
    return this.getVideoJobByAutovideoId(autovideoJobId)!
  }

  listVideoJobs(limit = 100): VideoJobRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM video_jobs ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(500, limit))) as Row[]
    return rows.map((row) => this.mapVideoJob(row))
  }

  listActiveVideoJobs(): VideoJobRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM video_jobs
         WHERE status IN ('PENDING','QUEUED','RUNNING','RETRYING')
         ORDER BY updated_at ASC`
      )
      .all() as Row[]
    return rows.map((row) => this.mapVideoJob(row))
  }

  listTerminalVideoJobsNeedingCompletion(limit = 100): VideoJobRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM video_jobs
         WHERE status IN ('SUCCEEDED','FAILED','CANCELED','TIMEOUT')
           AND notified = 0
         ORDER BY finished_at ASC, updated_at ASC
         LIMIT ?`
      )
      .all(Math.max(1, Math.min(500, limit))) as Row[]
    return rows.map((row) => this.mapVideoJob(row))
  }

  hasVideoResultMessage(sessionId: string, autovideoJobId: string): boolean {
    const marker = `"toolCallId":"video-result-${autovideoJobId}"`
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM messages
         WHERE session_id = ? AND parts_json LIKE ?
         LIMIT 1`
      )
      .get(sessionId, `%${marker}%`) as Row | undefined
    return Boolean(row)
  }

  countActiveVideoJobs(): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS total FROM video_jobs
         WHERE status IN ('PENDING','QUEUED','RUNNING','RETRYING')`
      )
      .get() as Row
    return asNumber(row.total)
  }

  private mapVideoJob(row: Row): VideoJobRecord {
    let artifacts: VideoArtifactView[] = []
    try {
      const parsed: unknown = JSON.parse(asString(row.artifacts_json, '[]'))
      if (Array.isArray(parsed)) artifacts = parsed as VideoArtifactView[]
    } catch {
      artifacts = []
    }
    return {
      id: asString(row.id),
      autovideoJobId: asString(row.autovideo_job_id),
      sessionId: asString(row.session_id),
      toolCallId: asNullableString(row.tool_call_id),
      title: asString(row.title),
      status: asVideoJobStatus(row.status),
      progress: asNumber(row.progress),
      error: asNullableString(row.error),
      artifacts,
      localOutputPath: asNullableString(row.local_output_path),
      notified: asNumber(row.notified) === 1,
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at),
      finishedAt: asNullableString(row.finished_at)
    }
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

  getRecentMessagesAfter(
    sessionId: string,
    sequence: number,
    limit: number
  ): ChatMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM messages
           WHERE session_id = ? AND sequence > ?
           ORDER BY sequence DESC LIMIT ?
         ) ORDER BY sequence ASC`
      )
      .all(sessionId, sequence, limit) as Row[]
    return rows.map((row) => this.mapMessage(row))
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
           SET scope = ?, workspace_path = ?, key = ?, content = ?, source_session_id = ?,
               owner_agent_id = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          draft.scope,
          workspacePath,
          draft.key.trim(),
          draft.content.trim(),
          draft.sourceSessionId ?? asNullableString(existing.source_session_id),
          draft.ownerAgentId ?? asNullableString(existing.owner_agent_id),
          now,
          id
        )
      this.db.prepare('DELETE FROM memory_fts WHERE id = ?').run(id)
    } else {
      this.db
        .prepare(
          `INSERT INTO memories
            (id, scope, workspace_path, key, content, source_session_id, owner_agent_id,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          draft.scope,
          workspacePath,
          draft.key.trim(),
          draft.content.trim(),
          draft.sourceSessionId ?? null,
          draft.ownerAgentId ?? null,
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

  searchMemoriesFts(
    query: string,
    workspacePath: string | null,
    limit: number,
    ownerAgentId?: string | null
  ): MemoryRecord[] {
    const phrase = `"${query.replace(/"/g, '""')}"`
    const ownerClause =
      ownerAgentId === undefined
        ? ''
        : 'AND (m.owner_agent_id = ? OR m.owner_agent_id IS NULL)'
    const parameters: Array<string | number | null> = [phrase, workspacePath]
    if (ownerAgentId !== undefined) parameters.push(ownerAgentId)
    parameters.push(limit)
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memory_fts f
         JOIN memories m ON m.id = f.id
         WHERE memory_fts MATCH ?
           AND (m.scope = 'global' OR (m.scope = 'workspace' AND m.workspace_path = ?))
           ${ownerClause}
         ORDER BY rank
         LIMIT ?`
      )
      .all(...parameters) as Row[]
    return rows.map((row) => this.mapMemory(row))
  }

  searchMemoriesLike(
    query: string,
    workspacePath: string | null,
    limit: number,
    ownerAgentId?: string | null
  ): MemoryRecord[] {
    const like = `%${query.replace(/[%_]/g, (match) => `\\${match}`)}%`
    const ownerClause =
      ownerAgentId === undefined
        ? ''
        : 'AND (owner_agent_id = ? OR owner_agent_id IS NULL)'
    const parameters: Array<string | number | null> = [
      like,
      like,
      workspacePath
    ]
    if (ownerAgentId !== undefined) parameters.push(ownerAgentId)
    parameters.push(limit)
    const rows = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE (key LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
           AND (scope = 'global' OR (scope = 'workspace' AND workspace_path = ?))
           ${ownerClause}
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(...parameters) as Row[]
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
      ownerAgentId: asNullableString(row.owner_agent_id),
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

  listPlugins(): PluginRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM plugins ORDER BY created_at ASC')
      .all() as Row[]
    return rows.map((row) => this.mapPlugin(row))
  }

  getPlugin(id: string): PluginRecord | null {
    const row = this.db.prepare('SELECT * FROM plugins WHERE id = ?').get(id) as Row | undefined
    return row ? this.mapPlugin(row) : null
  }

  savePlugin(
    draft: Omit<PluginRecord, 'createdAt' | 'updatedAt'>
  ): PluginRecord {
    const now = new Date().toISOString()
    const existing = this.getPlugin(draft.id)
    if (existing) {
      this.db
        .prepare(
          `UPDATE plugins
           SET package_name = ?, name = ?, version = ?, description = ?, source = ?,
               spec = ?, format = ?, home_path = ?, package_path = ?, enabled = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          draft.packageName,
          draft.name,
          draft.version,
          draft.description,
          draft.source,
          draft.spec,
          draft.format,
          draft.homePath,
          draft.packagePath,
          draft.enabled ? 1 : 0,
          now,
          draft.id
        )
    } else {
      this.db
        .prepare(
          `INSERT INTO plugins
            (id, package_name, name, version, description, source, spec, format,
             home_path, package_path, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          draft.id,
          draft.packageName,
          draft.name,
          draft.version,
          draft.description,
          draft.source,
          draft.spec,
          draft.format,
          draft.homePath,
          draft.packagePath,
          draft.enabled ? 1 : 0,
          now,
          now
        )
    }
    return this.getPlugin(draft.id)!
  }

  setPluginEnabled(id: string, enabled: boolean): PluginRecord {
    const now = new Date().toISOString()
    this.db
      .prepare('UPDATE plugins SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, now, id)
    const record = this.getPlugin(id)
    if (!record) throw new Error('插件不存在')
    return record
  }

  deletePlugin(id: string): void {
    this.db.prepare('DELETE FROM plugins WHERE id = ?').run(id)
  }

  listSkills(): SkillRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM skills ORDER BY created_at ASC')
      .all() as Row[]
    return rows.map((row) => this.mapSkill(row))
  }

  getSkill(id: string): SkillRecord | null {
    const row = this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as
      | Row
      | undefined
    return row ? this.mapSkill(row) : null
  }

  getSkillByName(name: string): SkillRecord | null {
    const row = this.db
      .prepare('SELECT * FROM skills WHERE name = ? COLLATE NOCASE')
      .get(name) as Row | undefined
    return row ? this.mapSkill(row) : null
  }

  saveSkill(
    draft: Omit<SkillRecord, 'createdAt' | 'updatedAt'>
  ): SkillRecord {
    const now = new Date().toISOString()
    const existing = this.getSkill(draft.id)
    if (existing) {
      this.db
        .prepare(
          `UPDATE skills
           SET name = ?, description = ?, source = ?, spec = ?, root_path = ?,
               enabled = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          draft.name,
          draft.description,
          draft.source,
          draft.spec,
          draft.rootPath,
          draft.enabled ? 1 : 0,
          now,
          draft.id
        )
    } else {
      this.db
        .prepare(
          `INSERT INTO skills
            (id, name, description, source, spec, root_path, enabled,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          draft.id,
          draft.name,
          draft.description,
          draft.source,
          draft.spec,
          draft.rootPath,
          draft.enabled ? 1 : 0,
          now,
          now
        )
    }
    return this.getSkill(draft.id)!
  }

  setSkillEnabled(id: string, enabled: boolean): SkillRecord {
    const now = new Date().toISOString()
    this.db
      .prepare('UPDATE skills SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, now, id)
    const record = this.getSkill(id)
    if (!record) throw new Error('技能不存在')
    return record
  }

  deleteSkill(id: string): void {
    this.db.prepare('DELETE FROM skills WHERE id = ?').run(id)
  }

  listCapabilityPacks(): CapabilityPackRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM capability_packs ORDER BY id ASC')
      .all() as Row[]
    return rows.map((row) => this.mapCapabilityPack(row))
  }

  getCapabilityPack(id: string): CapabilityPackRecord | null {
    const row = this.db
      .prepare('SELECT * FROM capability_packs WHERE id = ?')
      .get(id) as Row | undefined
    return row ? this.mapCapabilityPack(row) : null
  }

  saveCapabilityPack(
    id: string,
    input: {
      version?: string
      rootPath?: string
      status: CapabilityPackRecord['status']
      lastError?: string | null
    }
  ): CapabilityPackRecord {
    const now = new Date().toISOString()
    const existing = this.getCapabilityPack(id)
    if (existing) {
      this.db
        .prepare(
          `UPDATE capability_packs
           SET version = ?, root_path = ?, status = ?, last_error = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.version ?? existing.version,
          input.rootPath ?? existing.rootPath,
          input.status,
          input.lastError ?? null,
          now,
          id
        )
    } else {
      this.db
        .prepare(
          `INSERT INTO capability_packs
            (id, version, root_path, status, last_error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.version ?? '',
          input.rootPath ?? '',
          input.status,
          input.lastError ?? null,
          now,
          now
        )
    }
    return this.getCapabilityPack(id)!
  }

  deleteCapabilityPack(id: string): void {
    this.db.prepare('DELETE FROM capability_packs WHERE id = ?').run(id)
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

  private mapCapabilityPack(row: Row): CapabilityPackRecord {
    const rawStatus = asString(row.status)
    const status: CapabilityPackRecord['status'] =
      rawStatus === 'ready' ||
      rawStatus === 'installing' ||
      rawStatus === 'error'
        ? rawStatus
        : 'not-installed'
    return {
      id: asString(row.id),
      version: asString(row.version),
      rootPath: asString(row.root_path),
      status,
      lastError: asNullableString(row.last_error),
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
    }
  }

  private mapPlugin(row: Row): PluginRecord {
    return {
      id: asString(row.id),
      packageName: asString(row.package_name),
      name: asString(row.name),
      version: asString(row.version),
      description: asString(row.description),
      source: asString(row.source) === 'registry' ? 'registry' : 'directory',
      spec: asString(row.spec),
      format: asString(row.format) === 'dsh' ? 'dsh' : 'huiagent',
      homePath: asString(row.home_path),
      packagePath: asString(row.package_path),
      enabled: asNumber(row.enabled) === 1,
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
    }
  }

  private mapSkill(row: Row): SkillRecord {
    return {
      id: asString(row.id),
      name: asString(row.name),
      description: asString(row.description),
      source: asString(row.source) === 'github' ? 'github' : 'directory',
      spec: asString(row.spec),
      rootPath: asString(row.root_path),
      enabled: asNumber(row.enabled) === 1,
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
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
