import { RefreshCw, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import {
  CUT_RATIOS,
  CUT_VARIANTS,
  createDefaultCutOutputProfile,
  type CutOutputProfileSettings,
  type CutSpeechCatalog,
  type CutVariant,
  type CutWorkflowCatalog
} from '@shared/contracts'
import { errorMessage } from '../lib/format'

const ratioLabels: Record<(typeof CUT_RATIOS)[number], string> = {
  '16:9': '横屏 16:9',
  '9:16': '竖屏 9:16',
  '1:1': '方形 1:1',
  '4:3': '横屏 4:3',
  '3:4': '竖屏 3:4'
}

const variantLabels: Record<CutVariant, string> = {
  horizontal: '横屏 1920×1080',
  vertical: '竖屏 1080×1920',
  square: '方形 1024×1024'
}

function duplicateVariant(
  ratio: CutOutputProfileSettings['ratio']
): CutVariant | null {
  if (ratio === '16:9') return 'horizontal'
  if (ratio === '9:16') return 'vertical'
  if (ratio === '1:1') return 'square'
  return null
}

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

export function VideoProfileEditor({
  value,
  onChange,
  disabled = false,
  description = '用于 CutAgent 生成计划和返工；聊天中明确指定的参数优先。'
}: {
  value: CutOutputProfileSettings | null
  onChange: (value: CutOutputProfileSettings) => void
  disabled?: boolean
  description?: string
}): React.JSX.Element {
  const current = value ?? createDefaultCutOutputProfile()
  const keywordText = current.subtitleHighlightKeywords.join('，')
  const [keywordDraft, setKeywordDraft] = useState(keywordText)
  const [catalog, setCatalog] = useState<CutSpeechCatalog | null>(null)
  const [voicesLoading, setVoicesLoading] = useState(false)
  const [voicesError, setVoicesError] = useState('')
  const [workflows, setWorkflows] = useState<CutWorkflowCatalog | null>(null)
  const [workflowsLoading, setWorkflowsLoading] = useState(false)
  const [workflowsError, setWorkflowsError] = useState('')

  const loadVoices = useCallback(async (): Promise<void> => {
    setVoicesLoading(true)
    setVoicesError('')
    try {
      setCatalog(await window.hui.video.voices())
    } catch (error) {
      setVoicesError(errorMessage(error))
    } finally {
      setVoicesLoading(false)
    }
  }, [])

  const loadWorkflows = useCallback(async (): Promise<void> => {
    setWorkflowsLoading(true)
    setWorkflowsError('')
    try {
      setWorkflows(await window.hui.video.workflows())
    } catch (error) {
      setWorkflowsError(errorMessage(error))
    } finally {
      setWorkflowsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadVoices()
  }, [loadVoices])

  useEffect(() => {
    void loadWorkflows()
  }, [loadWorkflows])

  useEffect(() => {
    setKeywordDraft(keywordText)
  }, [keywordText])

  const update = <Key extends keyof CutOutputProfileSettings>(
    key: Key,
    next: CutOutputProfileSettings[Key]
  ): void => {
    onChange({ ...current, [key]: next })
  }

  const duplicate = duplicateVariant(current.ratio)
  const currentVoice =
    current.voice !== 'default' &&
    catalog &&
    !catalog.voices.some((voice) => voice.id === current.voice)
      ? current.voice
      : null
  const videoWorkflows = (workflows?.workflows ?? []).filter(
    (workflow) => workflow.capability === 'video'
  )
  const defaultVideoWorkflow = videoWorkflows.find(
    (workflow) => workflow.id === workflows?.defaultVideoWorkflowId
  )
  const currentWorkflowMissing =
    Boolean(current.videoWorkflowId) &&
    Boolean(workflows) &&
    !videoWorkflows.some(
      (workflow) =>
        workflow.id === current.videoWorkflowId ||
        workflow.name === current.videoWorkflowId
    )
      ? current.videoWorkflowId
      : null

  return (
    <div className={`video-profile-editor ${disabled ? 'disabled' : ''}`}>
      <div className="video-profile-heading">
        <div>
          <strong>剪辑默认配置</strong>
          <span>{description}</span>
        </div>
        <button
          type="button"
          className="button subtle small"
          disabled={disabled}
          onClick={() => onChange(createDefaultCutOutputProfile())}
        >
          <RotateCcw size={13} />
          恢复默认
        </button>
      </div>

      <div className="video-profile-grid">
        <label>
          <span>烧录字幕</span>
          <select
            value={current.subtitles ? 'true' : 'false'}
            disabled={disabled}
            onChange={(event) => update('subtitles', event.target.value === 'true')}
          >
            <option value="true">生成字幕</option>
            <option value="false">不生成字幕</option>
          </select>
        </label>
        <label>
          <span>字幕语言</span>
          <select
            value={current.subtitleLanguage}
            disabled={disabled || !current.subtitles}
            onChange={(event) =>
              update(
                'subtitleLanguage',
                event.target.value as CutOutputProfileSettings['subtitleLanguage']
              )
            }
          >
            <option value="source">仅原文</option>
            <option value="target">仅译文</option>
            <option value="bilingual">双语</option>
          </select>
        </label>
        <label>
          <span>自动配音</span>
          <select
            value={current.generateVoice ? 'true' : 'false'}
            disabled={disabled}
            onChange={(event) =>
              update('generateVoice', event.target.value === 'true')
            }
          >
            <option value="true">生成配音</option>
            <option value="false">不生成配音</option>
          </select>
        </label>
        <label>
          <span>配音语言</span>
          <select
            value={current.dubbingLanguage}
            disabled={disabled || !current.generateVoice}
            onChange={(event) =>
              update(
                'dubbingLanguage',
                event.target.value as CutOutputProfileSettings['dubbingLanguage']
              )
            }
          >
            <option value="source">原文配音</option>
            <option value="target">译文配音</option>
          </select>
        </label>
        <label className="video-profile-voice">
          <span>
            配音音色
            <button
              type="button"
              className="video-profile-refresh"
              disabled={disabled || voicesLoading}
              title="刷新 Autovideo 音色目录"
              onClick={() => void loadVoices()}
            >
              <RefreshCw size={11} className={voicesLoading ? 'spin' : ''} />
              {voicesLoading ? '读取中' : '刷新'}
            </button>
          </span>
          <select
            value={current.voice}
            disabled={disabled || !current.generateVoice || voicesLoading}
            onChange={(event) => update('voice', event.target.value)}
          >
            <option value="default">按台词语言自动选择</option>
            {currentVoice && (
              <option value={currentVoice}>{currentVoice}（当前值）</option>
            )}
            {catalog?.voices.map((voice) => (
              <option value={voice.id} key={voice.id}>
                {voice.name}
                {voice.language ? ` · ${voice.language}` : ''}
              </option>
            ))}
          </select>
          <small>
            {voicesError
              ? `音色目录读取失败：${voicesError}`
              : catalog
                ? `${catalog.label} · ${catalog.voices.length} 个音色`
                : '正在读取 Autovideo 音色目录…'}
          </small>
        </label>
        <label>
          <span>配音语速</span>
          <input
            type="number"
            min={0.5}
            max={2}
            step={0.05}
            value={current.voiceSpeed}
            disabled={disabled || !current.generateVoice}
            onChange={(event) => update('voiceSpeed', Number(event.target.value))}
          />
          <small>0.5 倍慢速到 2 倍快速。</small>
        </label>
        <label>
          <span>视频倍速</span>
          <input
            type="number"
            min={0.5}
            max={2}
            step={0.05}
            value={current.videoSpeed}
            disabled={disabled}
            onChange={(event) => update('videoSpeed', Number(event.target.value))}
          />
          <small>画面播放速度，与配音语速独立。</small>
        </label>
        <label className="video-profile-voice">
          <span>
            视频模型
            <button
              type="button"
              className="video-profile-refresh"
              disabled={disabled || workflowsLoading}
              title="刷新 Autovideo 可用工作流"
              onClick={() => void loadWorkflows()}
            >
              <RefreshCw size={11} className={workflowsLoading ? 'spin' : ''} />
              {workflowsLoading ? '读取中' : '刷新'}
            </button>
          </span>
          <select
            value={current.videoWorkflowId}
            disabled={disabled || workflowsLoading}
            onChange={(event) => update('videoWorkflowId', event.target.value)}
          >
            <option value="">
              跟随 Autovideo 默认
              {defaultVideoWorkflow ? `（当前：${defaultVideoWorkflow.name}）` : ''}
            </option>
            {currentWorkflowMissing && (
              <option value={currentWorkflowMissing}>
                {currentWorkflowMissing}（当前值）
              </option>
            )}
            {videoWorkflows.map((workflow) => (
              <option value={workflow.id} key={workflow.id}>
                {workflow.name}
                {workflow.model ? ` · ${workflow.model}` : ''}
              </option>
            ))}
          </select>
          <small>
            {workflowsError
              ? `视频工作流读取失败：${workflowsError}`
              : workflows
                ? `${workflows.label} · ${videoWorkflows.length} 个视频工作流；只在需要 AI 生成画面时生效`
                : '正在读取 Autovideo 视频工作流…'}
          </small>
        </label>
      </div>

      <div className="video-profile-grid subtitle-style-grid">
        <label>
          <span>字幕位置</span>
          <select
            value={current.subtitlePosition}
            disabled={disabled || !current.subtitles}
            onChange={(event) =>
              update(
                'subtitlePosition',
                event.target.value as CutOutputProfileSettings['subtitlePosition']
              )
            }
          >
            <option value="bottom">画面下方</option>
            <option value="top">画面上方</option>
          </select>
        </label>
        <label>
          <span>字幕字号</span>
          <select
            value={current.subtitleFontScale}
            disabled={disabled || !current.subtitles}
            onChange={(event) =>
              update('subtitleFontScale', Number(event.target.value))
            }
          >
            <option value={0.75}>小</option>
            <option value={1}>标准</option>
            <option value={1.2}>大</option>
            <option value={1.4}>特大</option>
          </select>
        </label>
        <label>
          <span>描边粗细</span>
          <input
            type="number"
            min={0}
            max={8}
            step={1}
            value={current.subtitleOutline}
            disabled={disabled || !current.subtitles}
            onChange={(event) =>
              update('subtitleOutline', Number(event.target.value))
            }
          />
        </label>
        <label>
          <span>字幕颜色</span>
          <input
            type="color"
            value={current.subtitlePrimaryColor}
            disabled={disabled || !current.subtitles}
            onChange={(event) =>
              update('subtitlePrimaryColor', event.target.value.toUpperCase())
            }
          />
        </label>
        <label>
          <span>描边颜色</span>
          <input
            type="color"
            value={current.subtitleOutlineColor}
            disabled={disabled || !current.subtitles}
            onChange={(event) =>
              update('subtitleOutlineColor', event.target.value.toUpperCase())
            }
          />
        </label>
        <label className="video-profile-keywords">
          <span>关键词高亮</span>
          <input
            value={keywordDraft}
            disabled={disabled || !current.subtitles}
            placeholder="例如：AI，效率，3 分钟"
            onChange={(event) => setKeywordDraft(event.target.value)}
            onBlur={() =>
              update(
                'subtitleHighlightKeywords',
                splitKeywords(keywordDraft)
              )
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
            disabled={disabled || !current.subtitles}
            onChange={(event) =>
              update(
                'subtitleHighlightColor',
                event.target.value.toUpperCase()
              )
            }
          />
          <small>默认金黄色 #FFD84D。</small>
        </label>
      </div>

      <div className="video-profile-grid output-style-grid">
        <label>
          <span>主画幅</span>
          <select
            value={current.ratio}
            disabled={disabled}
            onChange={(event) => {
              const ratio = event.target.value as CutOutputProfileSettings['ratio']
              const skip = duplicateVariant(ratio)
              onChange({
                ...current,
                ratio,
                variants: current.variants.filter((variant) => variant !== skip)
              })
            }}
          >
            {CUT_RATIOS.map((ratio) => (
              <option value={ratio} key={ratio}>
                {ratioLabels[ratio]}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="video-profile-variants">
          <legend>额外版本</legend>
          {CUT_VARIANTS.map((variant) => {
            const duplicateCurrent = variant === duplicate
            return (
              <label key={variant}>
                <input
                  type="checkbox"
                  checked={current.variants.includes(variant)}
                  disabled={disabled || duplicateCurrent}
                  onChange={(event) =>
                    update(
                      'variants',
                      event.target.checked
                        ? [...current.variants, variant]
                        : current.variants.filter((item) => item !== variant)
                    )
                  }
                />
                <span>
                  {variantLabels[variant]}
                  {duplicateCurrent ? '（与主画幅重复）' : ''}
                </span>
              </label>
            )
          })}
        </fieldset>
        {(current.subtitleLanguage !== 'source' ||
          current.dubbingLanguage === 'target') && (
          <label>
            <span>目标语言代码</span>
            <input
              value={current.targetLanguage}
              maxLength={32}
              disabled={disabled}
              placeholder="例如 en"
              onChange={(event) =>
                update('targetLanguage', event.target.value.trim())
              }
            />
            <small>仅译文/双语字幕或译文配音时使用。</small>
          </label>
        )}
      </div>
    </div>
  )
}
