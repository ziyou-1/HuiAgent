import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock3,
  LoaderCircle,
  ShieldAlert,
  X
} from 'lucide-react'
import type { ToolPart } from '@shared/contracts'
import { formatJson } from '../lib/format'

const statusLabels: Record<ToolPart['status'], string> = {
  pending: '等待批准',
  running: '正在执行',
  completed: '已完成',
  denied: '已拒绝',
  error: '执行失败',
  cancelled: '已取消'
}

const sourceLabels: Record<ToolPart['source'], string> = {
  local: '本地工具',
  memory: '长期记忆',
  mcp: 'MCP'
}

function StatusIcon({ status }: { status: ToolPart['status'] }): React.JSX.Element {
  if (status === 'running') return <LoaderCircle size={15} className="spin" />
  if (status === 'completed') return <Check size={15} />
  if (status === 'error') return <AlertTriangle size={15} />
  if (status === 'denied' || status === 'cancelled') return <X size={15} />
  return <Clock3 size={15} />
}

export function ToolCard({
  part,
  canApprove,
  onApprove
}: {
  part: ToolPart
  canApprove: boolean
  onApprove: (decision: 'allow' | 'deny') => void
}): React.JSX.Element {
  return (
    <div className={`tool-card tool-${part.status}`}>
      <div className="tool-topline">
        <div className="tool-title">
          <span className="tool-icon">
            <ShieldAlert size={16} />
          </span>
          <div>
            <strong>{part.displayName}</strong>
            <span>
              {sourceLabels[part.source]} · {part.risk === 'execute' ? '高权限' : part.risk}
            </span>
          </div>
        </div>
        <span className="tool-status">
          <StatusIcon status={part.status} />
          {statusLabels[part.status]}
        </span>
      </div>

      <details className="tool-details">
        <summary>
          查看调用参数
          <ChevronDown size={14} />
        </summary>
        <pre>{formatJson(part.input)}</pre>
      </details>

      {part.status === 'pending' && (
        <div className="tool-actions">
          <div className="tool-note">执行前请确认参数和影响范围。</div>
          <button
            type="button"
            className="button subtle"
            disabled={!canApprove}
            onClick={() => onApprove('deny')}
          >
            拒绝
          </button>
          <button
            type="button"
            className="button primary small"
            disabled={!canApprove}
            onClick={() => onApprove('allow')}
          >
            允许本次
          </button>
        </div>
      )}

      {(part.output || part.error) && (
        <details className="tool-output">
          <summary>查看执行结果</summary>
          <pre className={part.error ? 'error-text' : ''}>{part.error || part.output}</pre>
        </details>
      )}
    </div>
  )
}
