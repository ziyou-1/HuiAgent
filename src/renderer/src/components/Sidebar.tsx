import {
  Archive,
  Bot,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  GitBranch,
  Mail,
  MailOpen,
  MessageSquare,
  Monitor,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Settings,
  Trash2,
  Workflow
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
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
  runningSessionIds,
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
  onDelete,
  onRename,
  onTogglePinned,
  onToggleUnread,
  onArchive,
  onBranch
}: {
  sessions: Session[]
  agentProfiles: AgentProfile[]
  selectedAgentId: string | null
  defaultWorkspacePath: string | null
  currentId: string | null
  runningSessionIds: ReadonlySet<string>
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
  onRename: (id: string, title: string) => Promise<boolean>
  onTogglePinned: (session: Session) => void
  onToggleUnread: (session: Session) => void
  onArchive: (id: string) => void
  onBranch: (id: string) => void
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
  const [menu, setMenu] = useState<{
    sessionId: string
    x: number
    y: number
  } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const renameInputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const pinnedSessions = useMemo(
    () =>
      sessions
        .filter((session) => session.pinnedAt)
        .sort((left, right) =>
          (right.pinnedAt ?? '').localeCompare(left.pinnedAt ?? '')
        ),
    [sessions]
  )
  const unpinnedSessions = useMemo(
    () => sessions.filter((session) => !session.pinnedAt),
    [sessions]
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
    for (const session of unpinnedSessions) {
      const path = selectedAgentId
        ? (session.workspacePath ?? profileWorkspace)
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
    unpinnedSessions
  ])

  useEffect(() => {
    if (!editingId) return
    const frame = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [editingId])

  useEffect(() => {
    if (!menu) return
    const closeIfOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return
      }
      setMenu(null)
    }
    const close = (): void => setMenu(null)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('pointerdown', closeIfOutside)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('pointerdown', closeIfOutside)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [menu])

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

  const openMenu = (
    event: React.MouseEvent,
    sessionId: string
  ): void => {
    event.preventDefault()
    event.stopPropagation()
    const width = 210
    const height = 286
    setMenu({
      sessionId,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8))
    })
  }

  const beginRename = (session: Session): void => {
    setMenu(null)
    setEditingId(session.id)
    setRenameDraft(session.title)
  }

  const finishRename = async (
    session: Session,
    commit: boolean
  ): Promise<void> => {
    if (editingId !== session.id) return
    const title = renameDraft.trim()
    setEditingId(null)
    if (!commit || !title || title === session.title) return
    await onRename(session.id, title)
  }

  const renderSession = (session: Session): React.JSX.Element => (
    <div
      key={session.id}
      className={`session-item ${currentId === session.id ? 'active' : ''} ${
        session.unread ? 'unread' : ''
      }`}
      onContextMenu={(event) => openMenu(event, session.id)}
    >
      {editingId === session.id ? (
        <form
          className="session-rename"
          onSubmit={(event) => {
            event.preventDefault()
            void finishRename(session, true)
          }}
        >
          <input
            ref={renameInputRef}
            value={renameDraft}
            aria-label="重命名会话"
            onChange={(event) => setRenameDraft(event.target.value)}
            onBlur={() => void finishRename(session, true)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              event.preventDefault()
              void finishRename(session, false)
            }}
          />
        </form>
      ) : (
        <>
          <button
            type="button"
            className="session-main"
            onClick={() => onSelect(session.id)}
          >
            <MessageSquare size={14} />
            <span>
              <strong>{session.title}</strong>
              <small className="session-meta">
                {session.unread && (
                  <span
                    className="session-unread-dot"
                    aria-label="未读"
                    title="未读"
                  />
                )}
                {session.pinnedAt && (
                  <Pin
                    size={10}
                    className="session-pin-mark"
                    aria-label="已置顶"
                  />
                )}
                <SessionStatusBadge session={session} />
                <span>{formatRelativeTime(session.updatedAt)}</span>
              </small>
            </span>
          </button>
          <button
            type="button"
            className="icon-button session-delete"
            title="删除会话"
            disabled={runningSessionIds.has(session.id)}
            onClick={() => {
              if (window.confirm(`确定删除“${session.title}”吗？`)) {
                onDelete(session.id)
              }
            }}
          >
            <Trash2 size={14} />
          </button>
        </>
      )}
    </div>
  )

  const menuSession = menu
    ? sessions.find((session) => session.id === menu.sessionId) ?? null
    : null
  const menuRunning = menuSession
    ? runningSessionIds.has(menuSession.id)
    : false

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
            disabled={!agent.enabled}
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
        disabled={!canCreate}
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

      <div className="session-list">
        {pinnedSessions.length > 0 && (
          <section className="pinned-group">
            <div className="session-label-row">
              <span className="session-label pinned-label">
                <Pin size={11} />
                置顶
              </span>
              <span className="folder-count">{pinnedSessions.length}</span>
            </div>
            <div className="pinned-sessions">
              {pinnedSessions.map(renderSession)}
            </div>
          </section>
        )}
        <div className="session-label-row">
          <span className="session-label">{agentName} 文件夹</span>
          {canCreateFolder && (
            <button
              type="button"
              className="icon-button session-folder-add"
              title="在新的文件夹中新建会话"
              disabled={!canCreate}
              onClick={onNewFolder}
            >
              <FolderPlus size={14} />
            </button>
          )}
        </div>
        {folders.length === 0 && (
          <div className="session-empty">
            {pinnedSessions.length > 0 ? '没有其他会话' : '还没有会话'}
          </div>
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
                  disabled={!canCreate}
                  onClick={() => onNewInFolder(folder.path)}
                >
                  <Plus size={14} />
                </button>
              </div>
              {!collapsed && (
                <div className="folder-sessions">
                  {shown.map(renderSession)}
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
      {menu &&
        menuSession &&
        createPortal(
          <div
            ref={menuRef}
            className="session-context-menu"
            role="menu"
            aria-label={`${menuSession.title} 操作`}
            style={{ left: menu.x, top: menu.y }}
          >
            <div className="session-context-title" title={menuSession.title}>
              {menuSession.title}
            </div>
            <button
              type="button"
              role="menuitem"
              onClick={() => beginRename(menuSession)}
            >
              <Pencil size={14} />
              重命名
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null)
                onTogglePinned(menuSession)
              }}
            >
              {menuSession.pinnedAt ? (
                <PinOff size={14} />
              ) : (
                <Pin size={14} />
              )}
              {menuSession.pinnedAt ? '取消置顶' : '置顶'}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null)
                onToggleUnread(menuSession)
              }}
            >
              {menuSession.unread ? (
                <MailOpen size={14} />
              ) : (
                <Mail size={14} />
              )}
              {menuSession.unread ? '标记为已读' : '标记为未读'}
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={menuRunning}
              onClick={() => {
                setMenu(null)
                onBranch(menuSession.id)
              }}
            >
              <GitBranch size={14} />
              分支到新对话
            </button>
            <div className="session-context-separator" />
            <button
              type="button"
              role="menuitem"
              className="danger"
              disabled={menuRunning}
              onClick={() => {
                setMenu(null)
                onArchive(menuSession.id)
              }}
            >
              <Archive size={14} />
              归档
            </button>
          </div>,
          document.body
        )}
    </aside>
  )
}
