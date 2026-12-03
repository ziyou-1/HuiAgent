import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../../src/shared/contracts'
import { ApprovalManager } from '../../src/main/agent/approval-manager'
import { toModelMessages } from '../../src/main/agent/model-messages'
import { makeProviderToolName } from '../../src/main/mcp/mcp-manager'

describe('agent helpers', () => {
  it('converts assistant tool calls and results into AI SDK model messages', () => {
    const message: ChatMessage = {
      id: 'a1',
      sessionId: 's1',
      role: 'assistant',
      content: '我先读取文件。',
      createdAt: new Date().toISOString(),
      parts: [
        { type: 'text', text: '我先读取文件。' },
        {
          type: 'tool',
          toolCallId: 'call-1',
          toolName: 'read_file',
          displayName: '读取文件',
          source: 'local',
          risk: 'read',
          input: { path: 'README.md' },
          status: 'completed',
          output: '# HuiAgent'
        }
      ]
    }
    const converted = toModelMessages([message])
    expect(converted).toHaveLength(2)
    expect(converted[0]?.role).toBe('assistant')
    expect(converted[1]?.role).toBe('tool')
    expect(JSON.stringify(converted[1])).toContain('# HuiAgent')
  })

  it('resolves an approval exactly once', async () => {
    const approvals = new ApprovalManager()
    const pending = approvals.request('run-1', 'call-1')
    approvals.resolve('run-1', 'call-1', 'allow')
    await expect(pending).resolves.toBe(true)
    expect(() => approvals.resolve('run-1', 'call-1', 'allow')).toThrow('审批请求已失效')
  })

  it('creates provider-safe unique MCP tool names', () => {
    const name = makeProviderToolName('server-id', '本地 文件 Server', 'search/files')
    expect(name.length).toBeLessThanOrEqual(64)
    expect(name).toMatch(/^[a-z0-9_-]+$/)
    expect(name).not.toBe(makeProviderToolName('other-id', '本地 文件 Server', 'search/files'))
  })
})
