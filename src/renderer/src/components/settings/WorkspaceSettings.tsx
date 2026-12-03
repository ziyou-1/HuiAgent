import { FolderOpen, FolderX, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import type { AgentSettings } from '@shared/contracts'
import { errorMessage } from '../../lib/format'

export function WorkspaceSettings({
  settings,
  onSettings
}: {
  settings: AgentSettings
  onSettings: (settings: AgentSettings) => void
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const choose = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const path = await window.hui.workspace.select()
      if (path) onSettings({ ...settings, workspacePath: path })
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const clear = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const updated = await window.hui.settings.update({ ...settings, workspacePath: null })
      onSettings(updated)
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
          <h3>默认文件夹</h3>
          <p>
            新会话默认在此文件夹中创建；你也可以在侧栏为其他项目新建文件夹。
            HuiAgent 只能读取、写入或执行你明确选择目录内的内容。
          </p>
        </div>
      </div>

      <div className={`workspace-panel ${settings.workspacePath ? 'selected' : ''}`}>
        <div className="workspace-icon">
          <FolderOpen size={28} />
        </div>
        <div className="workspace-copy">
          <strong>{settings.workspacePath ? '默认工作区' : '尚未选择工作区'}</strong>
          <code>{settings.workspacePath ?? '本地文件和命令工具将保持禁用'}</code>
        </div>
        <button type="button" className="button primary small" disabled={busy} onClick={() => void choose()}>
          选择目录
        </button>
        {settings.workspacePath && (
          <button
            type="button"
            className="button subtle small"
            disabled={busy}
            onClick={() => void clear()}
          >
            <FolderX size={14} />
            移除
          </button>
        )}
      </div>

      <div className="security-note">
        <ShieldCheck size={18} />
        <div>
          <strong>路径隔离已启用</strong>
          <p>
            所有文件路径都会解析为真实路径，并阻止 <code>..</code>、绝对路径越界和符号链接逃逸。
            命令默认超时 120 秒，输出最多保留 50 KB。
          </p>
        </div>
      </div>

      {error && <div className="form-message error">{error}</div>}
    </div>
  )
}
