import { Check, RotateCcw, Save } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AgentSettings as AgentSettingsType } from '@shared/contracts'
import { DEFAULT_SYSTEM_PROMPT } from '@shared/defaults'
import { errorMessage } from '../../lib/format'

export function AgentSettings({
  settings,
  onSettings
}: {
  settings: AgentSettingsType
  onSettings: (settings: AgentSettingsType) => void
}): React.JSX.Element {
  const [prompt, setPrompt] = useState(settings.systemPrompt)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => setPrompt(settings.systemPrompt), [settings.systemPrompt])

  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const updated = await window.hui.settings.update({
        ...settings,
        systemPrompt: prompt
      })
      onSettings(updated)
      setSaved(true)
      window.setTimeout(() => setSaved(false), 1_800)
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
          <h3>智能体行为</h3>
          <p>系统提示词决定 HuiAgent 的身份、语言风格和工具使用原则。</p>
        </div>
        <button
          type="button"
          className="button subtle small"
          onClick={() => setPrompt(DEFAULT_SYSTEM_PROMPT)}
        >
          <RotateCcw size={14} />
          恢复默认
        </button>
      </div>

      <label className="prompt-editor">
        <span>系统提示词</span>
        <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={15} />
        <small>{prompt.length} 字符</small>
      </label>

      <div className="info-grid">
        <div>
          <strong>自动摘要</strong>
          <span>超过 20 条未摘要消息后自动压缩，保留最近 12 条原文。</span>
        </div>
        <div>
          <strong>长期记忆</strong>
          <span>只在相关时注入，最多 8 条、2,000 字符。</span>
        </div>
      </div>

      {error && <div className="form-message error">{error}</div>}
      <div className="form-actions end">
        <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>
          {saved ? <Check size={15} /> : <Save size={15} />}
          {saved ? '已保存' : '保存设置'}
        </button>
      </div>
    </div>
  )
}
