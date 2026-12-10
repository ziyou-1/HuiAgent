import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { HuiDatabase } from '../../src/main/db/database'
import {
  createDefaultCutOutputProfile,
  createDefaultTrendlumeGenerationProfile
} from '../../src/shared/contracts'

const databases: HuiDatabase[] = []

function database(): HuiDatabase {
  const db = new HuiDatabase(':memory:')
  databases.push(db)
  return db
}

afterEach(() => {
  while (databases.length > 0) databases.pop()?.close()
})

describe('HuiDatabase', () => {
  it('initializes default settings and persists overrides', () => {
    const db = database()
    expect(db.getSettings().systemPrompt).toContain('HuiAgent')
    expect(db.getSettings().workspacePath).toBeNull()
    const saved = db.saveSettings({ systemPrompt: '自定义提示词', workspacePath: null })
    expect(saved.systemPrompt).toBe('自定义提示词')
  })

  it('stores ordered messages and updates generated content', () => {
    const db = database()
    const session = db.createSession()
    const user = db.addMessage(session.id, 'user', [{ type: 'text', text: '你好' }])
    const assistant = db.addMessage(session.id, 'assistant', [])
    assistant.parts = [{ type: 'text', text: '你好，我是 HuiAgent。' }]
    db.updateMessage(assistant)

    const messages = db.getMessages(session.id)
    expect(messages).toHaveLength(2)
    expect(messages[0]?.id).toBe(user.id)
    expect(messages[1]?.content).toContain('HuiAgent')
  })

  it('persists session organization state and branches through a message', () => {
    const db = database()
    const source = db.createSession(
      '项目排查',
      null,
      'D:\\Projects\\Alpha',
      'auto'
    )
    const firstUser = db.addMessage(source.id, 'user', [
      { type: 'text', text: '第一问' }
    ])
    const firstAssistant = db.addMessage(source.id, 'assistant', [
      { type: 'text', text: '第一答' }
    ])
    db.addMessage(source.id, 'user', [{ type: 'text', text: '第二问' }])
    db.addMessage(source.id, 'assistant', [{ type: 'text', text: '第二答' }])
    db.updateSessionSummary(source.id, '较早内容摘要', 2)
    db.setSessionReasoningEffort(source.id, 'high')

    const pinned = db.setSessionPinned(source.id, true)
    expect(pinned.pinnedAt).toBeTruthy()
    expect(db.setSessionUnread(source.id, true).unread).toBe(true)
    const archived = db.setSessionArchived(source.id, true)
    expect(archived.archivedAt).toBeTruthy()
    expect(db.listSessions().map((session) => session.id)).toContain(source.id)

    const branched = db.branchSession(source.id, firstAssistant.id)
    expect(branched).toMatchObject({
      title: '项目排查 · 分支',
      summary: '',
      summaryCursor: 0,
      reasoningEffort: 'high',
      workspacePath: 'D:\\Projects\\Alpha',
      permissionMode: 'auto',
      pinnedAt: null,
      unread: false,
      archivedAt: null,
      runStatus: 'idle'
    })
    const copied = db.getMessages(branched.id)
    expect(copied.map((message) => message.content)).toEqual(['第一问', '第一答'])
    expect(copied.map((message) => message.id)).not.toContain(firstUser.id)
    expect(copied.map((message) => message.id)).not.toContain(firstAssistant.id)
    expect(db.getMessages(source.id)).toHaveLength(4)

    const complete = db.branchSession(source.id)
    expect(db.getMessages(complete.id)).toHaveLength(4)
  })

  it('supports Chinese memory search and workspace scoping', async () => {
    const db = database()
    const workspace = await mkdtemp(join(tmpdir(), 'huiagent-memory-'))
    try {
      const global = db.saveMemory({
        scope: 'global',
        key: '回答偏好',
        content: '用户喜欢简洁直接的中文回答'
      })
      db.saveMemory({
        scope: 'workspace',
        workspacePath: workspace,
        key: '项目代号',
        content: 'Project Falcon'
      })

      const fts = db.searchMemoriesFts('简洁直接', null, 10)
      expect(fts.map((item) => item.id)).toContain(global.id)

      const workspaceMatches = db.searchMemoriesLike('Falcon', workspace, 10)
      expect(workspaceMatches).toHaveLength(1)

      const otherWorkspaceMatches = db.searchMemoriesLike('Falcon', null, 10)
      expect(otherWorkspaceMatches).toHaveLength(0)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('keeps provider secrets out of public profile data', () => {
    const db = database()
    const record = db.saveProvider(
      {
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        isDefault: true
      },
      'encrypted-secret'
    )
    expect(record.apiKeyConfigured).toBe(true)
    expect(record.apiKeyEncrypted).toBe('encrypted-secret')
  })

  it('persists the provider model catalog and the selected session model', () => {
    const db = database()
    const provider = db.saveProvider(
      {
        name: 'Magpie',
        baseUrl: 'http://127.0.0.1:3425/v1',
        model: 'deepseek/deepseek-flash',
        isDefault: true,
        models: [
          {
            id: 'deepseek/deepseek-flash',
            name: 'DeepSeek Flash',
            owner: 'deepseek',
            maxOutputTokens: 32768,
            reasoning: true
          },
          { id: 'group/free-first', name: 'free-first', owner: 'zen' }
        ]
      },
      'encrypted-secret'
    )
    const session = db.createSession()

    expect(provider.models).toHaveLength(2)
    expect(provider.models[0]).toMatchObject({
      maxOutputTokens: 32768,
      reasoning: true
    })
    expect(session.model).toBeNull()
    expect(session.reasoningEffort).toBeNull()
    expect(db.setSessionReasoningEffort(session.id, 'xhigh').reasoningEffort).toBe('xhigh')
    expect(db.getSession(session.id)?.reasoningEffort).toBe('xhigh')
    expect(db.setSessionReasoningEffort(session.id, null).reasoningEffort).toBeNull()
    expect(() => db.setSessionReasoningEffort(session.id, 'invalid' as 'high')).toThrow(/思考档位/)
    expect(session.workspacePath).toBeNull()
    expect(session.videoProfile).toBeNull()
    expect(session.permissionMode).toBe('ask')
    expect(session.goal).toBeNull()
    expect(session.planMode).toBe(false)
    expect(session.computerTarget).toBe('agent')
    expect(db.setSessionModel(session.id, 'group/free-first').model).toBe('group/free-first')
    expect(db.getSession(session.id)?.model).toBe('group/free-first')
    expect(db.setSessionPermissionMode(session.id, 'auto').permissionMode).toBe(
      'auto'
    )
    expect(db.getSession(session.id)?.permissionMode).toBe('auto')
    expect(() =>
      db.setSessionPermissionMode(session.id, 'invalid' as 'ask')
    ).toThrow(/无效/)
    expect(db.setSessionComputerTarget(session.id, 'host').computerTarget).toBe('host')
    expect(db.getSession(session.id)?.computerTarget).toBe('host')
    expect(db.setSessionGoal(session.id, '完成输入框增强').goal).toBe(
      '完成输入框增强'
    )
    expect(db.getSession(session.id)?.goal).toBe('完成输入框增强')
    expect(db.setSessionGoal(session.id, '   ').goal).toBeNull()
    expect(db.setSessionPlanMode(session.id, true).planMode).toBe(true)
    expect(db.getSession(session.id)?.planMode).toBe(true)
    expect(db.setSessionPlanMode(session.id, false).planMode).toBe(false)
    expect(() =>
      db.setSessionComputerTarget(session.id, 'remote' as 'host')
    ).toThrow(/无效/)
  })

  it('stores an independent CutAgent profile for each conversation', () => {
    const db = database()
    const first = db.createSession('第一条视频')
    const second = db.createSession('第二条视频')
    const profile = {
      ...createDefaultCutOutputProfile(),
      ratio: '9:16' as const,
      voice: '老板音色 [boss]',
      voiceSpeed: 2
    }

    const saved = db.setSessionVideoProfile(first.id, profile)
    expect(saved.videoProfile).toMatchObject(profile)
    expect(db.getSession(first.id)?.videoProfile).toMatchObject(profile)
    expect(db.getSession(second.id)?.videoProfile).toBeNull()
  })

  it('stores an independent Trendlume generation profile for each conversation', () => {
    const db = database()
    const first = db.createSession('第一条视频')
    const second = db.createSession('第二条视频')
    const profile = {
      ...createDefaultTrendlumeGenerationProfile(),
      contentMode: 'generated_video' as const,
      stylePreset: 'chinese_ink' as const,
      promptPrefix: '水墨留白，青绿色点缀',
      llmProviderId: 'prov_llm_deepseek',
      searchProviderId: 'prov_search_tavily',
      ttsProviderId: 'prov_tts_comfyui_cosyvoice',
      voiceId: 'kokoro_zf_xiaoxiao',
      speed: 1.15,
      imageProviderId: 'prov_image_comfyui',
      imageWorkflowId: 'image/image_flux.json',
      videoProviderId: 'prov_video_comfyui',
      videoWorkflowId: 'video/video_wan2.1_fusionx.json',
      subtitleHighlightColor: '#FFD84D',
      subtitleHighlightKeywords: ['AI', '增长']
    }

    const saved = db.setSessionTrendlumeProfile(first.id, profile)
    expect(saved.trendlumeProfile).toMatchObject(profile)
    expect(db.getSession(first.id)?.trendlumeProfile).toMatchObject(profile)
    expect(db.getSession(second.id)?.trendlumeProfile).toBeNull()
  })

  it('persists sub-agent profiles and separates standalone from delegated sessions', () => {
    const db = database()
    const provider = db.saveProvider(
      {
        name: 'Mock',
        baseUrl: 'https://example.com/v1',
        model: 'mock-model',
        isDefault: true
      },
      'encrypted-secret'
    )
    const profile = db.saveAgentProfile({
      name: '代码助手',
      description: '读写代码',
      systemPrompt: '你是代码助手',
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: ['read_file', 'write_file'],
      enabled: true
    })
    const standalone = db.createSession(undefined, profile.id)
    expect(standalone.kind).toBe('standalone')
    expect(standalone.agentProfileId).toBe(profile.id)
    expect(standalone.parentSessionId).toBeNull()

    const root = db.createSession()
    const delegated = db.createDelegatedSession({
      agentProfileId: profile.id,
      title: '代码助手 · 检查实现',
      parentSessionId: root.id,
      parentRunId: 'run-parent',
      delegationToolCallId: 'call-1',
      permissionMode: 'auto'
    })
    expect(delegated.kind).toBe('delegated')
    expect(delegated.parentSessionId).toBe(root.id)
    expect(delegated.permissionMode).toBe('auto')
    expect(db.listSessions().map((session) => session.id)).not.toContain(
      delegated.id
    )

    const promoted = db.promoteDelegatedSession(delegated.id)
    expect(promoted.kind).toBe('standalone')
    expect(promoted.parentSessionId).toBeNull()
    expect(promoted.delegationToolCallId).toBeNull()
    expect(promoted.permissionMode).toBe('auto')
    expect(db.listSessions().map((session) => session.id)).toContain(delegated.id)
  })

  it('keeps multiple sessions in the same folder and separates folders', () => {
    const db = database()
    const firstFolder = 'D:\\Projects\\Alpha'
    const secondFolder = 'D:\\Projects\\Beta'
    const first = db.createSession('Alpha 1', null, firstFolder)
    const second = db.createSession('Alpha 2', null, firstFolder)
    const third = db.createSession('Beta 1', null, secondFolder)

    expect(first.workspacePath).toBe(firstFolder)
    expect(second.workspacePath).toBe(firstFolder)
    expect(third.workspacePath).toBe(secondFolder)
    expect(
      db
        .listSessions()
        .filter((session) => session.workspacePath === firstFolder)
        .map((session) => session.id)
    ).toEqual(expect.arrayContaining([first.id, second.id]))
  })

  it('tracks task execution state and recovers unfinished runs on restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'huiagent-run-state-'))
    const path = join(directory, 'huiagent.db')
    let reopened: HuiDatabase | null = null
    try {
      const db = new HuiDatabase(path)
      const session = db.createSession('长任务', null, directory)
      expect(session.runStatus).toBe('idle')

      db.startSessionRun(session.id)
      let current = db.getSession(session.id)
      expect(current?.runStatus).toBe('running')
      expect(current?.runStartedAt).toBeTruthy()

      db.updateSessionRunProgress(session.id, 23)
      current = db.getSession(session.id)
      expect(current?.runStep).toBe(23)

      db.finishSessionRun(session.id, 'completed')
      current = db.getSession(session.id)
      expect(current?.runStatus).toBe('completed')
      expect(current?.runFinishedAt).toBeTruthy()
      db.close()

      const interruptedDb = new HuiDatabase(path)
      const next = interruptedDb.createSession('中断任务', null, directory)
      interruptedDb.startSessionRun(next.id)
      interruptedDb.close()

      reopened = new HuiDatabase(path)
      const recovered = reopened.getSession(next.id)
      expect(recovered?.runStatus).toBe('interrupted')
      expect(recovered?.runError).toContain('中断')
      expect(recovered?.runFinishedAt).toBeTruthy()
    } finally {
      reopened?.close()
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('keeps sub-agent memories private while allowing shared memories', () => {
    const db = database()
    const shared = db.saveMemory({
      scope: 'global',
      key: '共享',
      content: '所有 Agent 可见'
    })
    const first = db.saveMemory({
      scope: 'global',
      key: '私有 A',
      content: 'Agent A 专属',
      ownerAgentId: 'agent-a'
    })
    db.saveMemory({
      scope: 'global',
      key: '私有 B',
      content: 'Agent B 专属',
      ownerAgentId: 'agent-b'
    })

    expect(
      db.searchMemoriesLike('专属', null, 20, 'agent-a').map((item) => item.id)
    ).toContain(first.id)
    expect(
      db.searchMemoriesLike('专属', null, 20, 'agent-a').map((item) => item.id)
    ).not.toContain(
      db.listMemories().find((item) => item.ownerAgentId === 'agent-b')?.id
    )
    expect(
      db.searchMemoriesLike('可见', null, 20, 'agent-a').map((item) => item.id)
    ).toEqual([shared.id])
    expect(
      db.searchMemoriesLike('专属', null, 20, null).map((item) => item.id)
    ).toEqual([])
  })

  it('persists Trendlume review evidence per session, task, job and artifact', () => {
    const db = database()
    const key = {
      sessionId: 'session-1',
      taskId: 'task-1',
      jobId: 'job-1',
      artifactId: 'artifact-1'
    }
    const first = db.saveTrendlumeReview({
      ...key,
      projectId: 'project-1',
      technicalStatus: 'passed',
      contentStatus: 'pending',
      overallStatus: 'pending',
      report: { technical: { status: 'passed' } }
    })
    expect(first.overallStatus).toBe('pending')

    const updated = db.saveTrendlumeReview({
      ...key,
      projectId: 'project-1',
      technicalStatus: 'passed',
      contentStatus: 'passed',
      overallStatus: 'passed',
      report: {
        technical: { status: 'passed' },
        compliance: { status: 'passed' }
      }
    })
    expect(updated.id).toBe(first.id)
    expect(updated.overallStatus).toBe('passed')
    expect(updated.report.compliance).toEqual({ status: 'passed' })
    expect(
      db.getTrendlumeReview({ ...key, sessionId: 'session-2' })
    ).toBeNull()
  })

  it('migrates provider and session tables created by older versions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'huiagent-db-migration-'))
    const path = join(directory, 'huiagent.db')
    let migrated: HuiDatabase | null = null
    try {
      const legacy = new DatabaseSync(path)
      legacy.exec(`
        CREATE TABLE providers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          base_url TEXT NOT NULL,
          model TEXT NOT NULL,
          api_key TEXT NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO providers VALUES (
          'legacy-provider', 'Legacy', 'https://example.com/v1', 'legacy-model',
          'encrypted', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
        );
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          summary_cursor INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO sessions VALUES (
          'legacy-session', '旧会话', '', 0,
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
        );
      `)
      legacy.close()

      migrated = new HuiDatabase(path)
      expect(migrated.getProvider('legacy-provider')?.models).toEqual([])
      expect(migrated.getSession('legacy-session')?.model).toBeNull()
      expect(migrated.getSession('legacy-session')?.reasoningEffort).toBeNull()
      expect(migrated.getSession('legacy-session')?.computerTarget).toBe('agent')
      expect(migrated.getSession('legacy-session')?.agentProfileId).toBeNull()
      expect(migrated.getSession('legacy-session')?.kind).toBe('root')
      expect(migrated.getSession('legacy-session')?.workspacePath).toBeNull()
      expect(migrated.getSession('legacy-session')?.permissionMode).toBe('ask')
      expect(migrated.getSession('legacy-session')?.goal).toBeNull()
      expect(migrated.getSession('legacy-session')?.planMode).toBe(false)
      expect(migrated.getSession('legacy-session')?.runStatus).toBe('idle')
      expect(migrated.getSession('legacy-session')?.pinnedAt).toBeNull()
      expect(migrated.getSession('legacy-session')?.unread).toBe(false)
      expect(migrated.getSession('legacy-session')?.archivedAt).toBeNull()
      expect(migrated.setSessionModel('legacy-session', 'legacy-model').model).toBe('legacy-model')
    } finally {
      migrated?.close()
      await rm(directory, { recursive: true, force: true })
    }
  })
})
