import {
  Check,
  FolderOpen,
  LoaderCircle,
  PackagePlus,
  Power,
  Puzzle,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { PluginInfo, PluginStatus } from '@shared/contracts'
import { errorMessage } from '../../lib/format'

const statusText: Record<PluginStatus, string> = {
  disabled: '已停用',
  loading: '加载中',
  ready: '已加载',
  error: '加载失败'
}

function statusClass(status: PluginStatus): string {
  if (status === 'ready') return 'connected'
  return status
}

export function PluginSettings(): React.JSX.Element {
  const [plugins, setPlugins] = useState<PluginInfo[]>([])
  const [spec, setSpec] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(
    null
  )

  const load = async (): Promise<void> => {
    setLoading(true)
    try {
      setPlugins(await window.hui.plugins.list())
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const install = async (): Promise<void> => {
    if (!spec.trim()) return
    setBusy(true)
    setMessage(null)
    try {
      const installed = await window.hui.plugins.install(spec.trim())
      setSpec('')
      setMessage({ type: 'ok', text: `已安装 ${installed.name}` })
      await load()
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const installFromDirectory = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const installed = await window.hui.plugins.installFromDirectory()
      if (installed) {
        setMessage({ type: 'ok', text: `已安装 ${installed.name}` })
        await load()
      }
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const run = async (
    action: () => Promise<PluginInfo>,
    success: string
  ): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const plugin = await action()
      setMessage({ type: 'ok', text: `${success}：${plugin.name}` })
      await load()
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
          <h3>外部插件</h3>
          <p>
            安装 npm/Git 插件或本地文件夹。兼容 DeepSeek Harness 的工具与系统提示词插件。
          </p>
        </div>
        <button
          type="button"
          className="button subtle small"
          onClick={() => void window.hui.plugins.openFolder()}
        >
          <FolderOpen size={14} />
          打开插件目录
        </button>
      </div>

      <div className="form-card plugin-install-card">
        <div className="form-card-title">
          <div>
            <h4>安装插件</h4>
            <p>例如 dsh-global-prompt、@scope/plugin 或 GitHub 仓库地址。</p>
          </div>
        </div>
        <div className="plugin-install-row">
          <input
            value={spec}
            onChange={(event) => setSpec(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !busy) void install()
            }}
            placeholder="npm 包名 / Git 地址"
          />
          <button
            type="button"
            className="button primary"
            disabled={busy || !spec.trim()}
            onClick={() => void install()}
          >
            {busy ? <LoaderCircle size={14} className="spin" /> : <PackagePlus size={14} />}
            安装
          </button>
          <button
            type="button"
            className="button subtle"
            disabled={busy}
            onClick={() => void installFromDirectory()}
          >
            <FolderOpen size={14} />
            从文件夹
          </button>
        </div>
        <p className="plugin-warning">
          <ShieldAlert size={14} />
          插件以当前用户权限运行任意代码，可能读取文件、使用凭据或访问网络。只安装可信来源。
          DSH 兼容范围目前是 tools / systemPrompt；依赖完整 DSH UI 或会话运行时的插件会加载失败。
        </p>
      </div>

      <div className="settings-toolbar">
        <span>{plugins.length} 个插件</span>
        <button type="button" className="button subtle small" onClick={() => void load()}>
          {loading ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
          刷新状态
        </button>
      </div>

      {plugins.length === 0 && !loading && (
        <div className="empty-panel">
          <Puzzle size={24} />
          <strong>还没有安装插件</strong>
          <p>可以安装 DSH 工具插件，或选择包含 package.json 的本地插件文件夹。</p>
        </div>
      )}

      <div className="mcp-list">
        {plugins.map((plugin) => (
          <div className="mcp-card" key={plugin.id}>
            <div className={`status-dot ${statusClass(plugin.status)}`} />
            <div className="mcp-copy">
              <div>
                <strong>{plugin.name}</strong>
                <span className="badge">v{plugin.version}</span>
                {plugin.format === 'dsh' && <span className="badge dsh-badge">DSH</span>}
                <span className={`status-label ${statusClass(plugin.status)}`}>
                  {statusText[plugin.status]}
                </span>
              </div>
              <small>
                {plugin.packageName} · {plugin.source === 'registry' ? 'npm / Git' : '本地文件夹'}
              </small>
              {plugin.description && (
                <span className="plugin-description">{plugin.description}</span>
              )}
              <div className="plugin-stats">
                <span>{plugin.tools.length} 个工具</span>
                <span>{plugin.promptSections.length} 段提示词</span>
              </div>
              {plugin.lastError && <p className="error-text">{plugin.lastError}</p>}
              {(plugin.tools.length > 0 || plugin.promptSections.length > 0) && (
                <details className="mcp-tools">
                  <summary>查看能力</summary>
                  <div>
                    {plugin.tools.map((tool) => (
                      <span key={tool.name}>{tool.displayName}</span>
                    ))}
                    {plugin.promptSections.map((section) => (
                      <span key={`prompt-${section}`}>prompt: {section}</span>
                    ))}
                  </div>
                </details>
              )}
            </div>
            <div className="mcp-actions">
              <button
                type="button"
                className="button subtle small"
                title={plugin.enabled ? '停用' : '启用'}
                disabled={busy}
                onClick={() =>
                  void run(
                    () => window.hui.plugins.setEnabled(plugin.id, !plugin.enabled),
                    plugin.enabled ? '已停用' : '已启用'
                  )
                }
              >
                <Power size={14} />
              </button>
              <button
                type="button"
                className="button subtle small"
                title="重新加载"
                disabled={busy || !plugin.enabled}
                onClick={() => void run(() => window.hui.plugins.reload(plugin.id), '已重新加载')}
              >
                <RefreshCw size={14} />
              </button>
              <button
                type="button"
                className="icon-button danger-icon"
                title="删除"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`确定删除插件“${plugin.name}”吗？`)) return
                  setBusy(true)
                  void window.hui.plugins
                    .remove(plugin.id)
                    .then(load)
                    .catch((error: unknown) =>
                      setMessage({ type: 'error', text: errorMessage(error) })
                    )
                    .finally(() => setBusy(false))
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {message && (
        <div className={`form-message ${message.type}`}>
          {message.type === 'ok' ? <Check size={15} /> : <X size={15} />}
          {message.text}
        </div>
      )}
    </div>
  )
}
