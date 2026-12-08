import type { Session } from '@shared/contracts'

export function sessionRunLabel(session: Session): string {
  if (session.runStatus === 'running') {
    return session.runStep > 0 ? `执行中 · 第 ${session.runStep} 步` : '执行中'
  }
  if (session.runStatus === 'completed') return '已完成'
  if (session.runStatus === 'error') return '执行失败'
  if (session.runStatus === 'cancelled') return '已停止'
  if (session.runStatus === 'interrupted') return '已中断'
  return '未开始'
}

export function SessionStatusBadge({
  session
}: {
  session: Session
}): React.JSX.Element {
  const detail =
    session.runError ??
    (session.runStatus === 'running'
      ? `当前任务已执行到第 ${session.runStep} 步；服务端会检测重复无进展，并在超长运行时熔断`
      : '当前会话的任务状态')
  return (
    <span
      className={`session-run-state ${session.runStatus}`}
      title={detail}
    >
      <span className="run-state-dot" aria-hidden="true" />
      <span>{sessionRunLabel(session)}</span>
    </span>
  )
}
