import { Check, RefreshCw, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type {
  TrendlumeGenerationCatalog,
  TrendlumeGenerationProfile,
  TrendlumeProviderOption,
  TrendlumeVoiceOption
} from '@shared/contracts'
import {
  createDefaultTrendlumeGenerationProfile,
  TRENDLUME_STYLE_PRESETS
} from '@shared/contracts'
import { errorMessage } from '../lib/format'

const contentModeLabels: Record<
  TrendlumeGenerationProfile['contentMode'],
  string
> = {
  generated_image: '智能生成图片',
  generated_video: '智能生成视频',
  online_asset: '素材库视频'
}

const aspectRatioLabels: Record<
  TrendlumeGenerationProfile['aspectRatio'],
  string
> = {
  '9:16': '竖屏 9:16',
  '16:9': '横屏 16:9',
  '1:1': '方形 1:1'
}

type ProviderKey =
  | 'llmProviderId'
  | 'searchProviderId'
  | 'ttsProviderId'
  | 'imageProviderId'
  | 'videoProviderId'
  | 'materialProviderId'

function splitKeywords(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,，、\n]+/)
        .map((item) => item.trim().slice(0, 40))
        .filter(Boolean)
    )
  ].slice(0, 20)
}

export function TrendlumeProfileEditor({
  value,
  onChange,
  disabled = false,
  description = '仅作用于当前对话；之后创建的新任务会应用这些值，已创建任务可在 Trendlume 任务页单独修改。'
}: {
  value: TrendlumeGenerationProfile | null
  onChange: (value: TrendlumeGenerationProfile) => void
  disabled?: boolean
  description?: string
}): React.JSX.Element {
  const current = value ?? createDefaultTrendlumeGenerationProfile()
  const keywordText = current.subtitleHighlightKeywords.join('，')
  const [keywordDraft, setKeywordDraft] = useState(keywordText)
  const [catalog, setCatalog] = useState<TrendlumeGenerationCatalog | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState('')
  const [voices, setVoices] = useState<TrendlumeVoiceOption[]>([])
  const [voicesLoading, setVoicesLoading] = useState(false)
  const [voicesError, setVoicesError] = useState('')

  const loadCatalog = useCallback(async (): Promise<void> => {
    setCatalogLoading(true)
    setCatalogError('')
    try {
      setCatalog(await window.hui.trendlume.getGenerationCatalog())
    } catch (error) {
      setCatalogError(errorMessage(error))
    } finally {
      setCatalogLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadCatalog()
  }, [loadCatalog])

  useEffect(() => {
    if (!catalog || value) return
    onChange(catalog.defaults)
  }, [catalog, onChange, value])

  useEffect(() => {
    setKeywordDraft(keywordText)
  }, [keywordText])

  useEffect(() => {
    const providerId = current.ttsProviderId
    if (!providerId) {
      setVoices([])
      setVoicesError('')
      return
    }
    let cancelled = false
    setVoicesLoading(true)
    setVoicesError('')
    void window.hui.trendlume
      .listVoices(providerId)
      .then((next) => {
        if (!cancelled) setVoices(next)
      })
      .catch((error) => {
        if (!cancelled) {
          setVoices([])
          setVoicesError(errorMessage(error))
        }
      })
      .finally(() => {
        if (!cancelled) setVoicesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [current.ttsProviderId])

  const update = (patch: Partial<TrendlumeGenerationProfile>): void => {
    onChange({ ...current, ...patch })
  }

  const providersFor = (type: string): TrendlumeProviderOption[] =>
    catalog?.providers.filter(
      (provider) => provider.enabled && provider.providerType === type
    ) ?? []

  const changeProvider = (key: ProviderKey, providerId: string): void => {
    const provider = catalog?.providers.find((item) => item.id === providerId)
    if (key === 'ttsProviderId') {
      update({
        ttsProviderId: providerId,
        voiceId: provider?.defaultVoice ?? ''
      })
      return
    }
    if (key === 'imageProviderId') {
      update({
        imageProviderId: providerId,
        imageWorkflowId:
          provider?.providerName === 'comfyui'
            ? (provider.defaultWorkflow ?? '')
            : ''
      })
      return
    }
    if (key === 'videoProviderId') {
      update({
        videoProviderId: providerId,
        videoWorkflowId:
          provider?.providerName === 'comfyui'
            ? (provider.defaultWorkflow ?? '')
            : ''
      })
      return
    }
    update({ [key]: providerId })
  }

  const ttsProvider = catalog?.providers.find(
    (provider) => provider.id === current.ttsProviderId
  )
  const imageProvider = catalog?.providers.find(
    (provider) => provider.id === current.imageProviderId
  )
  const videoProvider = catalog?.providers.find(
    (provider) => provider.id === current.videoProviderId
  )
  const showImageWorkflow =
    imageProvider?.providerName === 'comfyui' &&
    current.contentMode === 'generated_image'
  const showVideoWorkflow =
    videoProvider?.providerName === 'comfyui' &&
    current.contentMode === 'generated_video'
  const imageWorkflows =
    catalog?.workflows.filter((workflow) => workflow.type === 'image') ?? []
  const videoWorkflows =
    catalog?.workflows.filter((workflow) => workflow.type === 'video') ?? []

  return (
    <div className={`video-profile-editor ${disabled ? 'disabled' : ''}`}>
      <div className="video-profile-heading">
        <div>
          <strong>对话制作配置</strong>
          <span>{description}</span>
        </div>
        <div className="trendlume-profile-actions">
          <button
            type="button"
            className="button subtle small"
            disabled={disabled || catalogLoading}
            onClick={() => void loadCatalog()}
          >
            <RefreshCw
              size={13}
              className={catalogLoading ? 'spin' : undefined}
            />
            刷新引擎
          </button>
          <button
            type="button"
            className="button subtle small"
            disabled={disabled || !catalog}
            onClick={() => {
              if (catalog) onChange(catalog.defaults)
            }}
          >
            <RotateCcw size={13} />
            恢复系统默认
          </button>
        </div>
      </div>

      {catalogError && (
        <div className="form-message error">
          Trendlume 生成目录读取失败：{catalogError}
        </div>
      )}
      {catalog?.warnings.map((warning) => (
        <div className="form-message" key={warning}>
          {warning}
        </div>
      ))}

      <div className="video-profile-grid">
        <label>
          <span>画幅</span>
          <select
            value={current.aspectRatio}
            disabled={disabled}
            onChange={(event) =>
              update({
                aspectRatio: event.target
                  .value as TrendlumeGenerationProfile['aspectRatio']
              })
            }
          >
            {Object.entries(aspectRatioLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>画面来源</span>
          <select
            value={current.contentMode}
            disabled={disabled}
            onChange={(event) =>
              update({
                contentMode: event.target
                  .value as TrendlumeGenerationProfile['contentMode']
              })
            }
          >
            {Object.entries(contentModeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="video-profile-style-section">
        <div className="video-profile-section-head">
          <strong>画面视觉风格</strong>
          <span>
            {current.stylePreset ? '已自定义' : '未指定时使用项目默认'}
          </span>
        </div>
        <div className="video-profile-style-grid">
          {TRENDLUME_STYLE_PRESETS.map((preset) => (
            <button
              key={preset.value}
              type="button"
              className={`video-style-option ${
                current.stylePreset === preset.value ? 'active' : ''
              }`}
              disabled={disabled}
              aria-pressed={current.stylePreset === preset.value}
              onClick={() =>
                update({
                  stylePreset: preset.value,
                  promptPrefix:
                    preset.value === 'custom' ? current.promptPrefix : ''
                })
              }
            >
              <span className="video-style-option-title">
                <strong>{preset.label}</strong>
                {current.stylePreset === preset.value && <Check size={12} />}
              </span>
              <small>{preset.description}</small>
            </button>
          ))}
        </div>
        {current.stylePreset && (
          <button
            type="button"
            className="video-style-reset"
            disabled={disabled}
            onClick={() => update({ stylePreset: '', promptPrefix: '' })}
          >
            恢复项目默认风格
          </button>
        )}
        {current.stylePreset === 'custom' && (
          <label className="video-profile-custom-style">
            <span>自定义风格提示词</span>
            <input
              value={current.promptPrefix}
              maxLength={500}
              disabled={disabled}
              placeholder="例如：赛博朋克霓虹夜景、新海诚唯美光影、复古工笔画"
              onChange={(event) =>
                update({ promptPrefix: event.target.value })
              }
            />
            <small>
              会作为 prompt_prefix 写入新任务，只影响之后创建的视频。
            </small>
          </label>
        )}
      </div>

      <div className="video-profile-grid">
        <ProviderField
          label="脚本生成引擎"
          value={current.llmProviderId}
          providers={providersFor('llm')}
          disabled={disabled}
          onChange={(providerId) =>
            changeProvider('llmProviderId', providerId)
          }
        />
        <ProviderField
          label="联网检索引擎"
          value={current.searchProviderId}
          providers={providersFor('search')}
          disabled={disabled}
          onChange={(providerId) =>
            changeProvider('searchProviderId', providerId)
          }
        />
        <ProviderField
          label="配音引擎"
          value={current.ttsProviderId}
          providers={providersFor('tts')}
          disabled={disabled}
          onChange={(providerId) =>
            changeProvider('ttsProviderId', providerId)
          }
        />
        <label className="video-profile-voice">
          <span>
            音色
            <button
              type="button"
              className="video-profile-refresh"
              disabled={disabled || !current.ttsProviderId || voicesLoading}
              title="刷新当前配音引擎的音色"
              onClick={() => {
                if (!current.ttsProviderId) return
                setVoicesLoading(true)
                setVoicesError('')
                void window.hui.trendlume
                  .listVoices(current.ttsProviderId)
                  .then(setVoices)
                  .catch((error) => {
                    setVoices([])
                    setVoicesError(errorMessage(error))
                  })
                  .finally(() => setVoicesLoading(false))
              }}
            >
              <RefreshCw size={11} className={voicesLoading ? 'spin' : ''} />
              {voicesLoading ? '读取中' : '刷新'}
            </button>
          </span>
          <select
            value={current.voiceId}
            disabled={disabled || !current.ttsProviderId || voicesLoading}
            onChange={(event) => update({ voiceId: event.target.value })}
          >
            <option value="">使用该引擎默认音色</option>
            {current.voiceId &&
              !voices.some((voice) => voice.id === current.voiceId) && (
                <option value={current.voiceId}>{current.voiceId}（当前值）</option>
              )}
            {voices.map((voice) => (
              <option key={voice.id} value={voice.id}>
                {voice.name}
                {voice.locale ? ` · ${voice.locale}` : ''}
              </option>
            ))}
          </select>
          <small>
            {voicesError
              ? `音色目录读取失败：${voicesError}`
              : ttsProvider
                ? `${ttsProvider.displayName} · ${voices.length} 个音色`
                : '请选择配音引擎'}
          </small>
        </label>
        <label>
          <span>配音语速</span>
          <input
            type="number"
            min={0.5}
            max={2}
            step={0.05}
            value={current.speed}
            disabled={disabled}
            onChange={(event) => update({ speed: Number(event.target.value) })}
          />
          <small>0.5 倍慢速到 2 倍快速。</small>
        </label>
      </div>

      <div className="video-profile-grid subtitle-style-grid">
        <label className="video-profile-keywords">
          <span>字幕关键词高亮</span>
          <input
            value={keywordDraft}
            disabled={disabled}
            placeholder="例如：AI，效率，3 分钟"
            onChange={(event) => setKeywordDraft(event.target.value)}
            onBlur={() =>
              update({
                subtitleHighlightKeywords: splitKeywords(keywordDraft)
              })
            }
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
          />
          <small>
            用逗号分隔；留空表示不高亮。Agent 收到高亮要求时也会自动挑选关键词。
          </small>
        </label>
        <label>
          <span>关键词颜色</span>
          <input
            type="color"
            value={current.subtitleHighlightColor}
            disabled={disabled}
            onChange={(event) =>
              update({
                subtitleHighlightColor: event.target.value.toUpperCase()
              })
            }
          />
          <small>默认金黄色 #FFD84D。</small>
        </label>
      </div>

      <div className="video-profile-grid">
        <ProviderField
          label="分镜生图引擎"
          value={current.imageProviderId}
          providers={providersFor('image')}
          disabled={disabled}
          onChange={(providerId) =>
            changeProvider('imageProviderId', providerId)
          }
        />
        <ProviderField
          label="动态视频引擎"
          value={current.videoProviderId}
          providers={providersFor('video')}
          disabled={disabled}
          onChange={(providerId) =>
            changeProvider('videoProviderId', providerId)
          }
        />
        {showImageWorkflow && (
          <label>
            <span>图像生成工作流</span>
            <select
              value={current.imageWorkflowId}
              disabled={disabled}
              onChange={(event) =>
                update({ imageWorkflowId: event.target.value })
              }
            >
              <option value="">使用该引擎默认图像工作流</option>
              {imageWorkflows.map((workflow) => (
                <option key={workflow.id} value={workflow.id}>
                  {workflow.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {showVideoWorkflow && (
          <label>
            <span>视频生成工作流</span>
            <select
              value={current.videoWorkflowId}
              disabled={disabled}
              onChange={(event) =>
                update({ videoWorkflowId: event.target.value })
              }
            >
              <option value="">使用该引擎默认视频工作流</option>
              {videoWorkflows.map((workflow) => (
                <option key={workflow.id} value={workflow.id}>
                  {workflow.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {current.contentMode === 'online_asset' && (
          <ProviderField
            label="在线素材引擎"
            value={current.materialProviderId}
            providers={providersFor('material')}
            disabled={disabled}
            onChange={(providerId) =>
              changeProvider('materialProviderId', providerId)
            }
          />
        )}
      </div>

      {catalogLoading && (
        <div className="form-message">正在读取 Trendlume 生成引擎…</div>
      )}
    </div>
  )
}

function ProviderField({
  label,
  value,
  providers,
  disabled,
  onChange
}: {
  label: string
  value: string
  providers: TrendlumeProviderOption[]
  disabled: boolean
  onChange: (providerId: string) => void
}): React.JSX.Element {
  return (
    <label>
      <span>{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">使用系统默认</option>
        {value && !providers.some((provider) => provider.id === value) && (
          <option value={value}>{value}（当前值）</option>
        )}
        {providers.map((provider) => (
          <option key={provider.id} value={provider.id}>
            {provider.displayName} · {provider.providerName}
          </option>
        ))}
      </select>
    </label>
  )
}
