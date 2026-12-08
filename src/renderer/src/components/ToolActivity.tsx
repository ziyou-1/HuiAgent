import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock3,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  LoaderCircle,
  Monitor,
  Search,
  ShieldAlert,
  Terminal,
  Wrench,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ToolPart } from '@shared/contracts'
import {
  formatDuration,
  groupActivityParts,
  summarizeActivity,
  type ActivityGroup
} from '@shared/activity'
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

function GroupIcon({
  category
}: {
  category: string
}): React.JSX.Element {
  if (category === 'images') return <ImageIcon size={14} />
  if (category === 'execute' || category === 'terminal') {
    return <Terminal size={14} />
  }
  if (category === 'read' || category === 'write') {
    return <FileText size={14} />
  }
  if (category === 'search') return <Search size={14} />
  if (
    category === 'web' ||
    category === 'network' ||
    category === 'browser'
  ) {
    return <Globe size={14} />
  }
  if (category === 'video') return <Film size={14} />
  if (category === 'computer') return <Monitor size={14} />
  return <Wrench size={14} />
}

function groupLabel(group: ActivityGroup): string {
  const count = group.parts.length
  if (group.category === 'images') {
    return count === 1 ? '查看了一张图片' : `查看了 ${count} 张图片`
  }
  if (group.category === 'execute') {
    return count === 1 ? '运行了命令' : `运行了 ${count} 条命令`
  }
  if (group.category === 'read') {
    return count === 1 ? '读取了文件' : `读取了 ${count} 个文件`
  }
  if (group.category === 'write') {
    return count === 1 ? '编辑了文件' : `编辑了 ${count} 个文件`
  }
  if (group.category === 'video') {
    return count === 1 ? '处理了视频' : `处理了 ${count} 项视频任务`
  }
  return count === 1 ? group.label : `${group.label} ${count} 项`
}

function commandPreview(group: ActivityGroup): string {
  if (group.category !== 'execute' && group.category !== 'terminal') return ''
  return group.parts
    .map((part) => {
      const input = part.input as Record<string, unknown>
      return (
        part.summary ||
        (typeof input.command === 'string' ? input.command : '') ||
        part.displayName
      )
    })
    .join(' · ')
}

function ActivityItem({
  part,
  showAttachments = true
}: {
  part: ToolPart
  showAttachments?: boolean
}): React.JSX.Element {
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
        {showAttachments && part.attachments && part.attachments.length > 0 && (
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

function ActivityGroupView({
  group
}: {
  group: ActivityGroup
}): React.JSX.Element {
  const attachments = group.parts.flatMap((part) => part.attachments ?? [])
  const command = commandPreview(group)
  return (
    <details
      className={`activity-group activity-group-${group.category} tool-${group.status}`}
      open={group.hasImages || undefined}
    >
      <summary className="activity-group-head">
        <span className="activity-group-icon">
          <GroupIcon category={group.category} />
        </span>
        <span className="activity-group-label">{groupLabel(group)}</span>
        {command && (
          <code className="activity-group-command" title={command}>
            {command}
          </code>
        )}
        <span className="activity-group-status">
          <ActivityStatusIcon status={group.status} />
          {group.status !== 'completed' && (
            <span>
              {toolStatusLabel({
                status: group.status,
                awaitingApproval: false
              })}
            </span>
          )}
        </span>
        <ChevronDown size={13} className="activity-group-chevron" />
      </summary>
      <div className="activity-group-body">
        {group.hasImages && attachments.length > 0 && (
          <ToolAttachments
            toolCallId={group.key}
            attachments={attachments}
            compact
          />
        )}
        <div className="activity-group-items">
          {group.parts.map((part) => (
            <ActivityItem
              key={part.toolCallId}
              part={part}
              showAttachments={!group.hasImages}
            />
          ))}
        </div>
      </div>
    </details>
  )
}

function runDuration(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
  active: boolean,
  now: number
): string {
  if (!startedAt) return ''
  const started = Date.parse(startedAt)
  if (!Number.isFinite(started)) return ''
  const finished = finishedAt ? Date.parse(finishedAt) : Number.NaN
  const ended = active ? now : finished
  if (!Number.isFinite(ended)) return ''
  return formatDuration(ended - started)
}

function activityStatusLabel(status: ToolPart['status']): string {
  if (status === 'running') return '执行中'
  if (status === 'pending') return '等待中'
  if (status === 'error') return '有失败'
  if (status === 'denied' || status === 'cancelled') return '已停止'
  return '已完成'
}

export function ToolActivity({
  parts,
  active = false,
  startedAt,
  finishedAt,
  showSummary = true
}: {
  parts: ToolPart[]
  active?: boolean
  startedAt?: string | null
  finishedAt?: string | null
  showSummary?: boolean
}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(active)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setExpanded(active)
  }, [active])

  useEffect(() => {
    if (!active) {
      setNow(Date.now())
      return
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])

  if (parts.length === 0) return null
  const groups = groupActivityParts(parts)
  const summary = summarizeActivity(parts)
  const duration = runDuration(startedAt, finishedAt, active, now)
  const content = groups.map((group) => (
    <ActivityGroupView key={group.key} group={group} />
  ))

  if (!showSummary) {
    return <div className="tool-activity">{content}</div>
  }

  return (
    <details
      className={`tool-activity tool-activity-${summary.status}`}
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="activity-summary" aria-expanded={expanded}>
        <span className="activity-summary-icon">
          <ActivityStatusIcon status={summary.status} />
        </span>
        <span className="activity-summary-text">
          <strong>执行过程</strong>
          {duration && (
            <span className="activity-summary-duration">
              {active ? '已用时' : '用时'} {duration}
            </span>
          )}
        </span>
        <span className="activity-summary-count">{parts.length} 项</span>
        <span className="activity-summary-status">
          {activityStatusLabel(summary.status)}
        </span>
        <ChevronDown size={14} className="activity-summary-chevron" />
      </summary>
      <div className="activity-summary-body">{content}</div>
    </details>
  )
}
