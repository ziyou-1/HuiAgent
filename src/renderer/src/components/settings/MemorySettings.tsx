import {
  Brain,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AgentSettings, MemoryDraft, MemoryRecord } from '@shared/contracts'
import { errorMessage, formatRelativeTime } from '../../lib/format'

type MemoryEditor = {
  id?: string
  key: string
  content: string
  scope: 'global' | 'workspace'
}

const emptyEditor: MemoryEditor = {
  key: '',
  content: '',
  scope: 'global'
}

export function MemorySettings({ settings }: { settings: AgentSettings }): React.JSX.Element {
  const [records, setRecords] = useState<MemoryRecord[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [editor, setEditor] = useState<MemoryEditor | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async (text = query): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const next = text.trim()
        ? await window.hui.memory.search(text.trim(), 50)
        : await window.hui.memory.list()
      setRecords(next)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(query), query ? 250 : 0)
    return () => window.clearTimeout(timer)
  }, [query])

  const save = async (): Promise<void> => {
    if (!editor) return
    setBusy(true)
    setError('')
    try {
      const draft: MemoryDraft = {
        id: editor.id,
        key: editor.key,
        content: editor.content,
        scope: editor.scope,
        workspacePath: settings.workspacePath
      }
      await window.hui.memory.save(draft)
      setEditor(null)
      await load(query)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-section">
      <div className="section-heading">
        <div>
          <h3>长期记忆</h3>
          <p>HuiAgent 只会注入与当前问题相关的记忆，你也可以随时修改或删除。</p>
        </div>
        {!editor && (
          <button
            type="button"
            className="button primary small"
            onClick={() => setEditor({ ...emptyEditor })}
          >
            <Plus size={14} />
            新增记忆
          </button>
        )}
      </div>

      <div className="search-box">
        <Search size={16} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索记忆标题或内容"
        />
        {loading && <LoaderCircle size={15} className="spin" />}
      </div>

      {editor && (
        <div className="form-card">
          <div className="form-card-title">
            <div>
              <h4>{editor.id ? '编辑记忆' : '新增记忆'}</h4>
              <p>记忆会进入本地 SQLite 全文索引。</p>
            </div>
            <button type="button" className="icon-button" onClick={() => setEditor(null)}>
              <X size={17} />
            </button>
          </div>
          <div className="form-grid two">
            <label>
              <span>标题</span>
              <input
                value={editor.key}
                onChange={(event) => setEditor({ ...editor, key: event.target.value })}
                placeholder="例如 回答偏好"
              />
            </label>
            <label>
              <span>作用范围</span>
              <select
                value={editor.scope}
                onChange={(event) =>
                  setEditor({
                    ...editor,
                    scope: event.target.value === 'workspace' ? 'workspace' : 'global'
                  })
                }
              >
                <option value="global">全局</option>
                <option value="workspace" disabled={!settings.workspacePath}>
                  当前工作区
                </option>
              </select>
            </label>
          </div>
          <label>
            <span>内容</span>
            <textarea
              rows={5}
              value={editor.content}
              onChange={(event) => setEditor({ ...editor, content: event.target.value })}
              placeholder="记录长期有效的信息或偏好"
            />
          </label>
          <div className="form-actions">
            <button type="button" className="button subtle" onClick={() => setEditor(null)}>
              取消
            </button>
            <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>
              保存记忆
            </button>
          </div>
        </div>
      )}

      {error && <div className="form-message error">{error}</div>}

      <div className="memory-list">
        {!loading && records.length === 0 && (
          <div className="empty-panel">
            <Brain size={24} />
            <strong>{query ? '没有找到相关记忆' : '还没有长期记忆'}</strong>
            <p>对话中让 HuiAgent “记住”某项信息，或在这里手动添加。</p>
          </div>
        )}
        {records.map((record) => (
          <div className="memory-card" key={record.id}>
            <div className="memory-card-head">
              <strong>{record.key}</strong>
              <span className="badge">{record.scope === 'global' ? '全局' : '工作区'}</span>
              <small>{formatRelativeTime(record.updatedAt)}</small>
              <div className="memory-actions">
                <button
                  type="button"
                  className="icon-button"
                  title="编辑"
                  onClick={() =>
                    setEditor({
                      id: record.id,
                      key: record.key,
                      content: record.content,
                      scope: record.scope
                    })
                  }
                >
                  <Pencil size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button danger-icon"
                  title="删除"
                  onClick={() => {
                    if (!window.confirm(`确定删除记忆“${record.key}”吗？`)) return
                    void window.hui.memory
                      .remove(record.id)
                      .then(() => load(query))
                      .catch((caught: unknown) => setError(errorMessage(caught)))
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
            <p>{record.content}</p>
            {record.scope === 'workspace' && (
              <small className="memory-path">{record.workspacePath}</small>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
