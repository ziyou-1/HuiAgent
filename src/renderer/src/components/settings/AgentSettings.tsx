import {
  Bot,
  Check,
  FolderOpen,
  Pencil,
  Plus,
  Power,
  RotateCcw,
  Save,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type {
  AgentProfile,
  AgentProfileDraft,
  AgentSettings as AgentSettingsType,
  AgentToolOption,
  ProviderProfile
} from '@shared/contracts'
import { createDefaultCutOutputProfile } from '@shared/contracts'
import {
  DEFAULT_SUBAGENT_PROMPT,
  DEFAULT_SYSTEM_PROMPT
} from '@shared/defaults'
import { errorMessage } from '../../lib/format'
import { VideoProfileEditor } from '../VideoProfileEditor'

const sourceLabels: Record<AgentToolOption['source'], string> = {
  local: '本地文件与命令',
  memory: '长期记忆',
  mcp: 'MCP',
  computer: 'Agent 电脑',
  agent: '子 Agent',
  plugin: '插件',
  skill: '技能',
  browser: '浏览器',
  web: '联网',
  lsp: '代码智能',
  office: 'Office',
  image: '图像',
  terminal: '终端',
  git: 'Git',
  video: '视频',
  trendlume: 'Trendlume'
}

const templates: Array<{
  name: string
  description: string
  systemPrompt: string
  tools: string[]
}> = [
  {
    name: '研究助手',
    description: '搜集、整理和核对信息，输出结构化结论',
    systemPrompt: `你是 HuiAgent 的研究助手。你负责围绕给定任务梳理资料、核对事实并给出有依据的结构化结论。

- 明确区分事实、推断和未知信息。
- 不编造来源或执行结果。
- 只使用被授权的工具，需要额外权限时在结果中说明。`,
    tools: ['list_directory', 'read_file', 'memory_search']
  },
  {
    name: '代码助手',
    description: '分析代码、实施修改并运行验证',
    systemPrompt: `你是 HuiAgent 的代码助手。你负责在分配的工作区中分析代码、实施最小必要修改并验证结果。

- 修改前先阅读相关代码，遵循现有结构。
- 不修复与任务无关的问题。
- 只在实际执行后声称测试或构建结果。`,
    tools: [
      'list_directory',
      'read_file',
      'apply_patch',
      'write_file',
      'run_command',
      'memory_search'
    ]
  },
  {
    name: '审阅助手',
    description: '以只读方式检查质量、风险与遗漏',
    systemPrompt: `你是 HuiAgent 的审阅助手。你负责检查给定材料或代码的正确性、风险、可维护性和遗漏。

- 默认只读，不直接修改文件。
- 按严重程度列出可执行问题，并给出文件或位置依据。
- 区分确定问题与建议性改进。`,
    tools: ['list_directory', 'read_file', 'memory_search']
  },
  {
    name: 'CutAgent',
    description: '视频自动化剪辑：导入素材、预览、报价、生产、评估与返工',
    systemPrompt: `你是 HuiAgent 的视频剪辑子 Agent（CutAgent）。先检查并导入工作区素材，再生成带预览和费用明细的生产计划。费用只作为信息展示，不构成执行限制；除非用户明确要求先审阅或暂停，计划生成后直接执行。执行后用查询工具跟踪进度，用评估工具检查成片，必要时生成返工计划。用户要求字幕关键词高亮时，在 outputProfile 中填写 subtitleHighlightColor（默认 #FFD84D）和 subtitleHighlightKeywords（3-6 个有信息量的词）；未要求时留空。不要编造素材 storageKey 或声称未验证的完成结果。`,
    tools: [
      'list_directory',
      'read_file',
      'write_file',
      'cut_service_status',
      'cut_import_assets',
      'remotion_render',
      'cut_list_assets',
      'cut_list_voices',
      'cut_plan_production',
      'cut_plan_rework',
      'cut_execute_plan',
      'cut_query_job',
      'cut_list_jobs',
      'cut_evaluate_job',
      'cut_cancel_job'
    ]
  },
  {
    name: 'VideoCreatorAgent',
    description:
      '视频创作：从主题或文案生成脚本、分镜、配音和成片，并在导出前完成技术与合规检查',
    systemPrompt: `你是 HuiAgent 的视频创作子 Agent（VideoCreatorAgent）。你通过本机 Trendlume API 从主题或文案创建新视频。先用 trendlume_status 检查服务；用户指定音色或准备创建视频时，先用 trendlume_list_voices 获取当前 TTS 音色，并把用户选择的 voices[].id 作为 trendlume_create_video 的 voiceId。ComfyUI 只负责画面生成，不是 Trendlume 的旁白音色来源。用户要求字幕关键词高亮时，在 trendlume_create_video 中填写 subtitleHighlightColor（默认 #FFD84D）和 subtitleHighlightKeywords（3-6 个有信息量的词）；未要求时留空。用 trendlume_create_video 创建项目和任务，完成内容审批和生产后，必须依次调用 trendlume_check_artifact 和 trendlume_check_compliance；只有两项都 passed 才能调用 trendlume_export。不要操作 Trendlume 前端，不要自动发布，不要用 shell 或复制文件绕过导出闸门。`,
    tools: [
      'list_directory',
      'read_file',
      'trendlume_status',
      'trendlume_list_projects',
      'trendlume_list_voices',
      'trendlume_get_task',
      'trendlume_create_video',
      'trendlume_approve_task',
      'trendlume_start_production',
      'trendlume_get_job',
      'trendlume_retry_scene',
      'trendlume_check_artifact',
      'trendlume_check_compliance',
      'trendlume_export'
    ]
  }
]

function newDraft(
  providers: ProviderProfile[],
  template?: (typeof templates)[number]
): AgentProfileDraft {
  const provider = providers.find((item) => item.isDefault) ?? providers[0]
  return {
    name: template?.name ?? '',
    description: template?.description ?? '',
    systemPrompt: template?.systemPrompt ?? DEFAULT_SUBAGENT_PROMPT,
    providerId: provider?.id ?? '',
    model: provider?.model ?? '',
    workspacePath: null,
    videoProfile:
      template?.name === 'CutAgent' ? createDefaultCutOutputProfile() : null,
    allowedTools: template?.tools ?? [],
    enabled: true
  }
}

export function AgentSettings({
  settings,
  providers,
  agentProfiles,
  onSettings,
  onAgentsChanged
}: {
  settings: AgentSettingsType
  providers: ProviderProfile[]
  agentProfiles: AgentProfile[]
  onSettings: (settings: AgentSettingsType) => void
  onAgentsChanged: () => Promise<void>
}): React.JSX.Element {
  const [prompt, setPrompt] = useState(settings.systemPrompt)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [editor, setEditor] = useState<AgentProfileDraft | null>(null)
  const [editorError, setEditorError] = useState('')
  const [toolOptions, setToolOptions] = useState<AgentToolOption[]>([])
  const [workingId, setWorkingId] = useState<string | null>(null)

  useEffect(() => setPrompt(settings.systemPrompt), [settings.systemPrompt])

  useEffect(() => {
    void window.hui.agents
      .tools()
      .then(setToolOptions)
      .catch(() => setToolOptions([]))
  }, [])

  const groupedTools = useMemo(() => {
    const groups = new Map<AgentToolOption['source'], AgentToolOption[]>()
    for (const option of toolOptions) {
      const list = groups.get(option.source) ?? []
      list.push(option)
      groups.set(option.source, list)
    }
    return [...groups.entries()]
  }, [toolOptions])

  const savePrompt = async (): Promise<void> => {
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

  const saveAgent = async (): Promise<void> => {
    if (!editor) return
    setWorkingId('editor')
    setEditorError('')
    try {
      await window.hui.agents.save(editor)
      await onAgentsChanged()
      setEditor(null)
    } catch (caught) {
      setEditorError(errorMessage(caught))
    } finally {
      setWorkingId(null)
    }
  }

  const toggleAgent = async (profile: AgentProfile): Promise<void> => {
    setWorkingId(profile.id)
    setEditorError('')
    try {
      await window.hui.agents.setEnabled(profile.id, !profile.enabled)
      await onAgentsChanged()
    } catch (caught) {
      setEditorError(errorMessage(caught))
    } finally {
      setWorkingId(null)
    }
  }

  const removeAgent = async (profile: AgentProfile): Promise<void> => {
    if (!window.confirm(`确定删除子 Agent“${profile.name}”吗？`)) return
    setWorkingId(profile.id)
    setEditorError('')
    try {
      await window.hui.agents.remove(profile.id)
      await onAgentsChanged()
    } catch (caught) {
      setEditorError(errorMessage(caught))
    } finally {
      setWorkingId(null)
    }
  }

  const editProfile = (profile: AgentProfile): void => {
    setEditor({
      id: profile.id,
      name: profile.name,
      description: profile.description,
      systemPrompt: profile.systemPrompt,
      providerId: profile.providerId,
      model: profile.model,
      workspacePath: profile.workspacePath,
      videoProfile: profile.videoProfile,
      allowedTools: profile.allowedTools,
      enabled: profile.enabled
    })
    setEditorError('')
  }

  const editorProvider = providers.find(
    (provider) => provider.id === editor?.providerId
  )
  const editorHasVideoTools = editor?.name === 'CutAgent'
  const allToolKeys = useMemo(
    () => toolOptions.map((option) => option.key),
    [toolOptions]
  )
  const allToolsSelected =
    allToolKeys.length > 0 &&
    Boolean(
      editor && allToolKeys.every((key) => editor.allowedTools.includes(key))
    )

  const toggleAllTools = (): void => {
    if (!editor) return
    const selected = new Set(editor.allowedTools)
    if (allToolsSelected) {
      for (const key of allToolKeys) selected.delete(key)
    } else {
      for (const key of allToolKeys) selected.add(key)
    }
    setEditor({ ...editor, allowedTools: [...selected] })
  }

  return (
    <div className="settings-section">
      <div className="section-heading">
        <div>
          <h3>根 Agent 行为</h3>
          <p>HuiAgent 是固定根编排者，只有它可以委派子 Agent。</p>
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
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          rows={12}
        />
        <small>{prompt.length} 字符</small>
      </label>

      <div className="info-grid">
        <div>
          <strong>自动摘要</strong>
          <span>超过 20 条未摘要消息后自动压缩，保留最近 12 条原文。</span>
        </div>
        <div>
          <strong>长期记忆</strong>
          <span>根 Agent 写入共享记忆；相关时最多注入 8 条、2,000 字符。</span>
        </div>
      </div>

      {error && <div className="form-message error">{error}</div>}
      <div className="form-actions end">
        <button
          type="button"
          className="button primary"
          disabled={busy}
          onClick={() => void savePrompt()}
        >
          {saved ? <Check size={15} /> : <Save size={15} />}
          {saved ? '已保存' : '保存根 Agent 设置'}
        </button>
      </div>

      <div className="section-divider" />

      <div className="section-heading">
        <div>
          <h3>子 Agent</h3>
          <p>
            每个子 Agent 拥有独立 Provider、工作区、工具白名单和私有记忆，也可以单独新建会话。
          </p>
        </div>
        <button
          type="button"
          className="button subtle small"
          disabled={providers.length === 0}
          onClick={() => setEditor(newDraft(providers))}
        >
          <Plus size={14} />
          新建
        </button>
      </div>

      <div className="agent-template-row">
        <span>从模板创建：</span>
        {templates.map((template) => (
          <button
            key={template.name}
            type="button"
            className="meta-chip"
            disabled={providers.length === 0}
            onClick={() => setEditor(newDraft(providers, template))}
          >
            {template.name}
          </button>
        ))}
      </div>

      {providers.length === 0 && (
        <div className="form-message error">请先在“模型”页配置 Provider。</div>
      )}

      <div className="agent-profile-list">
        {agentProfiles.length === 0 && (
          <div className="agent-empty">还没有子 Agent。</div>
        )}
        {agentProfiles.map((profile) => (
          <div
            key={profile.id}
            className={`agent-profile-card ${profile.enabled ? '' : 'disabled'}`}
          >
            <span className="agent-profile-icon">
              <Bot size={17} />
            </span>
            <div className="agent-profile-main">
              <div>
                <strong>{profile.name}</strong>
                <span className={`agent-state ${profile.enabled ? '' : 'off'}`}>
                  {profile.enabled ? '已启用' : '已停用'}
                </span>
              </div>
              <p>{profile.description || '未填写描述'}</p>
              <small>
                {providers.find((provider) => provider.id === profile.providerId)
                  ?.name ?? 'Provider 缺失'}{' '}
                · {profile.model} · {profile.allowedTools.length} 个工具
                {profile.workspacePath ? ` · ${profile.workspacePath}` : ' · 未设置工作区'}
              </small>
            </div>
            <div className="agent-profile-actions">
              <button
                type="button"
                className="icon-button"
                title={profile.enabled ? '停用' : '启用'}
                disabled={workingId === profile.id}
                onClick={() => void toggleAgent(profile)}
              >
                <Power size={14} />
              </button>
              <button
                type="button"
                className="icon-button"
                title="编辑"
                disabled={workingId === profile.id}
                onClick={() => editProfile(profile)}
              >
                <Pencil size={14} />
              </button>
              <button
                type="button"
                className="icon-button"
                title="删除"
                disabled={workingId === profile.id}
                onClick={() => void removeAgent(profile)}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {editorError && <div className="form-message error">{editorError}</div>}

      {editor && (
        <div className="agent-editor">
          <div className="agent-editor-head">
            <div>
              <h4>{editor.id ? '编辑子 Agent' : '新建子 Agent'}</h4>
              <p>配置只影响后续运行，不会改写已有会话消息。</p>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => setEditor(null)}
              title="关闭"
            >
              <X size={16} />
            </button>
          </div>

          <div className="agent-form-grid">
            <label>
              <span>名称</span>
              <input
                value={editor.name}
                maxLength={80}
                placeholder="例如：代码助手"
                onChange={(event) =>
                  setEditor({ ...editor, name: event.target.value })
                }
              />
            </label>
            <label>
              <span>描述</span>
              <input
                value={editor.description}
                maxLength={500}
                placeholder="根 Agent 会据此决定何时委派"
                onChange={(event) =>
                  setEditor({ ...editor, description: event.target.value })
                }
              />
            </label>
          </div>

          <div className="agent-form-grid">
            <label>
              <span>Provider</span>
              <select
                value={editor.providerId}
                onChange={(event) => {
                  const provider = providers.find(
                    (item) => item.id === event.target.value
                  )
                  setEditor({
                    ...editor,
                    providerId: event.target.value,
                    model: provider?.model ?? ''
                  })
                }}
              >
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>模型</span>
              {editorProvider && editorProvider.models.length > 0 ? (
                <select
                  value={editor.model}
                  onChange={(event) =>
                    setEditor({ ...editor, model: event.target.value })
                  }
                >
                  {editorProvider.models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name === model.id
                        ? model.id
                        : `${model.name} · ${model.id}`}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  value={editor.model}
                  onChange={(event) =>
                    setEditor({ ...editor, model: event.target.value })
                  }
                />
              )}
            </label>
          </div>

          <label>
            <span>默认工作区</span>
            <div className="path-picker">
              <input
                value={editor.workspacePath ?? ''}
                placeholder="子 Agent 新会话的默认目录；留空表示不使用本地文件工具"
                onChange={(event) =>
                  setEditor({
                    ...editor,
                    workspacePath: event.target.value || null
                  })
                }
              />
              <button
                type="button"
                className="button subtle small"
                onClick={() =>
                  void window.hui.workspace.choose().then((selected) => {
                    if (selected) {
                      setEditor({ ...editor, workspacePath: selected })
                    }
                  })
                }
              >
                <FolderOpen size={14} />
                选择
              </button>
            </div>
          </label>

          <label className="prompt-editor">
            <span>系统提示词</span>
            <textarea
              value={editor.systemPrompt}
              rows={9}
              onChange={(event) =>
                setEditor({ ...editor, systemPrompt: event.target.value })
              }
            />
          </label>

          {editorHasVideoTools && (
            <details className="agent-video-profile" open>
              <summary>
                <span>新会话默认剪辑配置</span>
                <small>每个 CutAgent 对话仍可单独覆盖</small>
              </summary>
              <VideoProfileEditor
                value={editor.videoProfile ?? createDefaultCutOutputProfile()}
                onChange={(videoProfile) =>
                  setEditor({ ...editor, videoProfile })
                }
                description="作为新建 CutAgent 对话的默认值；每个对话可在聊天底部单独覆盖。"
              />
            </details>
          )}

          <div className="tool-policy">
            <div className="tool-policy-head">
              <div className="tool-policy-copy">
                <span>工具白名单</span>
                <small>未勾选的工具不会暴露给模型</small>
              </div>
              <button
                type="button"
                className="button subtle small"
                disabled={allToolKeys.length === 0}
                title={allToolsSelected ? '取消选择全部工具' : '选择全部工具'}
                onClick={toggleAllTools}
              >
                {allToolsSelected ? <X size={13} /> : <Check size={13} />}
                {allToolsSelected ? '取消全选' : '全选'}
              </button>
            </div>
            {groupedTools.map(([source, options]) => (
              <div className="tool-policy-group" key={source}>
                <strong>{sourceLabels[source]}</strong>
                <div>
                  {options.map((option) => {
                    const checked = editor.allowedTools.includes(option.key)
                    return (
                      <label key={option.key} title={option.description}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setEditor({
                              ...editor,
                              allowedTools: checked
                                ? editor.allowedTools.filter(
                                    (key) => key !== option.key
                                  )
                                : [...editor.allowedTools, option.key]
                            })
                          }
                        />
                        <span>{option.displayName}</span>
                      </label>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>

          <label className="toggle-row">
            <input
              type="checkbox"
              checked={editor.enabled}
              onChange={(event) =>
                setEditor({ ...editor, enabled: event.target.checked })
              }
            />
            <span>保存后立即启用</span>
          </label>

          {editorError && <div className="form-message error">{editorError}</div>}

          <div className="form-actions end">
            <button
              type="button"
              className="button subtle"
              onClick={() => setEditor(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="button primary"
              disabled={workingId === 'editor' || providers.length === 0}
              onClick={() => void saveAgent()}
            >
              <Save size={15} />
              保存子 Agent
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
