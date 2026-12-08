import {
  Clapperboard,
  ExternalLink,
  Film,
  FolderOpen,
  Play,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  Square,
  Terminal
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  TrendlumeSettings,
  TrendlumeStatus,
  VideoServiceSettings,
  VideoServiceStatus
} from '@shared/contracts'
import { errorMessage } from '../../lib/format'

export function VideoSettings(): React.JSX.Element {
  const [settings, setSettings] = useState<VideoServiceSettings | null>(null)
  const [status, setStatus] = useState<VideoServiceStatus | null>(null)
  const [trendlume, setTrendlume] = useState<TrendlumeSettings | null>(null)
  const [trendlumeStatus, setTrendlumeStatus] =
    useState<TrendlumeStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    void Promise.all([
      window.hui.video.getSettings(),
      window.hui.video.status(),
      window.hui.trendlume.getSettings()
    ])
      .then(([nextSettings, nextStatus, nextTrendlume]) => {
        setSettings(nextSettings)
        setStatus(nextStatus)
        setTrendlume(nextTrendlume)
      })
      .catch((caught) => setError(errorMessage(caught)))
    return window.hui.video.onStatus(setStatus)
  }, [])

  const run = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await operation()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const chooseRoot = async (): Promise<void> => {
    const selected = await window.hui.workspace.choose()
    if (selected && settings) setSettings({ ...settings, projectRoot: selected })
  }

  const chooseRemotionRoot = async (): Promise<void> => {
    const selected = await window.hui.workspace.choose()
    if (selected && settings) setSettings({ ...settings, remotionProjectRoot: selected })
  }

  const chooseTrendlumeProject = async (): Promise<void> => {
    const selected = await window.hui.workspace.choose()
    if (selected && trendlume) {
      setTrendlume({ ...trendlume, projectRoot: selected })
    }
  }

  const chooseTrendlumeOutput = async (): Promise<void> => {
    const selected = await window.hui.workspace.choose()
    if (selected && trendlume) {
      setTrendlume({ ...trendlume, outputWorkspace: selected })
    }
  }

  const save = (): Promise<void> =>
    run(async () => {
      if (!settings) return
      const saved = await window.hui.video.saveSettings(settings)
      setSettings(saved)
      setStatus(await window.hui.video.status())
      setMessage('视频服务设置已保存')
    })

  const test = (): Promise<void> =>
    run(async () => {
      const result = await window.hui.video.test()
      setStatus(await window.hui.video.status())
      if (result.ok) setMessage(result.message)
      else setError(result.message)
    })

  const saveTrendlume = (): Promise<void> =>
    run(async () => {
      if (!trendlume) return
      const saved = await window.hui.trendlume.saveSettings(trendlume)
      setTrendlume(saved)
      setTrendlumeStatus(null)
      setMessage('Trendlume 设置已保存')
    })

  const testTrendlume = (): Promise<void> =>
    run(async () => {
      const result = await window.hui.trendlume.test()
      setTrendlumeStatus(result)
      if (result.ready) setMessage(result.message)
      else setError(result.message)
    })

  if (!settings || !trendlume) {
    return (
      <div className="settings-section">
        <div className="section-heading">
          <div>
            <h3>视频服务</h3>
            <p>{error || '正在读取视频服务设置...'}</p>
          </div>
        </div>
      </div>

    )
  }

  return (
    <div className="settings-section">
      <div className="section-heading">
        <div>
          <h3>Autovideo / CutAgent</h3>
          <p>
            HuiAgent 通过本机 Cut Bridge 调用 Autovideo。首次视频工具调用会自动启动服务；
            有任务时关闭主窗口只会隐藏到托盘，空闲后自动停止。
          </p>
        </div>
      </div>

      <div className="workspace-panel selected">
        <div className="workspace-icon">
          <FolderOpen size={26} />
        </div>
        <div className="workspace-copy">
          <strong>Autovideo 项目目录</strong>
          <code>{settings.projectRoot}</code>
        </div>
        <button type="button" className="button subtle small" disabled={busy} onClick={() => void chooseRoot()}>
          选择目录
        </button>
      </div>

      <div className="workspace-panel selected">
        <div className="workspace-icon"><FolderOpen size={26} /></div>
        <div className="workspace-copy">
          <strong>Remotion 工程目录</strong>
          <code>{settings.remotionProjectRoot || 'D:\\Projects\\MyAgent\\remotion-video'}</code>
          <small>使用入口：打开 CutAgent 对话，点击聊天框下方「口播画中画」，附上口播视频并发送。支持 1.25 倍速及右下角竖屏原片。</small>
        </div>
        <button type="button" className="button subtle small" disabled={busy} onClick={() => void chooseRemotionRoot()}>
          选择目录
        </button>
      </div>

      <div className="form-grid">
        <label>
          <span>服务地址</span>
          <input
            value={settings.baseUrl}
            onChange={(event) =>
              setSettings({ ...settings, baseUrl: event.target.value })
            }
            placeholder="http://127.0.0.1:3000"
          />
        </label>
        <label>
          <span>空闲停止（分钟）</span>
          <input
            type="number"
            min={1}
            max={240}
            value={settings.idleStopMinutes}
            onChange={(event) =>
              setSettings({
                ...settings,
                idleStopMinutes: Number(event.target.value)
              })
            }
          />
        </label>
        <label>
          <span>启动方式</span>
          <select
            value={settings.startMode}
            onChange={(event) =>
              setSettings({
                ...settings,
                startMode: event.target.value as VideoServiceSettings['startMode']
              })
            }
          >
            <option value="electron-node">优先 Electron 内置 Node</option>
            <option value="system-node">系统 Node</option>
          </select>
        </label>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={settings.autoStart}
            onChange={(event) =>
              setSettings({ ...settings, autoStart: event.target.checked })
            }
          />
          <span>首次视频调用时自动启动</span>
        </label>
      </div>

      <div className="security-note">
        <Film size={18} />
        <div>
          <strong>服务状态：{statusLabel(status)}</strong>
          <p>
            {status?.lastError ||
              (status?.ready
                ? 'Cut Bridge 与队列均已就绪。'
                : '启动后会自动检查 /health 与 /ready。')}
          </p>
          {status?.logPath && <code>{status.logPath}</code>}
        </div>
      </div>

      <div className="settings-actions">
        <button type="button" className="button primary small" disabled={busy} onClick={() => void save()}>
          <Save size={14} />
          保存设置
        </button>
        <button type="button" className="button subtle small" disabled={busy} onClick={() => void test()}>
          <RefreshCw size={14} />
          测试连接
        </button>
        <button
          type="button"
          className="button subtle small"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await window.hui.video.start()
              setStatus(await window.hui.video.status())
            })
          }
        >
          <Play size={14} />
          启动服务
        </button>
        <button
          type="button"
          className="button subtle small"
          disabled={busy || (status?.activeJobs ?? 0) > 0}
          onClick={() =>
            void run(async () => {
              await window.hui.video.stop()
              setStatus(await window.hui.video.status())
            })
          }
        >
          <Square size={14} />
          停止服务
        </button>
        <button
          type="button"
          className="button subtle small"
          disabled={busy}
          onClick={() => void window.hui.video.openLogs()}
        >
          <Terminal size={14} />
          打开日志
        </button>
      </div>

      {message && <div className="form-message">{message}</div>}
      {error && <div className="form-message error">{error}</div>}

      <div className="section-divider" />

      <div className="section-heading">
        <div>
          <h3>Trendlume / VideoCreatorAgent</h3>
          <p>
            VideoCreatorAgent 通过本机 Trendlume API 从主题生成视频。Trendlume
            没有登录鉴权，因此只允许连接回环地址；首版不自动发布。LLM Provider、
            Tavily 和图像/视频/配音 Provider 都在 Trendlume 的“设置”页配置；
            每个任务可在 Trendlume 新建任务弹窗或任务页单独选择引擎、音色和工作流。
          </p>
        </div>
      </div>

      <div className="workspace-panel selected">
        <div className="workspace-icon">
          <Clapperboard size={26} />
        </div>
        <div className="workspace-copy">
          <strong>Trendlume 项目目录</strong>
          <code>{trendlume.projectRoot || '未设置（仅连接 API）'}</code>
        </div>
        <button
          type="button"
          className="button subtle small"
          disabled={busy}
          onClick={() => void chooseTrendlumeProject()}
        >
          选择目录
        </button>
      </div>

      <div className="workspace-panel selected">
        <div className="workspace-icon">
          <FolderOpen size={26} />
        </div>
        <div className="workspace-copy">
          <strong>视频输出工作区</strong>
          <code>{trendlume.outputWorkspace}</code>
        </div>
        <button
          type="button"
          className="button subtle small"
          disabled={busy}
          onClick={() => void chooseTrendlumeOutput()}
        >
          选择目录
        </button>
      </div>

      <div className="form-grid">
        <label>
          <span>API 地址</span>
          <input
            value={trendlume.baseUrl}
            onChange={(event) =>
              setTrendlume({ ...trendlume, baseUrl: event.target.value })
            }
            placeholder="http://127.0.0.1:8000"
          />
        </label>
        <label>
          <span>工作台地址</span>
          <input
            value={trendlume.uiUrl}
            onChange={(event) =>
              setTrendlume({ ...trendlume, uiUrl: event.target.value })
            }
            placeholder="http://127.0.0.1:3001"
          />
        </label>
        <label>
          <span>请求超时（毫秒）</span>
          <input
            type="number"
            min={5000}
            max={300000}
            step={1000}
            value={trendlume.requestTimeoutMs}
            onChange={(event) =>
              setTrendlume({
                ...trendlume,
                requestTimeoutMs: Number(event.target.value)
              })
            }
          />
        </label>
      </div>

      <div className="security-note">
        <ShieldCheck size={18} />
        <div>
          <strong>
            {trendlumeStatus
              ? trendlumeStatus.ready
                ? `连接正常 · ${trendlumeStatus.app ?? 'Trendlume'} ${trendlumeStatus.version ?? ''}`
                : '连接失败'
              : '仅允许 localhost、127.0.0.1 或 ::1'}
          </strong>
          <p>
            技术检查（ffprobe + 关键帧）和内容合规检查均通过后，
            VideoCreatorAgent 才能导出成片。
          </p>
        </div>
      </div>

      <div className="settings-actions">
        <button
          type="button"
          className="button primary small"
          disabled={busy}
          onClick={() => void saveTrendlume()}
        >
          <Save size={14} />
          保存 Trendlume 设置
        </button>
        <button
          type="button"
          className="button subtle small"
          disabled={busy}
          onClick={() => void testTrendlume()}
        >
          <RefreshCw size={14} />
          测试连接
        </button>
        <button
          type="button"
          className="button subtle small"
          disabled={busy}
          onClick={() => void window.hui.trendlume.openOutput()}
        >
          <FolderOpen size={14} />
          打开输出目录
        </button>
        <button
          type="button"
          className="button subtle small"
          disabled={busy}
          onClick={() =>
            void window.hui.app.openExternal(trendlumeSettingsUrl(trendlume.uiUrl))
          }
        >
          <Settings2 size={14} />
          打开 Trendlume 设置
        </button>
        <button
          type="button"
          className="button subtle small"
          disabled={busy}
          onClick={() => void window.hui.app.openExternal(trendlume.uiUrl)}
        >
          <ExternalLink size={14} />
          打开 Trendlume 工作台
        </button>
      </div>
    </div>
  )
}

function trendlumeSettingsUrl(uiUrl: string): string {
  try {
    const url = new URL(uiUrl)
    const path = url.pathname.replace(/\/+$/, '')
    url.pathname = path.endsWith('/settings') ? path : `${path}/settings`
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    return uiUrl
  }
}

function statusLabel(status: VideoServiceStatus | null): string {
  if (!status) return '未知'
  if (status.phase === 'running') {
    return status.ready ? '运行中且已就绪' : '运行中（未就绪）'
  }
  if (status.phase === 'starting') return '启动中'
  if (status.phase === 'stopping') return '停止中'
  if (status.phase === 'error') return '启动失败'
  return '已停止'
}
