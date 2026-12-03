import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock3,
  LoaderCircle,
  ShieldAlert,
  X
} from 'lucide-react'
import { useState } from 'react'
import type { ToolPart } from '@shared/contracts'
import { summarizeActivity } from '@shared/activity'
import { formatJson } from '../lib/format'
import { LinkifiedText } from './LinkifiedText'
import {
  ToolAttachments,
  ToolStatusIcon,
  toolSourceLabels,
  toolStatusLabel
} from './ToolCard'

function ActivityStatusIcon({
  status
}: {
  status: ToolPart['status']
}): React.JSX.Element {
  if (status === 'running') return <LoaderCircle size={14} className="spin" />
  if (status === 'completed') return <Check size={14} />
  if (status === 'error') return <AlertTriangle size={14} />
  if (status === 'denied' || status === 'cancelled') return <X size={14} />
  return <Clock3 size={14} />
}

function ActivityItem({ part }: { part: ToolPart }): React.JSX.Element {
  return (
    <details className={`activity-item activity-item-${part.status}`}>
      <summary className="activity-item-head">
        <span className="activity-item-state">
          <ToolStatusIcon status={part.status} />
        </span>
        <span className="activity-item-main">
          <strong>{part.displayName}</strong>
          <small>{part.summary || toolSourceLabels[part.source]}</small>
        </span>
        <span className="activity-item-status">
          {toolStatusLabel(part)}
        </span>
        <ChevronDown size={13} className="activity-item-chevron" />
      </summary>
      <div className="activity-item-body">
        <div className="activity-item-meta">
          <span>
            <ShieldAlert size={12} />
            {toolSourceLabels[part.source]}
          </span>
          <span>风险：{part.risk}</span>
          {part.target && (
            <span>
              目标：{part.target === 'host' ? '当前 Windows' : 'Agent 虚拟机'}
            </span>
          )}
        </div>
        {part.attachments && part.attachments.length > 0 && (
          <ToolAttachments
            toolCallId={part.toolCallId}
            attachments={part.attachments}
          />
        )}
        <details className="activity-raw">
          <summary>调用参数</summary>
          <pre>{formatJson(part.input)}</pre>
        </details>
        {(part.output || part.error) && (
          <details className="activity-raw" open={Boolean(part.error)}>
            <summary>执行结果</summary>
            <pre className={part.error ? 'error-text' : ''}>
              <LinkifiedText text={part.error || part.output || ''} />
            </pre>
          </details>
        )}
      </div>
    </details>
  )
}

export function ToolActivity({
  parts
}: {
  parts: ToolPart[]
}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  if (parts.length === 0) return null
  const summary = summarizeActivity(parts)

  return (
    <div className={`tool-activity tool-activity-${summary.status}`}>
      <button
        type="button"
        className="activity-summary"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        <span className="activity-summary-icon">
          <ActivityStatusIcon status={summary.status} />
        </span>
        <span className="activity-summary-text" title={summary.text}>
          {summary.text}
        </span>
        <span className="activity-summary-count">{summary.count} 项</span>
        <ChevronDown
          size={14}
          className={`activity-summary-chevron ${expanded ? 'expanded' : ''}`}
        />
      </button>
      {expanded && (
        <div className="activity-list">
          {parts.map((part) => (
            <ActivityItem key={part.toolCallId} part={part} />
          ))}
        </div>
      )}
    </div>
  )
}
