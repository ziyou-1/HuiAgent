import { describe, expect, it, vi } from 'vitest'
import { AgentRuntime } from '../../src/main/agent/agent-runtime'

const { streamParts } = vi.hoisted(() => ({
  streamParts: [] as Array<{ type: string; text?: string; finishReason?: string }>
}))

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  streamText: vi.fn(() => ({
    fullStream: (async function* () {
      for (const part of streamParts) yield part
    })()
  }))
}))

describe('agent response completion', () => {
  async function runStream(): Promise<{
    finishSessionRun: ReturnType<typeof vi.fn>
    events: Array<{ type: string; error?: string }>
  }> {
    const finishSessionRun = vi.fn()
    const events: Array<{ type: string; error?: string }> = []
    const message = {
      id: 'assistant-1', sessionId: 'session-1', role: 'assistant',
      content: '', parts: [], createdAt: new Date().toISOString()
    }
    const runtime = Object.assign(Object.create(AgentRuntime.prototype), {
      db: {
        getSession: () => ({ reasoningEffort: null, computerTarget: 'agent' }),
        updateSessionRunProgress: vi.fn(),
        addMessage: () => message,
        updateMessage: vi.fn(),
        touchSession: vi.fn(),
        finishSessionRun
      },
      contextBuilder: { build: async () => ({ system: '', messages: [] }) },
      collectTools: () => [],
      buildAiTools: () => ({}),
      maybeSummarize: async () => undefined,
      revokeComputerGrant: vi.fn(),
      runGuards: new Map(),
      activeRuns: new Map(),
      emit: (event: { type: string; error?: string }) => events.push(event)
    }) as AgentRuntime
    const run = {
      runId: 'run-1', rootRunId: 'run-1', parentRunId: null,
      rootSessionId: 'session-1', sessionId: 'session-1',
      agentProfileId: null, agentName: 'FireAgent',
      controller: new AbortController(), isRoot: false, isDelegated: false
    }
    const execution = {
      model: {}, agentName: 'FireAgent', systemPrompt: '',
      workspacePath: null, canDelegate: false, ownerAgentId: null
    }

    await runtime['runRoot'](run as never, '请回答', execution as never)

    return { finishSessionRun, events }
  }

  it('does not complete a run when the model returns no text or tool call', async () => {
    streamParts.splice(0, streamParts.length, { type: 'finish', finishReason: 'length' })
    const { finishSessionRun, events } = await runStream()

    expect(finishSessionRun).toHaveBeenCalledWith('session-1', 'error', expect.any(String))
    expect(events.find((event) => event.type === 'run-error')?.error).toContain('length')
    expect(events.some((event) => event.type === 'run-complete')).toBe(false)
  })

  it('completes a run when the model returns an answer', async () => {
    streamParts.splice(0, streamParts.length,
      { type: 'text-delta', text: '这是回答。' },
      { type: 'finish', finishReason: 'stop' }
    )
    const { finishSessionRun, events } = await runStream()

    expect(finishSessionRun).toHaveBeenCalledWith('session-1', 'completed')
    expect(events.some((event) => event.type === 'run-complete')).toBe(true)
  })
})
