import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Download,
  FolderOpen,
  Globe2,
  Image,
  LoaderCircle,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  Wrench
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  CapabilityPackInfo,
  ImageGenerationSettings,
  LspServerInfo,
  SearchSettings,
  TerminalSessionInfo,
  WebSearchProvider,
  WebSearchResult
} from '@shared/contracts'
import { errorMessage } from '../../lib/format'

const providers: Array<{ id: WebSearchProvider; label: string }> = [
  { id: 'duckduckgo', label: 'DuckDuckGo（免密兜底）' },
  { id: 'searxng', label: 'SearXNG' },
  { id: 'brave', label: 'Brave Search' },
  { id: 'tavily', label: 'Tavily' }
]

function statusLabel(pack: CapabilityPackInfo): string {
  if (pack.status === 'bundled') return '内置'
  if (pack.status === 'installing') return '安装中'
  if (pack.status === 'ready') return '已安装'
  if (pack.status === 'error') return '需要修复'
  return '未安装'
}

export function CapabilityRuntimeSettings(): React.JSX.Element {
  const [packs, setPacks] = useState<CapabilityPackInfo[]>([])
  const [lsp, setLsp] = useState<LspServerInfo[]>([])
  const [terminals, setTerminals] = useState<TerminalSessionInfo[]>([])
  const [search, setSearch] = useState<SearchSettings | null>(null)
  const [image, setImage] = useState<ImageGenerationSettings | null>(null)
  const [searchDraft, setSearchDraft] = useState({
    provider: 'duckduckgo' as WebSearchProvider,
    searxngUrl: '',
    braveApiKey: '',
    tavilyApiKey: '',
    allowPrivateNetwork: false
  })
  const [imageDraft, setImageDraft] = useState({
    baseUrl: '',
    model: '',
    defaultSize: '1024x1024',
    apiKey: ''
  })
  const [terminalOutput, setTerminalOutput] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(
    null
  )
  const [searchResults, setSearchResults] = useState<WebSearchResult[]>([])

  const load = async (): Promise<void> => {
    setLoading(true)
    try {
      const [nextPacks, nextLsp, nextTerminals, nextSearch, nextImage] =
        await Promise.all([
          window.hui.capabilities.list(),
          window.hui.lsp.list(),
          window.hui.terminals.list(),
          window.hui.web.getSettings(),
          window.hui.images.getSettings()
        ])
      setPacks(nextPacks)
      setLsp(nextLsp)
      setTerminals(nextTerminals)
      setSearch(nextSearch)
      setImage(nextImage)
      setSearchDraft((current) => ({
        ...current,
        provider: nextSearch.provider,
        searxngUrl: nextSearch.searxngUrl,
        allowPrivateNetwork: nextSearch.allowPrivateNetwork
      }))
      setImageDraft((current) => ({
        ...current,
        baseUrl: nextImage.baseUrl,
        model: nextImage.model,
        defaultSize: nextImage.defaultSize
      }))
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const runPack = async (id: string, repair = false): Promise<void> => {
    setBusy(id)
    setMessage(null)
    try {
      if (repair) await window.hui.capabilities.repair(id)
      else await window.hui.capabilities.install(id)
      setMessage({ type: 'ok', text: '能力运行时已就绪' })
      await load()
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy('')
    }
  }

  const saveSearch = async (): Promise<void> => {
    setBusy('search-save')
    try {
      const saved = await window.hui.web.saveSettings(searchDraft)
      setSearch(saved)
      setSearchDraft((current) => ({
        ...current,
        braveApiKey: '',
        tavilyApiKey: ''
      }))
      setMessage({ type: 'ok', text: '联网设置已保存' })
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy('')
    }
  }

  const testSearch = async (): Promise<void> => {
    setBusy('search-test')
    try {
      const result = await window.hui.web.test()
      setSearchResults(result.results)
      setMessage({
        type: result.ok ? 'ok' : 'error',
        text: result.message
      })
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy('')
    }
  }

  const saveImage = async (): Promise<void> => {
    setBusy('image-save')
    try {
      const saved = await window.hui.images.saveSettings(imageDraft)
      setImage(saved)
      setImageDraft((current) => ({ ...current, apiKey: '' }))
      setMessage({ type: 'ok', text: '图像接口设置已保存' })
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy('')
    }
  }

  const testImage = async (): Promise<void> => {
    setBusy('image-test')
    try {
      const result = await window.hui.images.test()
      setMessage({ type: result.ok ? 'ok' : 'error', text: result.message })
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy('')
    }
  }

  const showTerminal = async (id: string): Promise<void> => {
    try {
      const output = await window.hui.terminals.output(id, 0)
      setTerminalOutput((current) => ({ ...current, [id]: output.output }))
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    }
  }

  return (
    <div className="capability-runtime">
      <div className="section-heading capability-runtime-heading">
        <div>
          <h3>扩展能力运行时</h3>
          <p>
            安装、修复并配置浏览器之外的扩展能力。运行时统一位于
            D:\HuiAgent\Runtimes，模型无法自行安装。
          </p>
        </div>
        <div className="capability-heading-actions">
          <button
            type="button"
            className="button subtle small"
            onClick={() => void window.hui.capabilities.openFolder()}
          >
            <FolderOpen size={14} />
            打开目录
          </button>
          <button type="button" className="button subtle small" onClick={() => void load()}>
            {loading ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
            刷新
          </button>
        </div>
      </div>

      {message && <div className={`form-message ${message.type}`}>{message.text}</div>}

      <section className="capability-config-block">
        <h4>
          <Terminal size={15} /> 运行时包
        </h4>
        <div className="runtime-pack-list">
          {packs.map((pack) => (
            <article className="runtime-pack-card" key={pack.id}>
              <div className={`run-status ${pack.status}`} />
              <div className="runtime-pack-copy">
                <strong>{pack.name}</strong>
                <span>{pack.description}</span>
                <small>依赖：{pack.requirements.join('、') || '无'}</small>
                {pack.lastError && <p className="error-text">{pack.lastError}</p>}
              </div>
              <div className="runtime-pack-actions">
                <span className={`capability-state ${pack.status === 'error' ? 'partial' : 'builtin'}`}>
                  {statusLabel(pack)}
                </span>
                {pack.kind === 'runtime' && (
                  <>
                    {(!pack.installed || pack.status === 'error') && (
                      <button
                        type="button"
                        className="button primary small"
                        disabled={Boolean(busy) || pack.status === 'installing'}
                        aria-busy={pack.status === 'installing'}
                        onClick={() => void runPack(pack.id, pack.status === 'error')}
                      >
                        {busy === pack.id || pack.status === 'installing' ? (
                          <LoaderCircle size={13} className="spin" />
                        ) : pack.status === 'error' ? (
                          <Wrench size={13} />
                        ) : (
                          <Download size={13} />
                        )}
                        {pack.status === 'installing'
                          ? '安装中'
                          : pack.status === 'error'
                            ? '修复'
                            : '安装'}
                      </button>
                    )}
                    {pack.installed && (
                      <button
                        type="button"
                        className="icon-button danger-icon"
                        title="卸载"
                        disabled={Boolean(busy)}
                        onClick={() => {
                          if (!window.confirm(`确定卸载“${pack.name}”吗？`)) return
                          setBusy(pack.id)
                          void window.hui.capabilities
                            .remove(pack.id)
                            .then(load)
                            .catch((error: unknown) =>
                              setMessage({ type: 'error', text: errorMessage(error) })
                            )
                            .finally(() => setBusy(''))
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="capability-config-block">
        <h4>
          <Globe2 size={15} /> 网页搜索
        </h4>
        <div className="form-card capability-inline-form">
          <div className="form-grid two">
            <label>
              <span>搜索供应商</span>
              <select
                value={searchDraft.provider}
                onChange={(event) =>
                  setSearchDraft((current) => ({
                    ...current,
                    provider: event.target.value as WebSearchProvider
                  }))
                }
              >
                {providers.map((provider) => (
                  <option value={provider.id} key={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>SearXNG 地址</span>
              <input
                value={searchDraft.searxngUrl}
                placeholder="http://127.0.0.1:8080"
                onChange={(event) =>
                  setSearchDraft((current) => ({
                    ...current,
                    searxngUrl: event.target.value
                  }))
                }
              />
            </label>
            <label>
              <span>Brave API Key {search?.hasBraveKey ? '（已配置）' : ''}</span>
              <input
                type="password"
                value={searchDraft.braveApiKey}
                placeholder="留空保留原密钥"
                onChange={(event) =>
                  setSearchDraft((current) => ({
                    ...current,
                    braveApiKey: event.target.value
                  }))
                }
              />
            </label>
            <label>
              <span>Tavily API Key {search?.hasTavilyKey ? '（已配置）' : ''}</span>
              <input
                type="password"
                value={searchDraft.tavilyApiKey}
                placeholder="留空保留原密钥"
                onChange={(event) =>
                  setSearchDraft((current) => ({
                    ...current,
                    tavilyApiKey: event.target.value
                  }))
                }
              />
            </label>
          </div>
          <label className="check-row">
            <input
              type="checkbox"
              checked={searchDraft.allowPrivateNetwork}
              onChange={(event) =>
                setSearchDraft((current) => ({
                  ...current,
                  allowPrivateNetwork: event.target.checked
                }))
              }
            />
            <span>允许 web_fetch / 浏览器访问本机与内网地址</span>
          </label>
          <div className="form-actions">
            <button
              type="button"
              className="button subtle small"
              disabled={Boolean(busy)}
              onClick={() => void testSearch()}
            >
              {busy === 'search-test' && <LoaderCircle size={13} className="spin" />}
              测试搜索
            </button>
            <button
              type="button"
              className="button primary small"
              disabled={Boolean(busy)}
              onClick={() => void saveSearch()}
            >
              保存联网设置
            </button>
          </div>
          {searchResults.length > 0 && (
            <div className="runtime-result-list">
              {searchResults.map((result) => (
                <a href={result.url} target="_blank" rel="noreferrer" key={result.url}>
                  <strong>{result.title}</strong>
                  <span>{result.snippet}</span>
                </a>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="capability-config-block">
        <h4>
          <Image size={15} /> 图像生成
        </h4>
        <div className="form-card capability-inline-form">
          <div className="form-grid two">
            <label>
              <span>OpenAI 兼容 Base URL</span>
              <input
                value={imageDraft.baseUrl}
                onChange={(event) =>
                  setImageDraft((current) => ({
                    ...current,
                    baseUrl: event.target.value
                  }))
                }
              />
            </label>
            <label>
              <span>图像模型</span>
              <input
                value={imageDraft.model}
                onChange={(event) =>
                  setImageDraft((current) => ({
                    ...current,
                    model: event.target.value
                  }))
                }
              />
            </label>
            <label>
              <span>默认尺寸</span>
              <input
                value={imageDraft.defaultSize}
                onChange={(event) =>
                  setImageDraft((current) => ({
                    ...current,
                    defaultSize: event.target.value
                  }))
                }
              />
            </label>
            <label>
              <span>API Key {image?.apiKeyConfigured ? '（已配置）' : ''}</span>
              <input
                type="password"
                value={imageDraft.apiKey}
                placeholder="留空保留原密钥"
                onChange={(event) =>
                  setImageDraft((current) => ({
                    ...current,
                    apiKey: event.target.value
                  }))
                }
              />
            </label>
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="button subtle small"
              disabled={Boolean(busy)}
              onClick={() => void testImage()}
            >
              {busy === 'image-test' && <LoaderCircle size={13} className="spin" />}
              测试接口
            </button>
            <button
              type="button"
              className="button primary small"
              disabled={Boolean(busy)}
              onClick={() => void saveImage()}
            >
              保存图像设置
            </button>
          </div>
          <div className="form-note">
            generate_image 会产生网络请求和接口费用，每次调用仍需按会话权限审批。
          </div>
        </div>
      </section>

      <section className="capability-config-block">
        <h4>
          <Code2 size={15} /> 语言服务器
        </h4>
        <div className="runtime-pack-list">
          {lsp.map((server) => (
            <article className="runtime-pack-card" key={server.id}>
              <div className={`run-status ${server.enabled ? 'ready' : 'disabled'}`} />
              <div className="runtime-pack-copy">
                <strong>{server.name}</strong>
                <span>{server.extensions.join('、')}</span>
                <small>{server.command || '未安装'}</small>
              </div>
              <div className="runtime-pack-actions">
                <button
                  type="button"
                  className="button subtle small"
                  onClick={() => {
                    void window.hui.lsp
                      .setEnabled(server.id, !server.enabled)
                      .then(load)
                      .catch((error: unknown) =>
                        setMessage({ type: 'error', text: errorMessage(error) })
                      )
                  }}
                >
                  {server.enabled ? '停用' : '启用'}
                </button>
                <button
                  type="button"
                  className="button subtle small"
                  onClick={() => {
                    void window.hui.lsp
                      .restart(server.id)
                      .then(load)
                      .catch((error: unknown) =>
                        setMessage({ type: 'error', text: errorMessage(error) })
                      )
                  }}
                >
                  重启
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="capability-config-block">
        <h4>
          <Terminal size={15} /> 终端与后台任务
        </h4>
        {terminals.length === 0 ? (
          <div className="empty-panel compact">
            <Terminal size={22} />
            <strong>当前没有运行中的终端</strong>
            <p>模型调用 terminal_open 或 job_start 后，任务会显示在这里。</p>
          </div>
        ) : (
          <div className="runtime-pack-list">
            {terminals.map((item) => (
              <article className="runtime-pack-card terminal-runtime-card" key={item.id}>
                <div className={`run-status ${item.status === 'running' ? 'ready' : 'error'}`} />
                <div className="runtime-pack-copy">
                  <strong>{item.name}</strong>
                  <span>
                    {item.mode.toUpperCase()} · {item.status} · PID {item.pid || '-'}
                  </span>
                  <small>{item.cwd}</small>
                  {terminalOutput[item.id] && <pre>{terminalOutput[item.id]}</pre>}
                </div>
                <div className="runtime-pack-actions">
                  <button
                    type="button"
                    className="button subtle small"
                    onClick={() => void showTerminal(item.id)}
                  >
                    查看输出
                  </button>
                  {item.status === 'running' && (
                    <button
                      type="button"
                      className="button subtle small"
                      onClick={() => {
                        void window.hui.terminals
                          .terminate(item.id)
                          .then(load)
                          .catch((error: unknown) =>
                            setMessage({ type: 'error', text: errorMessage(error) })
                          )
                      }}
                    >
                      <Square size={12} /> 终止
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <div className="capability-runtime-foot">
        <CheckCircle2 size={14} />
        <span>浏览器使用 HuiAgent 专属 Edge 配置；任务在应用退出时终止，日志保留。</span>
        <AlertTriangle size={14} />
        <span>Office 高保真渲染需要本机安装 LibreOffice。</span>
      </div>
    </div>
  )
}
