import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createDefaultCutOutputProfile,
  type McpServer
} from '../../src/shared/contracts'
import { AgentProfileService } from '../../src/main/agent/agent-profile-service'
import { HuiDatabase } from '../../src/main/db/database'
import { ProviderService } from '../../src/main/providers/provider-service'
import { MemorySecretStore } from '../../src/main/security/secret-store'
import {
  CUT_AGENT_BASE_TOOL_KEYS,
  CUT_AGENT_NAME,
  CUT_AGENT_SYSTEM_PROMPT,
  CUT_AGENT_TOOL_KEYS,
  LEGACY_CUT_AGENT_SYSTEM_PROMPTS
} from '../../src/main/video/tool-keys'
import {
  LEGACY_VIDEO_CREATOR_STEP_LIMIT_MARKER,
  LEGACY_VIDEO_CREATOR_SYSTEM_PROMPTS,
  SUPERSEDED_VIDEO_CREATOR_STEP_TEXT_MARKER,
  VIDEO_CREATOR_AGENT_NAME,
  VIDEO_CREATOR_SYSTEM_PROMPT,
  VIDEO_CREATOR_TOOL_KEYS
} from '../../src/main/trendlume/tool-keys'

const databases: HuiDatabase[] = []
const temporaryDirectories: string[] = []

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close()
  while (temporaryDirectories.length > 0) {
    await rm(temporaryDirectories.pop()!, { recursive: true, force: true })
  }
})

describe('AgentProfileService', () => {
  it('validates provider references and prevents deleting referenced agents', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    const profile = await profiles.save({
      name: '代码助手',
      description: '代码任务',
      systemPrompt: '你是代码助手',
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: ['read_file'],
      enabled: true
    })

    expect(() => providers.remove(provider.id)).toThrow(/子 Agent/)
    const session = db.createSession(undefined, profile.id)
    expect(() => profiles.remove(profile.id)).toThrow(/只能停用/)
    db.deleteSession(session.id)
    expect(() => profiles.remove(profile.id)).not.toThrow()
  })

  it('rejects duplicate and reserved agent names', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    const draft = {
      description: '',
      systemPrompt: '子 Agent',
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: [],
      enabled: true
    }
    await profiles.save({ ...draft, name: '研究者' })
    await expect(profiles.save({ ...draft, name: '研究者' })).rejects.toThrow(
      /已存在/
    )
    await expect(profiles.save({ ...draft, name: 'huiagent' })).rejects.toThrow(
      /保留/
    )
  })

  it('adds apply_patch when a writable agent is saved or migrated', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })

    const saved = await profiles.save({
      name: '新代码助手',
      description: '',
      systemPrompt: '编辑代码',
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: ['read_file', 'write_file'],
      enabled: true
    })
    expect(saved.allowedTools).toEqual(
      expect.arrayContaining(['write_file', 'apply_patch'])
    )

    const legacy = db.saveAgentProfile(
      {
        name: '旧代码助手',
        description: '',
        systemPrompt: '编辑代码',
        providerId: provider.id,
        model: 'mock-model',
        workspacePath: null,
        allowedTools: ['read_file', 'write_file'],
        enabled: true
      },
      null
    )
    profiles.prepareAll()
    expect(db.getAgentProfile(legacy.id)?.allowedTools).toContain('apply_patch')
  })

  it('enables local audio analysis for agents that can read files', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    const fire = db.saveAgentProfile(
      {
        name: 'FireAgent',
        description: '',
        systemPrompt: '热点情报',
        providerId: provider.id,
        model: 'mock-model',
        workspacePath: null,
        allowedTools: ['read_file'],
        enabled: true
      },
      null
    )

    profiles.prepareAll()

    expect(db.getAgentProfile(fire.id)?.allowedTools).toContain('audio_analyze')
  })

  it('lazily creates the built-in CutAgent once with the parent workspace', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const workspace = await mkdtemp(join(tmpdir(), 'huiagent-cutagent-'))
    temporaryDirectories.push(workspace)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })

    expect(db.listAgentProfiles()).toHaveLength(0)
    const first = profiles.ensureCutAgent(workspace)
    const second = profiles.ensureCutAgent(workspace)

    expect(second.id).toBe(first.id)
    expect(db.listAgentProfiles()).toHaveLength(1)
    expect(first).toMatchObject({
      name: CUT_AGENT_NAME,
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: workspace,
      videoProfile: {
        ratio: '16:9',
        subtitles: true,
        generateVoice: true,
        voice: 'default'
      },
      enabled: true
    })
    expect(first.allowedTools).toEqual(
      expect.arrayContaining([...CUT_AGENT_TOOL_KEYS])
    )

    db.setAgentProfileEnabled(first.id, false)
    const reenabled = profiles.ensureCutAgent(workspace)
    expect(reenabled.id).toBe(first.id)
    expect(reenabled.enabled).toBe(true)
    expect(db.listAgentProfiles()).toHaveLength(1)
  })

  it('catalogs CutAgent without activating it before or after provider setup', () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)

    expect(profiles.ensureCutAgentForCatalog()).toBeNull()
    expect(db.listAgentProfiles()).toHaveLength(0)

    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    const first = profiles.ensureCutAgentForCatalog()
    const second = profiles.ensureCutAgentForCatalog()

    expect(first).toMatchObject({
      name: CUT_AGENT_NAME,
      providerId: provider.id,
      enabled: true
    })
    expect(second?.id).toBe(first?.id)
    expect(db.listAgentProfiles()).toHaveLength(1)

    db.setAgentProfileEnabled(first!.id, false)
    expect(profiles.ensureCutAgentForCatalog()).toMatchObject({
      id: first!.id,
      enabled: false
    })
  })

  it('persists and normalizes a per-agent CutAgent video profile', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })

    const saved = await profiles.save({
      name: 'CutAgent 自定义',
      description: '测试视频配置',
      systemPrompt: '你是视频剪辑助手',
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      videoProfile: {
        ...createDefaultCutOutputProfile(),
        ratio: '9:16',
        variants: ['vertical', 'horizontal', 'square'],
        subtitleFontScale: 9,
        subtitlePrimaryColor: '#ffd166',
        subtitleHighlightColor: '#ffd84d',
        subtitleHighlightKeywords: ['AI', ' AI ', '增长', ''],
        voice: '老板音色 [boss]'
      },
      allowedTools: ['cut_plan_production'],
      enabled: true
    })

    expect(saved.videoProfile).toMatchObject({
      ratio: '9:16',
      variants: ['horizontal', 'square'],
      subtitleFontScale: 1.8,
      subtitlePrimaryColor: '#FFD166',
      subtitleHighlightColor: '#FFD84D',
      subtitleHighlightKeywords: ['AI', '增长'],
      voice: '老板音色 [boss]'
    })
    expect(db.getAgentProfile(saved.id)?.videoProfile).toEqual(
      saved.videoProfile
    )
  })

  it('migrates the legacy built-in CutAgent prompt and broad tool set', () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    db.saveAgentProfile({
      name: CUT_AGENT_NAME,
      description: '旧版 CutAgent',
      systemPrompt: LEGACY_CUT_AGENT_SYSTEM_PROMPTS[0],
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: [
        ...CUT_AGENT_BASE_TOOL_KEYS,
        'terminal:write',
        'browser:act',
        'computer_act',
        'trendlume_create_video'
      ],
      enabled: true
    })

    const migrated = profiles.ensureCutAgentForCatalog()

    expect(migrated?.systemPrompt).toBe(CUT_AGENT_SYSTEM_PROMPT)
    expect(migrated?.allowedTools).toEqual([...CUT_AGENT_BASE_TOOL_KEYS])
    expect(migrated?.allowedTools).not.toContain('terminal:write')
  })

  it('assigns the video workspace to a CutAgent with no workspace', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    const root = await mkdtemp(join(tmpdir(), 'huiagent-cut-workspace-'))
    temporaryDirectories.push(root)
    const workspace = join(root, 'cutagent')
    await mkdir(workspace, { recursive: true })
    db.saveAgentProfile({
      name: CUT_AGENT_NAME,
      description: 'CutAgent',
      systemPrompt: CUT_AGENT_SYSTEM_PROMPT,
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      videoProfile: createDefaultCutOutputProfile(),
      allowedTools: [...CUT_AGENT_BASE_TOOL_KEYS],
      enabled: true
    })

    const profiles = new AgentProfileService(db, providers, workspace)
    expect(profiles.ensureCutAgent()?.workspacePath).toBe(workspace)
  })

  it('adds voice discovery when migrating the previous built-in CutAgent prompt', () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    db.saveAgentProfile({
      name: CUT_AGENT_NAME,
      description: 'CutAgent',
      systemPrompt: LEGACY_CUT_AGENT_SYSTEM_PROMPTS[1],
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: CUT_AGENT_BASE_TOOL_KEYS.filter(
        (key) => key !== 'cut_list_voices'
      ),
      enabled: true
    })

    const migrated = profiles.ensureCutAgentForCatalog()

    expect(migrated?.systemPrompt).toBe(CUT_AGENT_SYSTEM_PROMPT)
    expect(migrated?.allowedTools).toContain('cut_list_voices')
  })

  it('removes the one-evaluation cap from the voice-enabled CutAgent prompt', () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    db.saveAgentProfile({
      name: CUT_AGENT_NAME,
      description: 'CutAgent',
      systemPrompt: LEGACY_CUT_AGENT_SYSTEM_PROMPTS[2],
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: [...CUT_AGENT_BASE_TOOL_KEYS],
      enabled: true
    })

    const migrated = profiles.ensureCutAgentForCatalog()

    expect(migrated?.systemPrompt).toBe(CUT_AGENT_SYSTEM_PROMPT)
    expect(migrated?.systemPrompt).not.toContain('最多再调用一次')
    expect(migrated?.systemPrompt).not.toContain('只修正一次')
  })

  it('upgrades the older CutAgent prompt that truncated long tool calls', () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    db.saveAgentProfile({
      name: CUT_AGENT_NAME,
      description: 'CutAgent',
      systemPrompt: LEGACY_CUT_AGENT_SYSTEM_PROMPTS[3],
      providerId: providers.getDefaultRecord().id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: [...CUT_AGENT_BASE_TOOL_KEYS],
      enabled: true
    })

    const migrated = profiles.ensureCutAgentForCatalog()

    expect(migrated?.systemPrompt).toBe(CUT_AGENT_SYSTEM_PROMPT)
    expect(migrated?.systemPrompt).toContain('工具参数 JSON 太长被截断')
  })

  it('upgrades the built-in CutAgent to read subtitle frames', () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const provider = providers.save({
      name: 'Mock', baseUrl: 'https://example.com/v1', model: 'mock-model',
      apiKey: 'sk-test', isDefault: true
    })
    const oldPrompt = CUT_AGENT_SYSTEM_PROMPT.replace(
      'video_read_subtitle_frames', 'read_subtitle_frames_old'
    )
    db.saveAgentProfile({
      name: CUT_AGENT_NAME,
      description: 'CutAgent',
      systemPrompt: oldPrompt,
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: CUT_AGENT_BASE_TOOL_KEYS.filter(
        (key) => key !== 'video_read_subtitle_frames'
      ),
      enabled: true
    })

    const migrated = new AgentProfileService(db, providers).ensureCutAgentForCatalog()
    expect(migrated?.systemPrompt).toBe(CUT_AGENT_SYSTEM_PROMPT)
    expect(migrated?.allowedTools).toContain('video_read_subtitle_frames')
  })

  it('creates the built-in VideoCreatorAgent in its configured workspace', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const root = await mkdtemp(join(tmpdir(), 'huiagent-videocreator-'))
    temporaryDirectories.push(root)
    const workspace = join(root, 'videocreator')
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(
      db,
      providers,
      null,
      () => workspace
    )
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })

    expect(profiles.ensureVideoCreatorAgentForCatalog()).toMatchObject({
      name: VIDEO_CREATOR_AGENT_NAME,
      workspacePath: workspace
    })
    const first = profiles.ensureVideoCreatorAgent()
    const second = profiles.ensureVideoCreatorAgent()

    expect(first.name).toBe(VIDEO_CREATOR_AGENT_NAME)
    expect(first.workspacePath).toBe(workspace)
    expect(first.providerId).toBe(provider.id)
    expect(first.allowedTools).toEqual(
      expect.arrayContaining([...VIDEO_CREATOR_TOOL_KEYS])
    )
    expect(first.allowedTools).not.toContain('write_file')
    expect(second.id).toBe(first.id)
    expect(db.listAgentProfiles()).toHaveLength(1)
  })

  it('does not re-enable a disabled VideoCreatorAgent during catalog refresh', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const workspace = await mkdtemp(join(tmpdir(), 'huiagent-videocreator-'))
    temporaryDirectories.push(workspace)
    providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    const created = profiles.ensureVideoCreatorAgent()
    db.setAgentProfileEnabled(created.id, false)

    expect(profiles.ensureVideoCreatorAgentForCatalog()).toMatchObject({
      id: created.id,
      enabled: false
    })
    expect(profiles.ensureVideoCreatorAgent().enabled).toBe(true)
  })

  it('adds Trendlume voice discovery when migrating VideoCreatorAgent', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    db.saveAgentProfile({
      name: VIDEO_CREATOR_AGENT_NAME,
      description: 'VideoCreatorAgent',
      systemPrompt: LEGACY_VIDEO_CREATOR_SYSTEM_PROMPTS[0],
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: [
        'list_directory',
        'read_file',
        ...VIDEO_CREATOR_TOOL_KEYS.filter(
          (key) => key !== 'trendlume_list_voices'
        )
      ],
      enabled: true
    })

    const migrated = profiles.ensureVideoCreatorAgentForCatalog()

    expect(migrated?.systemPrompt).toBe(VIDEO_CREATOR_SYSTEM_PROMPT)
    expect(migrated?.allowedTools).toContain('trendlume_list_voices')
  })

  it('replaces the stale 12-step VideoCreatorAgent prompt', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    db.saveAgentProfile({
      name: VIDEO_CREATOR_AGENT_NAME,
      description: 'VideoCreatorAgent',
      systemPrompt: `你是 HuiAgent 的视频创作子 Agent（VideoCreatorAgent）。

硬性规则：
- ${LEGACY_VIDEO_CREATOR_STEP_LIMIT_MARKER}；控制轮询次数，优先使用较大 waitSeconds。`,
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: ['list_directory', 'read_file', 'trendlume_create_video'],
      enabled: true
    })

    const migrated = profiles.ensureVideoCreatorAgentForCatalog()

    expect(migrated?.systemPrompt).toBe(VIDEO_CREATOR_SYSTEM_PROMPT)
    expect(migrated?.systemPrompt).not.toContain('12 个工具步骤')
    expect(migrated?.systemPrompt).not.toContain('12 步')
    expect(migrated?.systemPrompt).toContain('不设固定步数')
    expect(migrated?.allowedTools).toContain('trendlume_list_voices')

    const superseded = db.saveAgentProfile(
      {
        ...migrated!,
        systemPrompt: `硬性规则：\n- ${SUPERSEDED_VIDEO_CREATOR_STEP_TEXT_MARKER}。`
      },
      migrated!
    )
    const migratedAgain = profiles.ensureVideoCreatorAgentForCatalog()
    expect(migratedAgain?.id).toBe(superseded.id)
    expect(migratedAgain?.systemPrompt).toBe(VIDEO_CREATOR_SYSTEM_PROMPT)
  })

  it('adds voice discovery without overwriting a customized VideoCreatorAgent prompt', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    db.saveAgentProfile({
      name: VIDEO_CREATOR_AGENT_NAME,
      description: 'VideoCreatorAgent',
      systemPrompt: '用户自定义的视频创作规则。',
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      allowedTools: ['list_directory', 'trendlume_create_video'],
      enabled: true
    })

    const migrated = profiles.ensureVideoCreatorAgentForCatalog()

    expect(migrated?.systemPrompt).toBe('用户自定义的视频创作规则。')
    expect(migrated?.allowedTools).toEqual(
      expect.arrayContaining(['list_directory', 'trendlume_create_video', 'trendlume_list_voices'])
    )
  })

  it('prepares every profile, including agents added after the built-ins', async () => {
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const providers = new ProviderService(db, new MemorySecretStore())
    const profiles = new AgentProfileService(db, providers)
    const provider = providers.save({
      name: 'Mock',
      baseUrl: 'https://example.com/v1',
      model: 'mock-model',
      apiKey: 'sk-test',
      isDefault: true
    })
    const draft = {
      description: '',
      systemPrompt: '你是自定义子 Agent。',
      providerId: provider.id,
      model: 'mock-model',
      workspacePath: null,
      enabled: true
    }
    db.saveMcpServer(
      {
        id: 'server-1',
        name: '搜索服务',
        transport: 'stdio',
        enabled: true,
        command: 'node',
        args: [],
        cwd: ''
      },
      { envEncrypted: null, headersEncrypted: null }
    )
    const readyAgent = await profiles.save({
      ...draft,
      name: '以后新增的 Agent',
      allowedTools: ['mcp:server-1:search']
    })
    await expect(
      profiles.save({
        ...draft,
        name: '缺依赖 Agent',
        allowedTools: ['mcp:missing:search']
      })
    ).rejects.toThrow(/MCP Server 不存在/)
    const missingAgent = db.saveAgentProfile(
      {
        ...draft,
        name: '历史遗留缺依赖 Agent',
        allowedTools: ['mcp:missing:search']
      },
      null
    )
    const server: McpServer = {
      id: 'server-1',
      name: '搜索服务',
      transport: 'stdio',
      enabled: true,
      command: 'node',
      args: [],
      cwd: null,
      url: null,
      hasSecrets: false,
      status: 'connected',
      lastError: null,
      tools: [{ name: 'search', displayName: 'search' }],
      createdAt: '',
      updatedAt: ''
    }

    const report = profiles.prepareAll([server])

    expect(report.agents.map((agent) => agent.name)).toEqual(
      expect.arrayContaining([
        CUT_AGENT_NAME,
        VIDEO_CREATOR_AGENT_NAME,
        readyAgent.name,
        missingAgent.name
      ])
    )
    expect(report.agents.find((agent) => agent.id === readyAgent.id)).toMatchObject({
      ready: true,
      warnings: [],
      errors: []
    })
    const missing = report.agents.find((agent) => agent.id === missingAgent.id)
    expect(missing?.ready).toBe(false)
    expect(missing?.warnings.join('；')).toContain('MCP Server 不存在')
  })
})
