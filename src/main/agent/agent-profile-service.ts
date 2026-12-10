import { stat } from 'node:fs/promises'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import type {
  AgentProfile,
  AgentProfileDraft,
  McpServer
} from '@shared/contracts'
import {
  createDefaultCutOutputProfile,
  normalizeCutOutputProfile
} from '@shared/contracts'
import { DEFAULT_SUBAGENT_PROMPT } from '@shared/defaults'
import type { HuiDatabase } from '../db/database'
import type { ProviderService } from '../providers/provider-service'
import {
  CUT_AGENT_BASE_TOOL_KEYS,
  CUT_AGENT_NAME,
  CUT_AGENT_SYSTEM_PROMPT,
  isLegacyCutAgentPrompt,
  LEGACY_CUT_AGENT_SYSTEM_PROMPTS
} from '../video/tool-keys'
import {
  isLegacyVideoCreatorPrompt,
  VIDEO_CREATOR_AGENT_NAME,
  VIDEO_CREATOR_SYSTEM_PROMPT,
  VIDEO_CREATOR_TOOL_KEYS
} from '../trendlume/tool-keys'

const ROOT_AGENT_NAME = 'HuiAgent'

export interface AgentPreparationResult {
  id: string
  name: string
  enabled: boolean
  ready: boolean
  warnings: string[]
  errors: string[]
}

export interface AgentPreparationReport {
  agents: AgentPreparationResult[]
  setupWarnings: string[]
}

function requireText(value: string, label: string, maxLength: number): string {
  const clean = value.trim()
  if (!clean) throw new Error(`${label}不能为空`)
  if (clean.length > maxLength) throw new Error(`${label}不能超过 ${maxLength} 字符`)
  return clean
}

export class AgentProfileService {
  constructor(
    private readonly db: HuiDatabase,
    private readonly providers: ProviderService,
    private readonly fallbackWorkspace: string | null = null,
    private readonly videoWorkspaceProvider: () => string | null = () => null
  ) {}

  list(): AgentProfile[] {
    return this.db.listAgentProfiles()
  }

  get(id: string): AgentProfile | null {
    return this.db.getAgentProfile(id)
  }

  getEnabled(id: string): AgentProfile {
    const profile = this.db.getAgentProfile(id)
    if (!profile) throw new Error('子 Agent 不存在')
    if (!profile.enabled) throw new Error(`子 Agent“${profile.name}”已停用`)
    return profile
  }

  getEnabledByName(name: string): AgentProfile {
    const profile = this.db.getAgentProfileByName(name)
    if (!profile) throw new Error(`子 Agent“${name}”不存在`)
    if (!profile.enabled) throw new Error(`子 Agent“${profile.name}”已停用`)
    return profile
  }

  /**
   * CutAgent is a built-in sub-agent: it is created on the first delegation
   * (or when the user explicitly opens it) and reused afterwards.
   */
  ensureCutAgent(workspacePath?: string | null): AgentProfile {
    const existing = this.db.getAgentProfileByName(CUT_AGENT_NAME)
    if (existing) {
      const migrated = this.migrateCutAgent(existing)
      return migrated.enabled
        ? migrated
        : this.db.setAgentProfileEnabled(migrated.id, true)
    }
    return this.createCutAgent(workspacePath)
  }

  /**
   * Catalog initialization is intentionally non-activating: it makes the
   * built-in CutAgent visible in the sidebar without overriding a user's
   * explicit disabled state.
   */
  ensureCutAgentForCatalog(): AgentProfile | null {
    const existing = this.db.getAgentProfileByName(CUT_AGENT_NAME)
    if (existing) return this.migrateCutAgent(existing)
    if (!this.db.getDefaultProvider()) return null
    return this.createCutAgent(null)
  }

  private migrateCutAgent(profile: AgentProfile): AgentProfile {
    const legacyPrompt =
      LEGACY_CUT_AGENT_SYSTEM_PROMPTS.includes(
        profile.systemPrompt as (typeof LEGACY_CUT_AGENT_SYSTEM_PROMPTS)[number]
      ) || isLegacyCutAgentPrompt(profile.systemPrompt)
    const allowedTools = legacyPrompt
      ? [...CUT_AGENT_BASE_TOOL_KEYS]
      : [...profile.allowedTools, ...['cut_list_workflows', 'remotion_render'].filter(
          (key) => !profile.allowedTools.includes(key)
        )]
    if (
      !legacyPrompt &&
      profile.videoProfile &&
      profile.workspacePath &&
      allowedTools.length === profile.allowedTools.length
    ) {
      return profile
    }
    return this.db.saveAgentProfile(
      {
        ...profile,
        systemPrompt: legacyPrompt ? CUT_AGENT_SYSTEM_PROMPT : profile.systemPrompt,
        workspacePath: profile.workspacePath ?? this.fallbackWorkspace?.trim() ?? null,
        videoProfile: profile.videoProfile ?? createDefaultCutOutputProfile(),
        allowedTools
      },
      profile
    )
  }

  private createCutAgent(workspacePath?: string | null): AgentProfile {
    const provider = this.providers.getDefaultRecord()
    const requested =
      workspacePath?.trim() ||
      this.fallbackWorkspace?.trim() ||
      this.db.getSettings().workspacePath
    const workspace = requested && existsSync(requested) ? requested : null
    return this.db.saveAgentProfile(
      {
        name: CUT_AGENT_NAME,
        description: '视频自动化剪辑：导入素材、预览、报价、生产、评估与返工',
        systemPrompt: CUT_AGENT_SYSTEM_PROMPT,
        providerId: provider.id,
        model: provider.model,
        workspacePath: workspace,
        videoProfile: createDefaultCutOutputProfile(),
        allowedTools: [...CUT_AGENT_BASE_TOOL_KEYS],
        enabled: true
      },
      null
    )
  }

  ensureVideoCreatorAgent(): AgentProfile {
    const existing = this.db.getAgentProfileByName(VIDEO_CREATOR_AGENT_NAME)
    if (existing) {
      const migrated = this.migrateVideoCreatorAgent(existing)
      return migrated.enabled
        ? migrated
        : this.db.setAgentProfileEnabled(migrated.id, true)
    }
    return this.createVideoCreatorAgent()
  }

  ensureVideoCreatorAgentForCatalog(): AgentProfile | null {
    const existing = this.db.getAgentProfileByName(VIDEO_CREATOR_AGENT_NAME)
    if (existing) return this.migrateVideoCreatorAgent(existing)
    if (!this.db.getDefaultProvider()) return null
    return this.createVideoCreatorAgent()
  }

  private migrateVideoCreatorAgent(profile: AgentProfile): AgentProfile {
    const legacyPrompt = isLegacyVideoCreatorPrompt(profile.systemPrompt)
    const allowedTools = [
      ...new Set([...profile.allowedTools, ...VIDEO_CREATOR_TOOL_KEYS])
    ]
    if (!legacyPrompt && allowedTools.length === profile.allowedTools.length) {
      return profile
    }
    return this.db.saveAgentProfile(
      {
        ...profile,
        systemPrompt: legacyPrompt
          ? VIDEO_CREATOR_SYSTEM_PROMPT
          : profile.systemPrompt,
        allowedTools
      },
      profile
    )
  }

  private createVideoCreatorAgent(): AgentProfile {
    const provider = this.providers.getDefaultRecord()
    const requested = (
      this.videoWorkspaceProvider()?.trim() ||
      this.fallbackWorkspace ||
      ''
    ).trim()
    let workspace: string | null = null
    if (requested) {
      mkdirSync(requested, { recursive: true })
      if (existsSync(requested)) workspace = requested
    }
    return this.db.saveAgentProfile(
      {
        name: VIDEO_CREATOR_AGENT_NAME,
        description:
          '视频创作：从主题或文案生成脚本、分镜、配音和成片，并在导出前完成技术与合规检查',
        systemPrompt: VIDEO_CREATOR_SYSTEM_PROMPT,
        providerId: provider.id,
        model: provider.model,
        workspacePath: workspace,
        allowedTools: [
          'list_directory',
          'read_file',
          ...VIDEO_CREATOR_TOOL_KEYS
        ],
        enabled: true
      },
      null
    )
  }

  /**
   * Startup preparation is generic: every profile in the database is checked
   * here, so agents added later are included without changing this code.
   */
  prepareAll(mcpServers: McpServer[] = []): AgentPreparationReport {
    const setupWarnings: string[] = []
    const builtIns: Array<[string, () => unknown]> = [
      [CUT_AGENT_NAME, () => this.ensureCutAgent()],
      [VIDEO_CREATOR_AGENT_NAME, () => this.ensureVideoCreatorAgent()]
    ]
    for (const [name, ensure] of builtIns) {
      try {
        ensure()
      } catch (error) {
        setupWarnings.push(
          `${name}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
    this.upgradeEditingTools(setupWarnings)
    this.upgradeAudioTool(setupWarnings)
    const servers = new Map(mcpServers.map((server) => [server.id, server]))
    const agents = this.db
      .listAgentProfiles()
      .map((profile) => {
        try {
          return this.inspectAgent(profile, servers)
        } catch (error) {
          return {
            id: profile.id,
            name: profile.name,
            enabled: profile.enabled,
            ready: false,
            warnings: [],
            errors: [
              error instanceof Error ? error.message : String(error)
            ]
          }
        }
      })
    return { agents, setupWarnings }
  }

  private upgradeEditingTools(warnings: string[]): void {
    for (const profile of this.db.listAgentProfiles()) {
      if (
        !profile.allowedTools.includes('write_file') ||
        profile.allowedTools.includes('apply_patch')
      ) {
        continue
      }
      try {
        this.db.saveAgentProfile(
          {
            ...profile,
            allowedTools: [...profile.allowedTools, 'apply_patch']
          },
          profile
        )
      } catch (error) {
        warnings.push(
          `${profile.name}: 无法升级文件编辑工具（${
            error instanceof Error ? error.message : String(error)
          }）`
        )
      }
    }
  }

  /**
   * Audio analysis is a read-only local capability. Agents that can already
   * read local files get it automatically so uploaded audio is never rejected
   * merely because the bound model lacks native audio input.
   */
  private upgradeAudioTool(warnings: string[]): void {
    for (const profile of this.db.listAgentProfiles()) {
      if (
        !profile.allowedTools.includes('read_file') ||
        profile.allowedTools.includes('audio_analyze')
      ) {
        continue
      }
      try {
        this.db.saveAgentProfile(
          {
            ...profile,
            allowedTools: [...profile.allowedTools, 'audio_analyze']
          },
          profile
        )
      } catch (error) {
        warnings.push(
          `${profile.name}: 无法启用音频识别工具（${
            error instanceof Error ? error.message : String(error)
          }）`
        )
      }
    }
  }

  private inspectAgent(
    profile: AgentProfile,
    servers: Map<string, McpServer>
  ): AgentPreparationResult {
    const warnings: string[] = []
    const errors: string[] = []
    try {
      const provider = this.providers.getRecordById(profile.providerId)
      if (
        provider.models.length > 0 &&
        !provider.models.some((item) => item.id === profile.model)
      ) {
        warnings.push(
          `模型 ${profile.model} 不在 ${provider.name} 的目录中，运行时将回退到 ${provider.model}`
        )
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }

    const workspaceInfo = profile.workspacePath
      ? statSync(profile.workspacePath, { throwIfNoEntry: false })
      : null
    if (profile.workspacePath && !workspaceInfo?.isDirectory()) {
      if (profile.enabled) {
        try {
          mkdirSync(profile.workspacePath, { recursive: true })
        } catch (error) {
          warnings.push(
            `工作区不可用：${profile.workspacePath}（${
              error instanceof Error ? error.message : String(error)
            }）`
          )
        }
      } else {
        warnings.push(`工作区不存在：${profile.workspacePath}`)
      }
    }

    for (const reference of profile.allowedTools) {
      if (!reference.startsWith('mcp:')) continue
      const [prefix, serverId, ...toolParts] = reference.split(':')
      const toolName = toolParts.join(':')
      if (prefix !== 'mcp' || !serverId || !toolName) {
        warnings.push(`工具标识无效：${reference}`)
        continue
      }
      if (serverId === '*') continue
      const server = servers.get(serverId)
      if (!server) {
        warnings.push(`引用的 MCP Server 不存在：${serverId}`)
        continue
      }
      if (!server.enabled) {
        warnings.push(`引用的 MCP Server 已停用：${server.name}`)
        continue
      }
      if (server.status !== 'connected') {
        warnings.push(
          `MCP Server“${server.name}”未连接${
            server.lastError ? `：${server.lastError}` : ''
          }`
        )
        continue
      }
      if (
        toolName !== '*' &&
        !server.tools.some((tool) => tool.name === toolName)
      ) {
        warnings.push(`MCP Server“${server.name}”没有工具“${toolName}”`)
      }
    }

    return {
      id: profile.id,
      name: profile.name,
      enabled: profile.enabled,
      ready:
        profile.enabled && errors.length === 0 && warnings.length === 0,
      warnings: [...new Set(warnings)],
      errors
    }
  }

  async save(draft: AgentProfileDraft): Promise<AgentProfile> {
    const name = requireText(draft.name, '名称', 80)
    if (name.toLowerCase() === ROOT_AGENT_NAME.toLowerCase()) {
      throw new Error(`${ROOT_AGENT_NAME} 是保留的根 Agent 名称`)
    }
    const provider = this.providers.getRecordById(draft.providerId)
    const model = requireText(draft.model, '模型', 160)
    if (
      provider.models.length > 0 &&
      !provider.models.some((item) => item.id === model)
    ) {
      throw new Error('所选模型不在该 Provider 的模型目录中')
    }
    const description = draft.description.trim().slice(0, 500)
    const systemPrompt = requireText(
      draft.systemPrompt || DEFAULT_SUBAGENT_PROMPT,
      '系统提示词',
      20_000
    )
    const workspacePath = draft.workspacePath?.trim() || null
    if (workspacePath) {
      const info = await stat(workspacePath).catch(() => null)
      if (!info?.isDirectory()) throw new Error('子 Agent 工作区不存在或不是目录')
    }
    const allowedTools = [
      ...new Set(draft.allowedTools.map((item) => item.trim()).filter(Boolean))
    ]
    if (
      allowedTools.includes('write_file') &&
      !allowedTools.includes('apply_patch')
    ) {
      allowedTools.push('apply_patch')
    }
    this.validateMcpToolReferences(allowedTools)
    const existing = draft.id ? this.db.getAgentProfile(draft.id) : null
    if (draft.id && !existing) throw new Error('子 Agent 不存在')
    const duplicate = this.db.getAgentProfileByName(name)
    if (duplicate && duplicate.id !== existing?.id) {
      throw new Error(`已存在名为“${name}”的子 Agent`)
    }
    const videoProfile =
      draft.videoProfile === undefined
        ? existing?.videoProfile ?? null
        : draft.videoProfile === null
          ? null
          : normalizeCutOutputProfile(draft.videoProfile)
    return this.db.saveAgentProfile(
      {
        ...draft,
        name,
        description,
        systemPrompt,
        model,
        workspacePath,
        videoProfile,
        allowedTools
      },
      existing
    )
  }

  private validateMcpToolReferences(allowedTools: string[]): void {
    for (const reference of allowedTools) {
      if (!reference.startsWith('mcp:')) continue
      const [prefix, serverId, ...toolParts] = reference.split(':')
      if (prefix !== 'mcp' || !serverId || toolParts.length === 0) {
        throw new Error(`工具标识无效：${reference}`)
      }
      if (serverId === '*') continue
      const server = this.db.getMcpServer(serverId)
      if (!server) throw new Error(`引用的 MCP Server 不存在：${serverId}`)
      if (!server.enabled) {
        throw new Error(`引用的 MCP Server 已停用：${server.name}`)
      }
    }
  }

  setEnabled(id: string, enabled: boolean): AgentProfile {
    return this.db.setAgentProfileEnabled(id, enabled)
  }

  remove(id: string): void {
    if (!this.db.getAgentProfile(id)) throw new Error('子 Agent 不存在')
    if (this.db.countSessionsForAgent(id) > 0) {
      throw new Error('该子 Agent 已有会话，只能停用，不能删除')
    }
    this.db.deleteAgentProfile(id)
  }
}
