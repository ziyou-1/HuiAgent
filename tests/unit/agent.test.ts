import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import type { ChatMessage, Session } from '../../src/shared/contracts'
import { ApprovalManager } from '../../src/main/agent/approval-manager'
import { QuestionManager } from '../../src/main/agent/question-manager'
import { buildSystemPrompt } from '../../src/main/agent/context-builder'
import { toModelMessages } from '../../src/main/agent/model-messages'
import { isToolAllowed } from '../../src/main/agent/tool-access'
import { isToolAllowedInPlanMode } from '../../src/main/agent/plan-mode'
import { makeProviderToolName } from '../../src/main/mcp/mcp-manager'
import type { ToolSpec } from '../../src/main/tools/types'

describe('agent helpers', () => {
  it('passes every timestamped subtitle frame to the model', async () => {
    const message: ChatMessage = {
      id: 'frames', sessionId: 'session', role: 'assistant', content: '',
      createdAt: new Date().toISOString(),
      parts: [{
        type: 'tool', toolCallId: 'subtitle-call', toolName: 'video_read_subtitle_frames',
        displayName: '读取原视频字幕画面', source: 'video', risk: 'read',
        input: { attachmentId: 'source' }, status: 'completed',
        output: JSON.stringify({ timestampsMs: [0, 1000, 2000, 3000] }),
        attachments: [0, 1, 2, 3].map((index) => ({
          type: 'image' as const, mimeType: 'image/jpeg' as const,
          data: Buffer.from(`frame-${index}`).toString('base64'), width: 640, height: 200
        }))
      }]
    }
    const converted = await toModelMessages([message])
    const toolResult = converted.find((entry) => entry.role === 'tool')
    expect(JSON.stringify(toolResult)).toContain('timestampsMs')
    expect((toolResult as { content: Array<{ output: { value: unknown[] } }> }).content[0]?.output.value)
      .toHaveLength(5)
  })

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

  it('resolves a user question exactly once and cancels with a run', async () => {
    const questions = new QuestionManager()
    const pending = questions.request('run-1', 'call-1', {
      question: '选择方案？'
    })
    questions.resolve('run-1', 'call-1', '方案 A')
    await expect(pending).resolves.toBe('方案 A')
    expect(() => questions.resolve('run-1', 'call-1', '方案 B')).toThrow(
      '问题已失效'
    )

    const cancelled = questions.request('run-2', 'call-2', {
      question: '继续吗？'
    })
    questions.cancelRun('run-2')
    await expect(cancelled).resolves.toBeNull()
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

  it('omits oversized inline screenshots before they overflow the model context', async () => {
    const huge = 'x'.repeat(200_001)
    const message: ChatMessage = {
      id: 'a3',
      sessionId: 's1',
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      parts: [
        {
          type: 'tool',
          toolCallId: 'call-huge-image',
          toolName: 'read_image',
          displayName: '读取图片',
          source: 'image',
          risk: 'read',
          input: { path: 'frame.png' },
          status: 'completed',
          output: '已读取图片',
          attachments: [
            {
              type: 'image',
              mimeType: 'image/png',
              data: huge,
              width: 1080,
              height: 1920
            }
          ]
        }
      ]
    }
    const converted = await toModelMessages([message])
    const serialized = JSON.stringify(converted)

    expect(serialized).toContain('已读取图片')
    expect(serialized).toContain('已省略 1 张无法压缩的图片附件')
    expect(serialized).not.toContain(huge.slice(0, 1_000))
  })

  it('compresses valid oversized screenshots so the model can still inspect them', async () => {
    const width = 1200
    const height = 900
    const png = await sharp(randomBytes(width * height * 3), {
      raw: { width, height, channels: 3 }
    })
      .png()
      .toBuffer()
    const data = png.toString('base64')
    expect(data.length).toBeGreaterThan(200_000)
    const message: ChatMessage = {
      id: 'a4',
      sessionId: 's1',
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      parts: [
        {
          type: 'tool',
          toolCallId: 'call-large-valid-image',
          toolName: 'read_image',
          displayName: '读取图片',
          source: 'image',
          risk: 'read',
          input: { path: 'frame.png' },
          status: 'completed',
          output: '已读取图片',
          attachments: [
            {
              type: 'image',
              mimeType: 'image/png',
              data,
              width,
              height
            }
          ]
        }
      ]
    }
    const converted = await toModelMessages([message])
    const toolMessage = converted.find((item) => item.role === 'tool')
    const content = toolMessage?.content as Array<{
      output?: {
        type?: string
        value?: Array<{
          type?: string
          mediaType?: string
          data?: { data?: string }
        }>
      }
    }>
    const image = content
      .flatMap((item) => item.output?.value ?? [])
      .find((item) => item.type === 'file')

    expect(image?.mediaType).toBe('image/jpeg')
    expect(image?.data?.data?.length).toBeLessThan(data.length)
    expect(JSON.stringify(converted)).not.toContain(data.slice(0, 1_000))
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

  it('routes audio attachments to the local audio tool instead of model audio input', async () => {
    const message: ChatMessage = {
      id: 'audio-1', sessionId: 's1', role: 'user', content: '听一下',
      createdAt: new Date().toISOString(), parts: [
        { type: 'text', text: '听一下' },
        { type: 'attachment', attachment: {
          id: 'audio-attachment', name: 'voice.mp3', mimeType: 'audio/mpeg',
          size: 3, kind: 'audio', storageKey: 's1/audio-attachment/voice.mp3'
        } }
      ]
    }
    const converted = await toModelMessages([message], async () => ({
      data: Buffer.from('abc').toString('base64'), mimeType: 'audio/mpeg'
    }))
    const content = converted[0]?.content
    expect(typeof content).toBe('string')
    expect(content).toContain('audio_analyze')
    expect(content).not.toContain('"type":"file"')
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
      reasoningEffort: null,
      workspacePath: null,
      videoProfile: null,
      trendlumeProfile: null,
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
      pinnedAt: null,
      unread: false,
      archivedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
    const base = {
      agentName: 'HuiAgent',
      systemPrompt: '基础提示词',
      workspacePath: null,
      session,
      memorySection: '',
      canDelegate: true,
      activeTaskText: '整理这个文档的要点',
      activeAttachments: ['- 文档第 1 页（image，attachmentId=att-1）']
    }
    const root = buildSystemPrompt({ ...base, isRoot: true, isDelegated: false })
    const child = buildSystemPrompt({
      ...base,
      agentName: '代码助手',
      isRoot: false,
      isDelegated: true,
      canDelegate: false
    })
    const limited = buildSystemPrompt({
      ...base,
      agentName: '旧 Agent',
      systemPrompt: '单次运行最多执行 12 个工具步骤，达到后必须停止。',
      isRoot: false,
      isDelegated: false,
      canDelegate: false
    })
    expect(root).toContain('delegate_to_agent')
    expect(root).not.toContain('你当前由 HuiAgent 根 Agent 委派')
    expect(root).toContain('不得声称“上下文丢失”')
    expect(root).toContain('同一批电脑动作中')
    expect(root).toContain('执行策略（最高优先级）')
    expect(root).toContain('文件编辑协议（Codex 风格）')
    expect(root).toContain('修改现有文件必须使用 apply_patch')
    expect(root).toContain('本次运行任务（固定上下文）')
    expect(root).toContain('整理这个文档的要点')
    expect(root).toContain('本次任务的原始附件')
    expect(root).toContain('不要用临时目录中的聊天截图')
    expect(root).toContain('连续 50 次相同读取结果')
    expect(child).toContain('你当前由 HuiAgent 根 Agent 委派')
    expect(child).not.toContain('可以调用 delegate_to_agent')
    expect(child).toContain('执行策略（最高优先级）')
    expect(limited).toContain('死循环和失控保护')
    expect(limited).toContain('不要仅因为执行步数较多就停止')
  })
})
