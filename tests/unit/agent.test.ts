import { describe, expect, it } from 'vitest'
import type { ChatMessage, Session } from '../../src/shared/contracts'
import { ApprovalManager } from '../../src/main/agent/approval-manager'
import { buildSystemPrompt } from '../../src/main/agent/context-builder'
import { toModelMessages } from '../../src/main/agent/model-messages'
import { isToolAllowed } from '../../src/main/agent/tool-access'
import { isToolAllowedInPlanMode } from '../../src/main/agent/plan-mode'
import { makeProviderToolName } from '../../src/main/mcp/mcp-manager'
import type { ToolSpec } from '../../src/main/tools/types'

describe('agent helpers', () => {
  it('converts assistant tool calls and results into AI SDK model messages', async () => {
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
    const converted = await toModelMessages([message])
    expect(converted).toHaveLength(2)
    expect(converted[0]?.role).toBe('assistant')
    expect(converted[1]?.role).toBe('tool')
    expect(JSON.stringify(converted[1])).toContain('# HuiAgent')
  })

  it('resolves an approval exactly once', async () => {
    const approvals = new ApprovalManager()
    const pending = approvals.request('run-1', 'call-1')
    approvals.resolve('run-1', 'call-1', 'allow')
    await expect(pending).resolves.toBe('allow')
    expect(() => approvals.resolve('run-1', 'call-1', 'allow')).toThrow('审批请求已失效')
  })

  it('sends at most the two newest screenshots as multimodal tool results', async () => {
    const screenshot = (data: string): NonNullable<ChatMessage['parts'][number] & object> => ({
      type: 'tool',
      toolCallId: `call-${data}`,
      toolName: 'computer_observe',
      displayName: '观察 Agent 电脑',
      source: 'computer',
      risk: 'read',
      input: {},
      status: 'completed',
      output: `observation ${data}`,
      attachments: [
        {
          type: 'screenshot',
          mimeType: 'image/jpeg',
          data,
          width: 1280,
          height: 720
        }
      ]
    }) as ChatMessage['parts'][number]
    const message: ChatMessage = {
      id: 'a2',
      sessionId: 's1',
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      parts: [screenshot('old'), screenshot('middle'), screenshot('new')]
    }
    const converted = await toModelMessages([message])
    const toolMessage = converted.find((item) => item.role === 'tool')
    expect(toolMessage).toBeTruthy()
    const content = toolMessage?.content as Array<{
      output?: { type?: string; value?: unknown }
    }>
    expect(content.filter((item) => item.output?.type === 'content')).toHaveLength(2)
    expect(JSON.stringify(content)).toContain('"data":"middle"')
    expect(JSON.stringify(content)).toContain('"data":"new"')
    expect(JSON.stringify(content)).not.toContain('"data":"old"')
  })

  it('inlines attachment text and omits attachment parts from assistant tool calls', async () => {
    const message: ChatMessage = {
      id: 'u1',
      sessionId: 's1',
      role: 'user',
      content: '请阅读',
      createdAt: new Date().toISOString(),
      parts: [
        { type: 'text', text: '请阅读' },
        {
          type: 'attachment',
          attachment: {
            id: 'att-1',
            name: 'notes.txt',
            mimeType: 'text/plain',
            size: 12,
            kind: 'text',
            storageKey: 'session/att-1/notes.txt',
            text: '附件中的内容'
          }
        }
      ]
    }
    const assistant: ChatMessage = {
      id: 'a1',
      sessionId: 's1',
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      parts: [
        {
          type: 'attachment',
          attachment: {
            id: 'att-2',
            name: 'ignored.txt',
            mimeType: 'text/plain',
            size: 1,
            kind: 'text',
            storageKey: 'session/att-2/ignored.txt',
            text: 'ignored'
          }
        }
      ]
    }
    const converted = await toModelMessages([message, assistant])
    expect(converted).toHaveLength(1)
    const content = converted[0]?.content
    expect(JSON.stringify(content)).toContain('附件中的内容')
    expect(JSON.stringify(content)).not.toContain('ignored')
  })

  it('allows only read and web lookup tools in plan mode', () => {
    const base = {
      name: 'read_file',
      displayName: '读取文件',
      description: 'read',
      source: 'local' as const,
      risk: 'read' as const,
      approval: 'always' as const,
      inputSchema: {},
      execute: async () => ''
    } satisfies ToolSpec
    expect(isToolAllowedInPlanMode(base)).toBe(true)
    expect(isToolAllowedInPlanMode({ ...base, risk: 'write' })).toBe(false)
    expect(
      isToolAllowedInPlanMode({
        ...base,
        name: 'web_search',
        source: 'web',
        risk: 'network'
      })
    ).toBe(true)
    expect(
      isToolAllowedInPlanMode({
        ...base,
        name: 'delegate_to_agent',
        source: 'agent',
        risk: 'execute'
      })
    ).toBe(false)
  })

  it('creates provider-safe unique MCP tool names', () => {
    const name = makeProviderToolName('server-id', '本地 文件 Server', 'search/files')
    expect(name.length).toBeLessThanOrEqual(64)
    expect(name).toMatch(/^[a-z0-9_-]+$/)
    expect(name).not.toBe(makeProviderToolName('other-id', '本地 文件 Server', 'search/files'))
  })

  it('filters sub-agent tools by exact key or MCP server wildcard', () => {
    const local = {
      name: 'read_file',
      displayName: '读取文件',
      description: 'read',
      source: 'local',
      risk: 'read',
      approval: 'always',
      inputSchema: {},
      execute: async () => ''
    } satisfies ToolSpec
    const mcp = {
      ...local,
      name: 'mcp_search',
      accessKey: 'mcp:server-1:search',
      source: 'mcp',
      risk: 'network'
    } satisfies ToolSpec

    expect(isToolAllowed(local, ['read_file'])).toBe(true)
    expect(isToolAllowed(local, ['write_file'])).toBe(false)
    expect(isToolAllowed(local, [])).toBe(false)
    expect(isToolAllowed(mcp, ['mcp:server-1:search'])).toBe(true)
    expect(isToolAllowed(mcp, ['mcp:server-1:*'])).toBe(true)
    expect(isToolAllowed(mcp, ['mcp:server-2:*'])).toBe(false)
  })

  it('describes root delegation and delegated sub-agent boundaries separately', () => {
    const session: Session = {
      id: 's1',
      title: '测试',
      summary: '',
      summaryCursor: 0,
      model: null,
      workspacePath: null,
      permissionMode: 'ask',
      goal: null,
      planMode: false,
      computerTarget: 'agent',
      agentProfileId: null,
      parentSessionId: null,
      parentRunId: null,
      delegationToolCallId: null,
      kind: 'root',
      runStatus: 'idle',
      runError: null,
      runStep: 0,
      runStartedAt: null,
      runFinishedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
    const base = {
      agentName: 'HuiAgent',
      systemPrompt: '基础提示词',
      workspacePath: null,
      session,
      memorySection: '',
      canDelegate: true
    }
    const root = buildSystemPrompt({ ...base, isRoot: true, isDelegated: false })
    const child = buildSystemPrompt({
      ...base,
      agentName: '代码助手',
      isRoot: false,
      isDelegated: true,
      canDelegate: false
    })
    expect(root).toContain('delegate_to_agent')
    expect(root).not.toContain('你当前由 HuiAgent 根 Agent 委派')
    expect(root).toContain('不得声称“上下文丢失”')
    expect(root).toContain('同一批电脑动作中')
    expect(child).toContain('你当前由 HuiAgent 根 Agent 委派')
    expect(child).not.toContain('可以调用 delegate_to_agent')
  })
})
