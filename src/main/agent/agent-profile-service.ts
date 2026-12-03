import { stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import type {
  AgentProfile,
  AgentProfileDraft
} from '@shared/contracts'
import { DEFAULT_SUBAGENT_PROMPT } from '@shared/defaults'
import type { HuiDatabase } from '../db/database'
import type { ProviderService } from '../providers/provider-service'
import {
  CUT_AGENT_NAME,
  CUT_AGENT_SYSTEM_PROMPT,
  CUT_AGENT_TOOL_KEYS
} from '../video/tool-keys'

const ROOT_AGENT_NAME = 'HuiAgent'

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
    private readonly fallbackWorkspace: string | null = null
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
      return existing.enabled
        ? existing
        : this.db.setAgentProfileEnabled(existing.id, true)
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
    if (existing) return existing
    if (!this.db.getDefaultProvider()) return null
    return this.createCutAgent(null)
  }

  private createCutAgent(workspacePath?: string | null): AgentProfile {
    const provider = this.providers.getDefaultRecord()
    const requested =
      workspacePath?.trim() || this.db.getSettings().workspacePath || this.fallbackWorkspace
    const workspace = requested && existsSync(requested) ? requested : null
    return this.db.saveAgentProfile(
      {
        name: CUT_AGENT_NAME,
        description: '视频自动化剪辑：导入素材、预览、报价、生产、评估与返工',
        systemPrompt: CUT_AGENT_SYSTEM_PROMPT,
        providerId: provider.id,
        model: provider.model,
        workspacePath: workspace,
        allowedTools: [
          'list_directory',
          'read_file',
          'write_file',
          ...CUT_AGENT_TOOL_KEYS
        ],
        enabled: true
      },
      null
    )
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
    const allowedTools = [...new Set(draft.allowedTools.map((item) => item.trim()).filter(Boolean))]
    const existing = draft.id ? this.db.getAgentProfile(draft.id) : null
    if (draft.id && !existing) throw new Error('子 Agent 不存在')
    const duplicate = this.db.getAgentProfileByName(name)
    if (duplicate && duplicate.id !== existing?.id) {
      throw new Error(`已存在名为“${name}”的子 Agent`)
    }
    return this.db.saveAgentProfile(
      {
        ...draft,
        name,
        description,
        systemPrompt,
        model,
        workspacePath,
        allowedTools
      },
      existing
    )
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
