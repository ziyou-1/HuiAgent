import { Archive, MessageSquare, RotateCcw, Trash2 } from 'lucide-react'
import type { AgentProfile, Session } from '@shared/contracts'
import { formatRelativeTime } from '../../lib/format'

function workspaceLabel(path: string | null): string {
  if (!path) return '默认工作区'
  const clean = path.replace(/[\\/]+$/, '')
  return clean.split(/[\\/]/).filter(Boolean).at(-1) ?? clean
}

export function ArchiveSettings({
  sessions,
  agentProfiles,
  onRestore,
  onDelete
}: {
  sessions: Session[]
  agentProfiles: AgentProfile[]
  onRestore: (id: string) => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  const archived = sessions
    .filter((session) => session.archivedAt)
    .sort((left, right) =>
      (right.archivedAt ?? '').localeCompare(left.archivedAt ?? '')
    )

  return (
    <div className="settings-section">
      <div className="section-heading">
        <div>
          <h3>归档会话</h3>
          <p>
            归档的会话不会显示在侧栏，但消息和附件仍保存在本机。恢复后会回到对应的 Agent 工作区。
          </p>
        </div>
      </div>

      {archived.length === 0 ? (
        <div className="archive-empty">
          <Archive size={24} />
          <strong>还没有归档会话</strong>
          <span>在侧栏右击会话并选择“归档”后，会出现在这里。</span>
        </div>
      ) : (
        <div className="archive-list">
          {archived.map((session) => {
            const agent =
              agentProfiles.find(
                (profile) => profile.id === session.agentProfileId
              )?.name ?? 'HuiAgent'
            return (
              <div className="archive-card" key={session.id}>
                <span className="archive-icon">
                  <MessageSquare size={16} />
                </span>
                <div className="archive-copy">
                  <strong>{session.title}</strong>
                  <span>
                    {agent} · {workspaceLabel(session.workspacePath)} · 归档于{' '}
                    {formatRelativeTime(session.archivedAt!)}
                  </span>
                </div>
                <button
                  type="button"
                  className="button subtle small"
                  onClick={() => onRestore(session.id)}
                >
                  <RotateCcw size={13} />
                  恢复
                </button>
                <button
                  type="button"
                  className="button subtle small danger"
                  onClick={() => {
                    if (window.confirm(`确定永久删除“${session.title}”吗？`)) {
                      onDelete(session.id)
                    }
                  }}
                >
                  <Trash2 size={13} />
                  删除
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
