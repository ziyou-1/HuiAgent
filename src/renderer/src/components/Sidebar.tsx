import {
  MessageSquare,
  Plus,
  Settings,
  Trash2
} from 'lucide-react'
import type { Session } from '@shared/contracts'
import { formatRelativeTime } from '../lib/format'
import { Logo } from './Logo'

export function Sidebar({
  sessions,
  currentId,
  busy,
  onSelect,
  onNew,
  onSettings,
  onDelete
}: {
  sessions: Session[]
  currentId: string | null
  busy: boolean
  onSelect: (id: string) => void
  onNew: () => void
  onSettings: () => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <Logo />
      </div>

      <button type="button" className="new-chat" onClick={onNew}>
        <Plus size={16} />
        新建会话
      </button>

      <div className="session-label">最近会话</div>
      <div className="session-list">
        {sessions.length === 0 && <div className="session-empty">还没有会话</div>}
        {sessions.map((session) => (
          <div
            key={session.id}
            className={`session-item ${currentId === session.id ? 'active' : ''}`}
          >
            <button
              type="button"
              className="session-main"
              disabled={busy && currentId !== session.id}
              onClick={() => onSelect(session.id)}
            >
              <MessageSquare size={15} />
              <span>
                <strong>{session.title}</strong>
                <small>{formatRelativeTime(session.updatedAt)}</small>
              </span>
            </button>
            <button
              type="button"
              className="icon-button session-delete"
              title="删除会话"
              disabled={busy}
              onClick={() => {
                if (window.confirm(`确定删除“${session.title}”吗？`)) onDelete(session.id)
              }}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>

      <div className="sidebar-foot">
        <button type="button" className="settings-button" onClick={onSettings}>
          <Settings size={16} />
          设置
        </button>
        <span>本地优先 · 你的数据留在设备上</span>
      </div>
    </aside>
  )
}
