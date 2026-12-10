import { describe, expect, it } from 'vitest'
import { AgentContextBuilder } from '../../src/main/agent/context-builder'
import type { ChatMessage } from '../../src/shared/contracts'

function message(role: 'user' | 'assistant', text: string, id: string): ChatMessage {
  return {
    id, sessionId: 'session', role, content: text,
    parts: [{ type: 'text', text }], createdAt: new Date().toISOString()
  }
}

describe('current task context ordering', () => {
  async function buildRoles(recent: ChatMessage[], current: ChatMessage): Promise<string[]> {
    const db = {
      getSession: () => ({ summary: '', summaryCursor: 0, permissionMode: 'full',
        computerTarget: 'agent', planMode: false, goal: null }),
      getRecentMessagesAfter: () => recent
    }
    const builder = new AgentContextBuilder(
      db as never,
      { buildPromptSection: () => '' } as never,
      { getPromptSectionTexts: () => [] } as never,
      { getPromptSectionText: () => '' } as never,
      { readImage: async () => ({ data: '', mimeType: '' }) } as never
    )
    const context = await builder.build('session', current.content, {
      agentName: 'FireAgent', systemPrompt: '回答用户', workspacePath: null,
      isRoot: false, isDelegated: false, canDelegate: false,
      ownerAgentId: null, activeTask: current
    })

    return context.messages.map((entry) => entry.role)
  }

  it('places the new user request after prior conversation history', async () => {
    const current = message('user', '还有其他素材吗', 'current')
    const previous = message('assistant', '素材已入库。', 'previous')
    expect(await buildRoles([previous, current], current)).toEqual(['assistant', 'user'])
  })

  it('keeps responses and tool steps after the current request', async () => {
    const current = message('user', '导入素材', 'current')
    expect(await buildRoles([
      message('user', '上一个任务', 'earlier'),
      message('assistant', '已完成。', 'previous'),
      current,
      message('assistant', '正在搜索。', 'work')
    ], current)).toEqual(['user', 'assistant', 'user', 'assistant'])
  })
})
