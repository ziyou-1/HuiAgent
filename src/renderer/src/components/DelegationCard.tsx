import {
  Bot,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  Square,
  UserRound
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ChatMessage, ToolPart } from '@shared/contracts'
import {
  selectVideoJobCards,
  shouldExpandVideoJobCard,
  videoJobKey,
  type VideoJobCardSelection
} from '@shared/activity'
import { Markdown } from './Markdown'
import { ToolActivity } from './ToolActivity'
import { ToolCard } from './ToolCard'

export interface DelegationViewState {
  messages: ChatMessage[]
  runId: string | null
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'error'
  error?: string
}

function ChildMessage({
  message,
  videoJobCards
}: {
  message: ChatMessage
  videoJobCards: Map<string, VideoJobCardSelection>
}): React.JSX.Element {
  if (message.role === 'user') {
    return (
      <div className="delegation-message user">
        <UserRound size={14} />
        <div>{message.content}</div>
      </div>
    )
  }
  const activityParts = message.parts.filter(
    (part): part is ToolPart =>
      part.type === 'tool' &&
      part.source !== 'agent' &&
      !part.videoJob
  )
  let activityRendered = false
  return (
    <div className="delegation-message assistant">
      <Bot size={14} />
      <div>
        {message.parts.map((part, index) => {
          if (part.type === 'text') {
            return (
            <div className="markdown-body" key={`text-${index}`}>
              <Markdown>{part.text}</Markdown>
            </div>
            )
          }
          if (part.type === 'attachment') return null
          if (part.status === 'pending') return null
          if (part.videoJob) {
            const key = videoJobKey(part)
            const selection = key ? videoJobCards.get(key) : undefined
            if (
              !selection ||
              selection.part.toolCallId !== part.toolCallId
            ) {
              return null
            }
            return (
              <ToolCard
                key={part.toolCallId}
                part={part}
                showApprovalActions={false}
                defaultOpen={shouldExpandVideoJobCard(selection)}
                videoUpdateCount={selection.count}
              />
            )
          }
          if (activityRendered) return null
          activityRendered = true
          return (
            <ToolActivity
              key={`activity:${message.id}`}
              parts={activityParts}
              showSummary={false}
            />
          )
        })}
      </div>
    </div>
  )
}

export function DelegationCard({
  part,
  state,
  onPromote,
  onStop
}: {
  part: ToolPart
  state: DelegationViewState | undefined
  onPromote: (childSessionId: string) => void
  onStop: (runId: string) => void
}): React.JSX.Element {
  const delegation = part.delegation
  const status =
    state?.status ??
    (part.status === 'completed'
      ? 'completed'
      : part.status === 'error'
        ? 'error'
        : 'idle')
  const running = status === 'running' || part.status === 'running'
  const [expanded, setExpanded] = useState(running)
  const videoJobCards = selectVideoJobCards(
    (state?.messages ?? []).flatMap((message) =>
      message.parts.filter(
        (item): item is ToolPart =>
          item.type === 'tool' && Boolean(item.videoJob)
      )
    )
  )

  useEffect(() => {
    if (running) setExpanded(true)
  }, [running])

  const statusText =
    status === 'running'
      ? '子 Agent 正在执行'
      : status === 'completed'
        ? '子任务已完成'
        : status === 'cancelled'
          ? '子任务已取消'
          : status === 'error'
            ? '子任务失败'
            : '等待子 Agent 启动'

  if (!delegation) {
    return (
      <div className="delegation-card">
        <div className="delegation-head">
          <span className="delegation-icon">
            <LoaderCircle size={16} className="spin" />
          </span>
          <div>
            <strong>正在创建子任务</strong>
            <span>{part.summary || '准备委派子 Agent'}</span>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={`delegation-card delegation-${status}`}>
      <button
        type="button"
        className="delegation-head"
        onClick={() => setExpanded((current) => !current)}
      >
        <span className="delegation-icon">
          {running ? (
            <LoaderCircle size={16} className="spin" />
          ) : (
            <Bot size={16} />
          )}
        </span>
        <div>
          <strong>{delegation.agentName}</strong>
          <span>{statusText}</span>
        </div>
        <span className="delegation-expand">
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </span>
      </button>

      {part.summary && <div className="delegation-summary">{part.summary}</div>}

      <div className="delegation-actions">
        {running && state?.runId && (
          <button
            type="button"
            className="button subtle small"
            onClick={() => onStop(state.runId!)}
          >
            <Square size={13} />
            停止子任务
          </button>
        )}
        {!running && (
          <button
            type="button"
            className="button subtle small"
            onClick={() => onPromote(delegation.childSessionId)}
          >
            <ExternalLink size={13} />
            转为独立会话
          </button>
        )}
      </div>

      {expanded && (
        <div className="delegation-body">
          {(state?.messages.length ?? 0) === 0 && (
            <div className="delegation-empty">正在等待子 Agent 输出...</div>
          )}
          {state?.messages.map((message) => (
            <ChildMessage
              key={message.id}
              message={message}
              videoJobCards={videoJobCards}
            />
          ))}
          {(state?.error || part.error) && (
            <div className="delegation-error">
              {state?.error || part.error}
            </div>
          )}
          {!running && part.output && (
            <div className="delegation-result">
              <strong>返回给根 Agent</strong>
              <pre>{part.output}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
