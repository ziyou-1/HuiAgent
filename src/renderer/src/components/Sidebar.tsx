import {
  Bot,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  MessageSquare,
  Monitor,
  Plus,
  Settings,
  Trash2,
  Workflow
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type { AgentProfile, Session } from '@shared/contracts'
import { formatRelativeTime } from '../lib/format'
import { Logo } from './Logo'
import { SessionStatusBadge } from './SessionStatusBadge'

const MAX_VISIBLE_SESSIONS = 5

function folderLabel(path: string | null, isRoot: boolean): string {
  if (!path) return isRoot ? '默认工作区' : '未指定工作区'
  const clean = path.replace(/[\\/]+$/, '')
  if (/^[A-Za-z]:$/.test(clean)) return `${clean}\\`
  return clean.split(/[\\/]/).filter(Boolean).at(-1) ?? clean
}

export function Sidebar({
  sessions,
  agentProfiles,
  selectedAgentId,
  defaultWorkspacePath,
  currentId,
  busy,
  canCreate,
  canCreateFolder,
  computerActive,
  onSelectAgent,
  onSelect,
  onNew,
  onNewInFolder,
  onNewFolder,
  onComputer,
  onSettings,
  onDelete
}: {
  sessions: Session[]
  agentProfiles: AgentProfile[]
  selectedAgentId: string | null
  defaultWorkspacePath: string | null
  currentId: string | null
  busy: boolean
  canCreate: boolean
  canCreateFolder: boolean
  computerActive: boolean
  onSelectAgent: (id: string | null) => void | Promise<void>
  onSelect: (id: string) => void
  onNew: () => void
  onNewInFolder: (workspacePath: string | null) => void
  onNewFolder: () => void
  onComputer: () => void
  onSettings: () => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  const selectedAgent =
    agentProfiles.find((agent) => agent.id === selectedAgentId) ?? null
  const agentName = selectedAgent?.name ?? 'HuiAgent'
  const profileWorkspace = selectedAgent?.workspacePath ?? null
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(
    () => new Set()
  )
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set()
  )
  const folders = useMemo(() => {
    const grouped = new Map<
      string,
      {
        path: string | null
        label: string
        sessions: Session[]
        updatedAt: string
      }
    >()
    for (const session of sessions) {
      const path = selectedAgentId
        ? profileWorkspace
        : (session.workspacePath ?? defaultWorkspacePath)
      const key = path ?? '__default__'
      const current = grouped.get(key)
      if (current) {
        current.sessions.push(session)
        if (session.updatedAt > current.updatedAt) {
          current.updatedAt = session.updatedAt
        }
      } else {
        grouped.set(key, {
          path,
          label: folderLabel(path, selectedAgentId === null),
          sessions: [session],
          updatedAt: session.updatedAt
        })
      }
    }
    return [...grouped.entries()]
      .map(([key, folder]) => ({
        ...folder,
        key: `${selectedAgentId ?? 'root'}::${key}`,
        sessions: [...folder.sessions].sort((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt)
        )
      }))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }, [
    defaultWorkspacePath,
    profileWorkspace,
    selectedAgentId,
    sessions
  ])

  const toggleFolder = (key: string): void => {
    setCollapsedFolders((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleExpanded = (key: string): void => {
    setExpandedFolders((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <Logo />
      </div>

      <div className="agent-label">Agent 工作区</div>
      <div className="agent-list">
        <button
          type="button"
          className={`agent-item ${selectedAgentId === null ? 'active' : ''}`}
          disabled={busy}
          onClick={() => void onSelectAgent(null)}
        >
          <span className="agent-avatar root">
            <Workflow size={15} />
          </span>
          <span>
            <strong>HuiAgent</strong>
            <small>根编排者</small>
          </span>
        </button>
        {agentProfiles.map((agent) => (
          <button
            key={agent.id}
            type="button"
            className={`agent-item ${
              selectedAgentId === agent.id ? 'active' : ''
            } ${agent.enabled ? '' : 'disabled'}`}
            disabled={busy || !agent.enabled}
            onClick={() => void onSelectAgent(agent.id)}
          >
            <span className="agent-avatar">
              <Bot size={15} />
            </span>
            <span>
              <strong>{agent.name}</strong>
              <small>
                {agent.enabled ? agent.description || '独立子 Agent' : '已停用'}
              </small>
            </span>
          </button>
        ))}
      </div>

      <button
        type="button"
        className="new-chat"
        disabled={busy || !canCreate}
        onClick={onNew}
      >
        <Plus size={16} />
        新建 {agentName} 会话
      </button>

      <button
        type="button"
        className={`computer-nav ${computerActive ? 'active' : ''}`}
        onClick={onComputer}
      >
        <Monitor size={16} />
        <span>Agent 电脑</span>
        <small>隔离 VM</small>
      </button>

      <div className="session-label-row">
        <span className="session-label">{agentName} 文件夹</span>
        {canCreateFolder && (
          <button
            type="button"
            className="icon-button session-folder-add"
            title="在新的文件夹中新建会话"
            disabled={busy || !canCreate}
            onClick={onNewFolder}
          >
            <FolderPlus size={14} />
          </button>
        )}
      </div>
      <div className="session-list">
        {folders.length === 0 && (
          <div className="session-empty">还没有会话</div>
        )}
        {folders.map((folder) => {
          const collapsed = collapsedFolders.has(folder.key)
          const expanded = expandedFolders.has(folder.key)
          const shown = expanded
            ? folder.sessions
            : folder.sessions.slice(0, MAX_VISIBLE_SESSIONS)
          const remaining = folder.sessions.length - shown.length
          const active = folder.sessions.some(
            (session) => session.id === currentId
          )
          return (
            <section
              key={folder.key}
              className={`folder-group ${active ? 'active' : ''}`}
            >
              <div className="folder-head">
                <button
                  type="button"
                  className="folder-toggle"
                  aria-expanded={!collapsed}
                  onClick={() => toggleFolder(folder.key)}
                >
                  {collapsed ? (
                    <ChevronRight size={13} />
                  ) : (
                    <ChevronDown size={13} />
                  )}
                  <Folder size={15} />
                  <span className="folder-name" title={folder.path ?? folder.label}>
                    {folder.label}
                  </span>
                  <span className="folder-count">{folder.sessions.length}</span>
                </button>
                <button
                  type="button"
                  className="icon-button folder-add"
                  title={`在“${folder.label}”中新建会话`}
                  disabled={busy || !canCreate}
                  onClick={() => onNewInFolder(folder.path)}
                >
                  <Plus size={14} />
                </button>
              </div>
              {!collapsed && (
                <div className="folder-sessions">
                  {shown.map((session) => (
                    <div
                      key={session.id}
                      className={`session-item ${
                        currentId === session.id ? 'active' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className="session-main"
                        disabled={busy && currentId !== session.id}
                        onClick={() => onSelect(session.id)}
                      >
                        <MessageSquare size={14} />
                        <span>
                          <strong>{session.title}</strong>
                          <small className="session-meta">
                            <SessionStatusBadge session={session} />
                            <span>{formatRelativeTime(session.updatedAt)}</span>
                          </small>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="icon-button session-delete"
                        title="删除会话"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`确定删除“${session.title}”吗？`)) {
                            onDelete(session.id)
                          }
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                  {remaining > 0 && (
                    <button
                      type="button"
                      className="session-more"
                      onClick={() => toggleExpanded(folder.key)}
                    >
                      {expanded
                        ? '收起会话'
                        : `展开其余 ${remaining} 个会话`}
                    </button>
                  )}
                </div>
              )}
            </section>
          )
        })}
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
