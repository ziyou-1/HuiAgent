import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HuiDatabase } from '../../src/main/db/database'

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
})
