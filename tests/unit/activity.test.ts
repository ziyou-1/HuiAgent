import { describe, expect, it } from 'vitest'
import type { ChatMessage, ToolPart } from '../../src/shared/contracts'
import {
  activityPartsForTurn,
  collectPendingApprovals,
  collectPendingQuestions,
  groupActivityParts,
  groupConversationTurns,
  hasVisibleAssistantContent,
  isTerminalVideoJob,
  isRichToolPart,
  selectVideoJobCards,
  shouldExpandVideoJobCard,
  summarizeActivity
} from '../../src/shared/activity'
import type { VideoJobStatus } from '../../src/shared/contracts'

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

function videoPart(
  toolCallId: string,
  status: VideoJobStatus,
  progress: number,
  jobId = 'job-1'
): ToolPart {
  return tool(toolCallId, {
    toolName: 'cut_query_job',
    displayName: '查询视频任务',
    source: 'video',
    risk: 'read',
    videoJob: {
      id: `local-${jobId}`,
      autovideoJobId: jobId,
      sessionId: 'session-1',
      toolCallId: null,
      title: '测试视频',
      status,
      progress,
      error: status === 'FAILED' ? 'render failed' : null,
      artifacts: [],
      localOutputPath: null,
      createdAt: '2026-12-05T00:00:00.000Z',
      updatedAt: '2026-12-05T00:00:00.000Z',
      finishedAt:
        status === 'SUCCEEDED' || status === 'FAILED'
          ? '2026-12-05T00:01:00.000Z'
          : null
    }
  })
}

describe('conversation activity grouping', () => {
  it('skips assistant messages that only contain duplicate tool polling', () => {
    const options = {
      selectedVideoJobCallIds: new Set<string>(),
      activityRendered: false
    }
    const toolOnly = message('assistant-tool', 'assistant', [
      tool('call-1')
    ])
    const textOnly = message('assistant-text', 'assistant', [
      { type: 'text', text: '进度 45%' }
    ])
    const blankText = message('assistant-blank', 'assistant', [
      { type: 'text', text: '   ' }
    ])

    expect(hasVisibleAssistantContent(toolOnly, options)).toBe(true)
    expect(
      hasVisibleAssistantContent(toolOnly, {
        ...options,
        activityRendered: true
      })
    ).toBe(false)
    expect(hasVisibleAssistantContent(textOnly, options)).toBe(true)
    expect(hasVisibleAssistantContent(blankText, options)).toBe(false)
  })

  it('only shows the selected video job card message', () => {
    const selected = message('assistant-video-selected', 'assistant', [
      videoPart('call-selected', 'RUNNING', 45, 'job-1')
    ])
    const duplicate = message('assistant-video-duplicate', 'assistant', [
      videoPart('call-duplicate', 'RUNNING', 45, 'job-1')
    ])
    const options = {
      selectedVideoJobCallIds: new Set(['call-selected']),
      activityRendered: false
    }

    expect(hasVisibleAssistantContent(selected, options)).toBe(true)
    expect(hasVisibleAssistantContent(duplicate, options)).toBe(false)
  })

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

  it('groups consecutive tools for the compact activity view', () => {
    const groups = groupActivityParts([
      tool('read-1'),
      tool('read-2'),
      tool('image-1', {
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
      tool('image-2', {
        source: 'image',
        attachments: [
          {
            type: 'image',
            mimeType: 'image/png',
            data: 'def',
            width: 10,
            height: 10
          }
        ]
      }),
      tool('run-1', {
        toolName: 'run_command',
        displayName: '执行 PowerShell 命令',
        risk: 'execute'
      })
    ])

    expect(groups.map((group) => group.category)).toEqual([
      'read',
      'images',
      'execute'
    ])
    expect(groups[0]?.parts).toHaveLength(2)
    expect(groups[1]?.hasImages).toBe(true)
    expect(groups[1]?.parts).toHaveLength(2)
  })

  it('renders one video job card and only expands terminal states', () => {
    const running = [
      videoPart('query-1', 'RUNNING', 30),
      videoPart('query-2', 'RUNNING', 60)
    ]
    let cards = selectVideoJobCards(running)
    expect(cards.size).toBe(1)
    expect(cards.get('job-1')).toMatchObject({
      count: 2,
      terminal: false
    })
    expect(cards.get('job-1')?.part.toolCallId).toBe('query-2')
    expect(shouldExpandVideoJobCard(cards.get('job-1')!)).toBe(false)

    const failed = videoPart('query-3', 'FAILED', 90)
    const succeeded = videoPart('final', 'SUCCEEDED', 100)
    cards = selectVideoJobCards([...running, failed, succeeded])
    expect(cards.get('job-1')).toMatchObject({
      count: 4,
      terminal: true
    })
    expect(cards.get('job-1')?.part.toolCallId).toBe('final')
    expect(shouldExpandVideoJobCard(cards.get('job-1')!)).toBe(true)
    expect(isTerminalVideoJob(failed)).toBe(true)
    expect(isTerminalVideoJob(running[0]!)).toBe(false)

    const twoJobs = selectVideoJobCards([
      ...running,
      videoPart('other-query', 'RUNNING', 10, 'job-2')
    ])
    expect(twoJobs.size).toBe(2)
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

  it('collects active root and child user questions', () => {
    const question = {
      question: '选择哪个方案？',
      options: [{ label: 'A' }, { label: 'B' }]
    }
    const rootQuestion = tool('root-question', {
      toolName: 'ask_user_question',
      displayName: '询问用户',
      status: 'running',
      awaitingQuestion: question
    })
    const childQuestion = tool('child-question', {
      toolName: 'ask_user_question',
      displayName: '询问用户',
      status: 'running',
      awaitingQuestion: question
    })
    const questions = collectPendingQuestions(
      [
        message('user-1', 'user', []),
        message('assistant-1', 'assistant', [rootQuestion])
      ],
      'run-root',
      {
        child: {
          messages: [
            message('child-assistant', 'assistant', [childQuestion])
          ],
          runId: 'run-child'
        }
      }
    )
    expect(questions.map((item) => item.part.toolCallId)).toEqual([
      'root-question',
      'child-question'
    ])
    expect(summarizeActivity([rootQuestion]).text).toContain('等待回答')
  })
})
