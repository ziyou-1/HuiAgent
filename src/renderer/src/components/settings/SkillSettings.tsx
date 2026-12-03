import {
  BookOpen,
  Check,
  FolderOpen,
  Github,
  LoaderCircle,
  Power,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { SkillInfo, SkillStatus } from '@shared/contracts'
import { errorMessage } from '../../lib/format'

const statusText: Record<SkillStatus, string> = {
  disabled: '已停用',
  ready: '已加载',
  error: '加载失败'
}

function statusClass(status: SkillStatus): string {
  if (status === 'ready') return 'connected'
  return status
}

export function SkillSettings(): React.JSX.Element {
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [repo, setRepo] = useState('')
  const [ref, setRef] = useState('')
  const [subdir, setSubdir] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{
    type: 'ok' | 'error'
    text: string
  } | null>(null)

  const load = async (): Promise<void> => {
    setLoading(true)
    try {
      setSkills(await window.hui.skills.list())
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const installFromGitHub = async (): Promise<void> => {
    if (!repo.trim()) return
    setBusy(true)
    setMessage(null)
    try {
      const installed = await window.hui.skills.installFromGitHub({
        repo: repo.trim(),
        ref: ref.trim() || undefined,
        subdir: subdir.trim() || undefined
      })
      setRepo('')
      setRef('')
      setSubdir('')
      setMessage({ type: 'ok', text: `已安装技能 ${installed.name}` })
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
      const installed = await window.hui.skills.installFromDirectory()
      if (installed) {
        setMessage({ type: 'ok', text: `已安装技能 ${installed.name}` })
        await load()
      }
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const runAction = async (
    action: () => Promise<SkillInfo>,
    success: string
  ): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const skill = await action()
      setMessage({ type: 'ok', text: `${success}：${skill.name}` })
      await load()
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (skill: SkillInfo): Promise<void> => {
    if (!window.confirm(`确定删除技能“${skill.name}”吗？`)) return
    setBusy(true)
    setMessage(null)
    try {
      await window.hui.skills.remove(skill.id)
      setMessage({ type: 'ok', text: `已删除技能 ${skill.name}` })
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
          <h3>技能库</h3>
          <p>
            安装包含 SKILL.md 的技能包。模型会按任务按需加载说明、参考资料和脚本。
          </p>
        </div>
        <button
          type="button"
          className="button subtle small"
          onClick={() => void window.hui.skills.openFolder()}
        >
          <FolderOpen size={14} />
          打开技能目录
        </button>
      </div>

      <div className="form-card plugin-install-card">
        <div className="form-card-title">
          <div>
            <h4>安装技能</h4>
            <p>
              支持本地文件夹，或 GitHub 仓库中的单个技能。重复安装同名技能会覆盖文件并保留启停状态。
            </p>
          </div>
        </div>
        <div className="skill-install-grid">
          <label>
            <span>GitHub 仓库</span>
            <input
              value={repo}
              onChange={(event) => setRepo(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !busy) void installFromGitHub()
              }}
              placeholder="owner/repo 或 https://github.com/owner/repo"
            />
          </label>
          <label>
            <span>分支或标签</span>
            <input
              value={ref}
              onChange={(event) => setRef(event.target.value)}
              placeholder="默认分支"
            />
          </label>
          <label>
            <span>子目录</span>
            <input
              value={subdir}
              onChange={(event) => setSubdir(event.target.value)}
              placeholder="例如 skills/example"
            />
          </label>
        </div>
        <div className="skill-install-actions">
          <button
            type="button"
            className="button primary"
            disabled={busy || !repo.trim()}
            onClick={() => void installFromGitHub()}
          >
            {busy ? (
              <LoaderCircle size={14} className="spin" />
            ) : (
              <Github size={14} />
            )}
            从 GitHub 安装
          </button>
          <button
            type="button"
            className="button subtle"
            disabled={busy}
            onClick={() => void installFromDirectory()}
          >
            <FolderOpen size={14} />
            选择本地文件夹
          </button>
        </div>
        <p className="plugin-warning">
          <ShieldAlert size={14} />
          技能脚本会以当前用户权限运行，可能读取文件、使用凭据或访问网络。脚本每次执行都需要审批，只安装可信技能。
        </p>
      </div>

      <div className="settings-toolbar">
        <span>{skills.length} 个技能</span>
        <button
          type="button"
          className="button subtle small"
          onClick={() => void load()}
        >
          {loading ? (
            <LoaderCircle size={14} className="spin" />
          ) : (
            <RefreshCw size={14} />
          )}
          刷新状态
        </button>
      </div>

      {skills.length === 0 && !loading && (
        <div className="empty-panel">
          <BookOpen size={24} />
          <strong>还没有安装技能</strong>
          <p>
            选择包含 SKILL.md 的本地技能文件夹，或从 GitHub 安装单个技能。
          </p>
        </div>
      )}

      <div className="mcp-list">
        {skills.map((skill) => (
          <div className="mcp-card" key={skill.id}>
            <div className={`status-dot ${statusClass(skill.status)}`} />
            <div className="mcp-copy">
              <div>
                <strong>{skill.name}</strong>
                <span className="badge">
                  {skill.source === 'github' ? 'GitHub' : '本地'}
                </span>
                <span className={`status-label ${statusClass(skill.status)}`}>
                  {statusText[skill.status]}
                </span>
              </div>
              <small>{skill.spec}</small>
              <span className="plugin-description">{skill.description}</span>
              <div className="plugin-stats">
                <span>引用 {skill.references}</span>
                <span>资源 {skill.assets}</span>
                <span>脚本 {skill.scripts.length}</span>
              </div>
              {skill.lastError && (
                <p className="error-text">{skill.lastError}</p>
              )}
              {skill.scripts.length > 0 && (
                <details className="mcp-tools">
                  <summary>查看脚本</summary>
                  <div>
                    {skill.scripts.map((script) => (
                      <span key={script}>{script}</span>
                    ))}
                  </div>
                </details>
              )}
            </div>
            <div className="mcp-actions">
              <button
                type="button"
                className="button subtle small"
                title={skill.enabled ? '停用' : '启用'}
                disabled={busy}
                onClick={() =>
                  void runAction(
                    () =>
                      window.hui.skills.setEnabled(skill.id, !skill.enabled),
                    skill.enabled ? '已停用' : '已启用'
                  )
                }
              >
                <Power size={14} />
              </button>
              <button
                type="button"
                className="button subtle small"
                title="重新加载"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    () => window.hui.skills.reload(skill.id),
                    '已重新加载'
                  )
                }
              >
                <RefreshCw size={14} />
              </button>
              <button
                type="button"
                className="icon-button danger-icon"
                title="删除"
                disabled={busy}
                onClick={() => void remove(skill)}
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
