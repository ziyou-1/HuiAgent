import {
  Check,
  LoaderCircle,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  McpServer,
  McpServerDraft,
  McpStatus,
  McpToolInfo
} from '@shared/contracts'
import { errorMessage } from '../../lib/format'

interface McpEditor {
  id?: string
  name: string
  transport: 'stdio' | 'http'
  enabled: boolean
  command: string
  argsText: string
  cwd: string
  envText: string
  url: string
  headersText: string
  hasSecrets?: boolean
}

const emptyEditor: McpEditor = {
  name: '',
  transport: 'stdio',
  enabled: true,
  command: '',
  argsText: '',
  cwd: '',
  envText: '',
  url: '',
  headersText: ''
}

const statusText: Record<McpStatus, string> = {
  disabled: '已停用',
  connecting: '连接中',
  connected: '已连接',
  error: '连接失败'
}

function toDraft(editor: McpEditor): McpServerDraft {
  return {
    id: editor.id,
    name: editor.name,
    transport: editor.transport,
    enabled: editor.enabled,
    command: editor.command,
    args: editor.argsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    cwd: editor.cwd,
    envText: editor.envText,
    url: editor.url,
    headersText: editor.headersText
  }
}

export function McpSettings(): React.JSX.Element {
  const [servers, setServers] = useState<McpServer[]>([])
  const [editor, setEditor] = useState<McpEditor | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string; tools?: McpToolInfo[] } | null>(
    null
  )

  const load = async (): Promise<void> => {
    setLoading(true)
    try {
      setServers(await window.hui.mcp.list())
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const edit = (server: McpServer): void => {
    setEditor({
      id: server.id,
      name: server.name,
      transport: server.transport,
      enabled: server.enabled,
      command: server.command ?? '',
      argsText: server.args.join('\n'),
      cwd: server.cwd ?? '',
      envText: '',
      url: server.url ?? '',
      headersText: '',
      hasSecrets: server.hasSecrets
    })
    setMessage(null)
  }

  const save = async (): Promise<void> => {
    if (!editor) return
    setBusy(true)
    setMessage(null)
    try {
      await window.hui.mcp.save(toDraft(editor))
      setEditor(null)
      setMessage({ type: 'ok', text: 'MCP Server 已保存' })
      await load()
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const test = async (): Promise<void> => {
    if (!editor) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await window.hui.mcp.test(toDraft(editor))
      setMessage({
        type: result.ok ? 'ok' : 'error',
        text: result.message,
        tools: result.tools
      })
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-section">
      <div className="section-heading">
        <div>
          <h3>MCP 工具服务</h3>
          <p>连接本地 stdio 或远程 Streamable HTTP 服务，把外部能力纳入逐次审批。</p>
        </div>
        {!editor && (
          <button
            type="button"
            className="button primary small"
            onClick={() => {
              setEditor({ ...emptyEditor })
              setMessage(null)
            }}
          >
            <Plus size={14} />
            添加服务
          </button>
        )}
      </div>

      <div className="settings-toolbar">
        <span>{servers.length} 个 MCP Server</span>
        <button type="button" className="button subtle small" onClick={() => void load()}>
          {loading ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
          刷新状态
        </button>
      </div>

      {servers.length === 0 && !editor && (
        <div className="empty-panel">
          <Plug size={24} />
          <strong>还没有 MCP 服务</strong>
          <p>例如添加一个提供文件检索、浏览器或数据库能力的 MCP Server。</p>
        </div>
      )}

      <div className="mcp-list">
        {servers.map((server) => (
          <div className="mcp-card" key={server.id}>
            <div className={`status-dot ${server.status}`} />
            <div className="mcp-copy">
              <div>
                <strong>{server.name}</strong>
                <span className="badge">{server.transport}</span>
                <span className={`status-label ${server.status}`}>{statusText[server.status]}</span>
              </div>
              <small>
                {server.transport === 'stdio'
                  ? [server.command, ...server.args].filter(Boolean).join(' ')
                  : server.url}
              </small>
              {server.tools.length > 0 && (
                <span className="tool-count">{server.tools.length} 个工具</span>
              )}
              {server.lastError && <p className="error-text">{server.lastError}</p>}
              {server.tools.length > 0 && (
                <details className="mcp-tools">
                  <summary>查看工具</summary>
                  <div>
                    {server.tools.map((tool) => (
                      <span key={tool.name}>{tool.name}</span>
                    ))}
                  </div>
                </details>
              )}
            </div>
            <div className="mcp-actions">
              <button
                type="button"
                className="button subtle small"
                onClick={() => {
                  setBusy(true)
                  void window.hui.mcp
                    .restart(server.id)
                    .then(load)
                    .catch((error: unknown) =>
                      setMessage({ type: 'error', text: errorMessage(error) })
                    )
                    .finally(() => setBusy(false))
                }}
              >
                重启
              </button>
              <button type="button" className="icon-button" title="编辑" onClick={() => edit(server)}>
                <Pencil size={14} />
              </button>
              <button
                type="button"
                className="icon-button danger-icon"
                title="删除"
                onClick={() => {
                  if (!window.confirm(`确定删除“${server.name}”吗？`)) return
                  void window.hui.mcp
                    .remove(server.id)
                    .then(load)
                    .catch((error: unknown) =>
                      setMessage({ type: 'error', text: errorMessage(error) })
                    )
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {editor && (
        <div className="form-card">
          <div className="form-card-title">
            <div>
              <h4>{editor.id ? '编辑 MCP Server' : '添加 MCP Server'}</h4>
              <p>stdio 适合本地命令，HTTP 适合远程服务。</p>
            </div>
            <button type="button" className="icon-button" onClick={() => setEditor(null)}>
              <X size={17} />
            </button>
          </div>
          <div className="form-grid two">
            <label>
              <span>名称</span>
              <input
                value={editor.name}
                onChange={(event) => setEditor({ ...editor, name: event.target.value })}
                placeholder="例如 文件检索"
              />
            </label>
            <label>
              <span>连接方式</span>
              <select
                value={editor.transport}
                onChange={(event) =>
                  setEditor({
                    ...editor,
                    transport: event.target.value === 'http' ? 'http' : 'stdio'
                  })
                }
              >
                <option value="stdio">stdio（本地命令）</option>
                <option value="http">Streamable HTTP（远程）</option>
              </select>
            </label>
          </div>

          {editor.transport === 'stdio' ? (
            <>
              <label>
                <span>启动命令</span>
                <input
                  value={editor.command}
                  onChange={(event) => setEditor({ ...editor, command: event.target.value })}
                  placeholder="例如 npx"
                />
              </label>
              <label>
                <span>参数（每行一个）</span>
                <textarea
                  rows={4}
                  value={editor.argsText}
                  onChange={(event) => setEditor({ ...editor, argsText: event.target.value })}
                  placeholder={'-y\n@modelcontextprotocol/server-filesystem\nD:\\Projects'}
                />
              </label>
              <div className="form-grid two">
                <label>
                  <span>工作目录（可选）</span>
                  <input
                    value={editor.cwd}
                    onChange={(event) => setEditor({ ...editor, cwd: event.target.value })}
                    placeholder="留空则继承应用目录"
                  />
                </label>
                <label>
                  <span>环境变量（KEY=value，每行一个）</span>
                  <textarea
                    rows={4}
                    value={editor.envText}
                    onChange={(event) => setEditor({ ...editor, envText: event.target.value })}
                    placeholder={
                      editor.hasSecrets ? '留空保留已加密的环境变量' : 'TOKEN=...\nAPI_URL=...'
                    }
                  />
                </label>
              </div>
            </>
          ) : (
            <>
              <label>
                <span>MCP URL</span>
                <input
                  value={editor.url}
                  onChange={(event) => setEditor({ ...editor, url: event.target.value })}
                  placeholder="https://example.com/mcp"
                />
              </label>
              <label>
                <span>请求头（KEY=value，每行一个）</span>
                <textarea
                  rows={4}
                  value={editor.headersText}
                  onChange={(event) => setEditor({ ...editor, headersText: event.target.value })}
                  placeholder={
                    editor.hasSecrets
                      ? '留空保留已加密的请求头'
                      : 'Authorization=Bearer ...\nX-Api-Key=...'
                  }
                />
              </label>
            </>
          )}

          <label className="check-row">
            <input
              type="checkbox"
              checked={editor.enabled}
              onChange={(event) => setEditor({ ...editor, enabled: event.target.checked })}
            />
            <span>启用并在保存后连接</span>
          </label>

          {message && (
            <div className={`form-message ${message.type}`}>
              {message.type === 'ok' ? <Check size={15} /> : <X size={15} />}
              <span>
                {message.text}
                {message.tools && message.tools.length > 0 && (
                  <small className="tools-inline">
                    {message.tools.map((tool) => tool.name).join('、')}
                  </small>
                )}
              </span>
            </div>
          )}

          <div className="form-actions">
            <button type="button" className="button subtle" disabled={busy} onClick={() => void test()}>
              {busy && <LoaderCircle size={14} className="spin" />}
              测试连接
            </button>
            <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>
              保存并连接
            </button>
          </div>
        </div>
      )}

      {message && !editor && (
        <div className={`form-message ${message.type}`}>
          {message.type === 'ok' ? <Check size={15} /> : <X size={15} />}
          {message.text}
        </div>
      )}
    </div>
  )
}
