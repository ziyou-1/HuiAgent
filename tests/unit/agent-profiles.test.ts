import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentProfileService } from '../../src/main/agent/agent-profile-service'
import { HuiDatabase } from '../../src/main/db/database'
import { ProviderService } from '../../src/main/providers/provider-service'
import { MemorySecretStore } from '../../src/main/security/secret-store'
import {
  CUT_AGENT_NAME,
  CUT_AGENT_TOOL_KEYS
} from '../../src/main/video/tool-keys'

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
})
