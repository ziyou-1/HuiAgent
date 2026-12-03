import { describe, expect, it } from 'vitest'
import type { ChatMessage, ToolPart } from '../../src/shared/contracts'
import {
  activityPartsForTurn,
  collectPendingApprovals,
  groupConversationTurns,
  isRichToolPart,
  summarizeActivity
} from '../../src/shared/activity'

function message(
  id: string,
  role: ChatMessage['role'],
  parts: ChatMessage['parts']
): ChatMessage {
  return {
    id,
    sessionId: 'session-1',
    role,
    content: '',
    parts,
    createdAt: '2026-12-03T00:00:00.000Z'
  }
}

function tool(
  toolCallId: string,
  overrides: Partial<ToolPart> = {}
): ToolPart {
  return {
    type: 'tool',
    toolCallId,
    toolName: 'read_file',
    displayName: '读取文件',
    source: 'local',
    risk: 'read',
    input: {},
    status: 'completed',
    output: 'ok',
    ...overrides
  }
}

describe('conversation activity grouping', () => {
  it('groups assistant messages under the latest user turn', () => {
    const turns = groupConversationTurns([
      message('user-1', 'user', [
        { type: 'text', text: 'do work' }
      ]),
      message('assistant-1', 'assistant', [tool('call-1')]),
      message('assistant-2', 'assistant', [
        { type: 'text', text: 'done' }
      ]),
      message('user-2', 'user', [
        { type: 'text', text: 'next' }
      ])
    ])

    expect(turns).toHaveLength(2)
    expect(turns[0]?.id).toBe('user:user-1')
    expect(turns[0]?.assistantMessages.map((item) => item.id)).toEqual([
      'assistant-1',
      'assistant-2'
    ])
    expect(turns[1]?.assistantMessages).toEqual([])
  })

  it('groups non-agent rich results into the compact activity list', () => {
    const turn = groupConversationTurns([
      message('user-1', 'user', []),
      message('assistant-1', 'assistant', [
        tool('call-1'),
        tool('call-2', {
          source: 'image',
          attachments: [
            {
              type: 'image',
              mimeType: 'image/png',
              data: 'abc',
              width: 10,
              height: 10
            }
          ]
        }),
        tool('call-3', {
          source: 'agent',
          delegation: {
            agentProfileId: 'agent-1',
            agentName: '代码助手',
            childSessionId: 'child-1',
            childRunId: 'run-child'
          }
        })
      ])
    ])[0]!

    expect(isRichToolPart(turn.assistantMessages[0]!.parts[1] as ToolPart)).toBe(
      true
    )
    expect(activityPartsForTurn(turn).map((part) => part.toolCallId)).toEqual([
      'call-1',
      'call-2'
    ])
  })

  it('summarizes categories, failures and pending approvals', () => {
    const completed = summarizeActivity([
      tool('read-1'),
      tool('write-1', {
        toolName: 'write_file',
        displayName: '写入文件',
        risk: 'write'
      }),
      tool('run-1', {
        toolName: 'run_command',
        displayName: '执行 PowerShell 命令',
        risk: 'execute'
      })
    ])
    expect(completed.status).toBe('completed')
    expect(completed.text).toContain('读取了文件')
    expect(completed.text).toContain('编辑了文件')
    expect(completed.text).toContain('运行了命令')
    expect(completed.count).toBe(3)

    const failed = summarizeActivity([
      tool('run-2', {
        toolName: 'run_command',
        displayName: '执行 PowerShell 命令',
        risk: 'execute',
        status: 'error',
        error: 'failed'
      })
    ])
    expect(failed.status).toBe('error')
    expect(failed.text).toContain('1 项失败')

    const pending = summarizeActivity([
      tool('run-3', {
        toolName: 'run_command',
        displayName: '执行 PowerShell 命令',
        risk: 'execute',
        status: 'pending',
        awaitingApproval: true
      })
    ])
    expect(pending.status).toBe('pending')
    expect(pending.text).toContain('等待批准')

    const preparing = summarizeActivity([
      tool('run-4', {
        toolName: 'run_command',
        displayName: '执行 PowerShell 命令',
        risk: 'execute',
        status: 'pending'
      })
    ])
    expect(preparing.status).toBe('pending')
    expect(preparing.text).toContain('准备执行')
  })

  it('collects root and child approvals only when their run is active', () => {
    const rootPending = tool('root-pending', {
      status: 'pending',
      awaitingApproval: true
    })
    const childPending = tool('child-pending', {
      status: 'pending',
      awaitingApproval: true
    })
    const stalePending = tool('stale-pending', {
      status: 'pending',
      awaitingApproval: true
    })
    const autoPending = tool('auto-pending', { status: 'pending' })
    const rootMessages = [
      message('user-0', 'user', []),
      message('assistant-0', 'assistant', [
        tool('old-root-pending', {
          status: 'pending',
          awaitingApproval: true
        })
      ]),
      message('user-1', 'user', []),
      message('assistant-1', 'assistant', [autoPending, rootPending])
    ]

    const approvals = collectPendingApprovals(
      rootMessages,
      'run-root',
      {
        child: {
          messages: [message('child-assistant', 'assistant', [childPending])],
          runId: 'run-child'
        },
        stale: {
          messages: [message('stale-assistant', 'assistant', [stalePending])],
          runId: null
        }
      }
    )

    expect(approvals.map((item) => item.part.toolCallId)).toEqual([
      'root-pending',
      'child-pending'
    ])
    expect(approvals.map((item) => item.origin)).toEqual(['root', 'child'])
  })
})
