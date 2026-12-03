import { ChevronDown, ShieldAlert } from 'lucide-react'
import type { PendingApproval } from '@shared/activity'
import { formatJson } from '../lib/format'
import { toolSourceLabels } from './ToolCard'

export function ApprovalDock({
  approvals,
  onApprove
}: {
  approvals: PendingApproval[]
  onApprove: (
    part: PendingApproval['part'],
    decision: 'allow' | 'allow-task' | 'deny',
    runId: string
  ) => void
}): React.JSX.Element | null {
  const current = approvals[0]
  if (!current) return null
  const { part, runId, origin } = current
  const canGrantTask =
    part.approvalRisk === 'safe' && part.toolName === 'computer_act'

  return (
    <section
      className="approval-dock"
      aria-label="等待批准的工具调用"
      aria-live="polite"
    >
      <div className="approval-dock-head">
        <span className="approval-dock-icon">
          <ShieldAlert size={16} />
        </span>
        <div className="approval-dock-copy">
          <span className="approval-dock-eyebrow">
            {origin === 'child' ? '子 Agent 需要批准' : '需要你的批准'}
          </span>
          <strong>{part.displayName}</strong>
          <span>
            {toolSourceLabels[part.source]}
            {part.approvalRisk
              ? ` · ${
                  part.approvalRisk === 'safe'
                    ? '普通操作'
                    : part.approvalRisk === 'submit'
                      ? '提交/发送操作'
                      : '目标无法确认'
                }`
              : ''}
          </span>
        </div>
        {approvals.length > 1 && (
          <span className="approval-dock-queue">另有 {approvals.length - 1} 项</span>
        )}
      </div>

      <div className="approval-dock-summary">
        <span>将要执行</span>
        <pre>{part.summary || part.displayName}</pre>
      </div>

      {part.target === 'host' && (
        <div className="approval-dock-warning">
          该操作将直接控制你的当前 Windows，请确认参数和影响范围。
        </div>
      )}
      {part.approvalRisk && part.approvalRisk !== 'safe' && (
        <div className="approval-dock-warning">
          {part.approvalRisk === 'submit'
            ? '提交或发送动作不能授权整个任务，必须逐次确认。'
            : '无法确认目标风险，必须逐次确认。'}
        </div>
      )}

      <details className="approval-dock-details">
        <summary>
          查看完整参数
          <ChevronDown size={13} />
        </summary>
        <pre>{formatJson(part.input)}</pre>
      </details>

      <div className="approval-dock-actions">
        {approvals.length > 1 && (
          <span className="approval-dock-note">
            处理完当前一项后继续显示下一项
          </span>
        )}
        <button
          type="button"
          className="button subtle"
          onClick={() => onApprove(part, 'deny', runId)}
        >
          拒绝
        </button>
        {canGrantTask && (
          <button
            type="button"
            className="button subtle"
            onClick={() => onApprove(part, 'allow-task', runId)}
          >
            允许本任务
          </button>
        )}
        <button
          type="button"
          className="button primary small"
          onClick={() => onApprove(part, 'allow', runId)}
        >
          允许本次
        </button>
      </div>
    </section>
  )
}
