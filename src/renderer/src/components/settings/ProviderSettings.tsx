import {
  Check,
  KeyRound,
  LoaderCircle,
  Plus,
  Star,
  Trash2,
  X
} from 'lucide-react'
import { useState } from 'react'
import type { ProviderDraft, ProviderProfile } from '@shared/contracts'
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from '@shared/defaults'
import { errorMessage } from '../../lib/format'

const emptyForm: ProviderDraft = {
  name: 'DeepSeek',
  baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
  model: DEFAULT_DEEPSEEK_MODEL,
  apiKey: '',
  isDefault: true
}

export function ProviderSettings({
  providers,
  onChanged
}: {
  providers: ProviderProfile[]
  onChanged: () => Promise<void>
}): React.JSX.Element {
  const [form, setForm] = useState<ProviderDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null)

  const edit = (provider: ProviderProfile): void => {
    setForm({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      model: provider.model,
      apiKey: '',
      isDefault: provider.isDefault
    })
    setMessage(null)
  }

  const save = async (): Promise<void> => {
    if (!form) return
    setBusy(true)
    setMessage(null)
    try {
      const saved = await window.hui.providers.save(form)
      if (form.isDefault && !saved.isDefault) await window.hui.providers.setDefault(saved.id)
      await onChanged()
      setForm(null)
      setMessage({ type: 'ok', text: '模型配置已保存' })
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const test = async (): Promise<void> => {
    if (!form) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await window.hui.providers.test(form)
      setMessage({ type: result.ok ? 'ok' : 'error', text: result.message })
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
          <h3>模型服务</h3>
          <p>支持 DeepSeek、OpenAI 及任意 OpenAI 兼容接口。密钥只会加密保存在本机。</p>
        </div>
        {!form && (
          <button
            type="button"
            className="button primary small"
            onClick={() => {
              setForm({ ...emptyForm })
              setMessage(null)
            }}
          >
            <Plus size={14} />
            添加配置
          </button>
        )}
      </div>

      {providers.length === 0 && !form && (
        <div className="empty-panel">
          <KeyRound size={24} />
          <strong>还没有模型配置</strong>
          <p>先接入 DeepSeek，之后随时可以添加其他服务。</p>
          <button
            type="button"
            className="button primary"
            onClick={() => setForm({ ...emptyForm })}
          >
            配置 DeepSeek
          </button>
        </div>
      )}

      <div className="provider-list">
        {providers.map((provider) => (
          <div className="provider-card" key={provider.id}>
            <div className="provider-icon">
              <span>{provider.name.slice(0, 1).toUpperCase()}</span>
            </div>
            <div className="provider-copy">
              <div>
                <strong>{provider.name}</strong>
                {provider.isDefault && (
                  <span className="badge">
                    <Star size={11} fill="currentColor" />
                    默认
                  </span>
                )}
              </div>
              <span>{provider.model}</span>
              <small>{provider.baseUrl}</small>
            </div>
            <div className="provider-actions">
              {!provider.isDefault && (
                <button
                  type="button"
                  className="button subtle small"
                  onClick={() => {
                    void window.hui.providers
                      .setDefault(provider.id)
                      .then(onChanged)
                      .catch((error: unknown) =>
                        setMessage({ type: 'error', text: errorMessage(error) })
                      )
                  }}
                >
                  设为默认
                </button>
              )}
              <button type="button" className="button subtle small" onClick={() => edit(provider)}>
                编辑
              </button>
              <button
                type="button"
                className="icon-button danger-icon"
                title="删除"
                onClick={() => {
                  if (!window.confirm(`确定删除“${provider.name}”配置吗？`)) return
                  void window.hui.providers
                    .remove(provider.id)
                    .then(onChanged)
                    .catch((error: unknown) =>
                      setMessage({ type: 'error', text: errorMessage(error) })
                    )
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {form && (
        <div className="form-card">
          <div className="form-card-title">
            <div>
              <h4>{form.id ? '编辑模型配置' : '添加模型配置'}</h4>
              <p>DeepSeek 默认使用 deepseek-chat，工具调用能力更稳定。</p>
            </div>
            <button type="button" className="icon-button" onClick={() => setForm(null)}>
              <X size={17} />
            </button>
          </div>
          <div className="form-grid two">
            <label>
              <span>配置名称</span>
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="例如 DeepSeek"
              />
            </label>
            <label>
              <span>模型名称</span>
              <input
                value={form.model}
                onChange={(event) => setForm({ ...form, model: event.target.value })}
                placeholder="deepseek-chat"
              />
            </label>
          </div>
          <label>
            <span>Base URL</span>
            <input
              value={form.baseUrl}
              onChange={(event) => setForm({ ...form, baseUrl: event.target.value })}
              placeholder="https://api.deepseek.com/v1"
            />
          </label>
          <label>
            <span>API Key</span>
            <input
              type="password"
              value={form.apiKey ?? ''}
              onChange={(event) => setForm({ ...form, apiKey: event.target.value })}
              placeholder={form.id ? '留空表示不修改现有密钥' : 'sk-...'}
              autoComplete="off"
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={form.isDefault ?? false}
              onChange={(event) => setForm({ ...form, isDefault: event.target.checked })}
            />
            <span>设为默认模型</span>
          </label>
          {message && (
            <div className={`form-message ${message.type}`}>
              {message.type === 'ok' ? <Check size={15} /> : <X size={15} />}
              {message.text}
            </div>
          )}
          <div className="form-actions">
            <button type="button" className="button subtle" disabled={busy} onClick={() => void test()}>
              {busy && <LoaderCircle size={14} className="spin" />}
              测试连接
            </button>
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void save()}
            >
              保存配置
            </button>
          </div>
        </div>
      )}

      {message && !form && (
        <div className={`form-message ${message.type}`}>
          {message.type === 'ok' ? <Check size={15} /> : <X size={15} />}
          {message.text}
        </div>
      )}
    </div>
  )
}
