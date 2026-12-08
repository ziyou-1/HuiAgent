import {
  BookOpen,
  Bot,
  CheckCircle2,
  CircleOff,
  LoaderCircle,
  Plug,
  Puzzle,
  RefreshCw,
  Rocket,
  Sparkles
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  AgentProfile,
  McpServer,
  PluginInfo,
  SkillInfo
} from '@shared/contracts'
import { errorMessage } from '../../lib/format'
import { CapabilityRuntimeSettings } from './CapabilityRuntimeSettings'

type CapabilityTarget =
  | 'capabilities'
  | 'workspace'
  | 'agent'
  | 'mcp'
  | 'plugins'
  | 'skills'
  | 'about'

type CapabilityState =
  | 'builtin'
  | 'extendable'
  | 'partial'
  | 'unavailable'

interface CapabilityItem {
  id: string
  title: string
  summary: string
  detail: string
  state: CapabilityState
  target?: CapabilityTarget
}

const stateText: Record<CapabilityState, string> = {
  builtin: '内置',
  extendable: '可扩展',
  partial: '部分支持',
  unavailable: '未支持'
}

const groups: Array<{ title: string; items: CapabilityItem[] }> = [
  {
    title: '文件、搜索与执行',
    items: [
      {
        id: 'read',
        title: '读文件 / 图片',
        summary: '读取目录、UTF-8 文本与常见图片',
        detail:
          '内置 list_directory / read_file / read_image；图片会作为多模态附件返回，PDF 交给 Office 读取。',
        state: 'builtin',
        target: 'workspace'
      },
      {
        id: 'write',
        title: '写 / 改文件',
        summary: '新建文件与 Codex 式精确补丁编辑',
        detail:
          '内置 write_file 和 apply_patch；write_file 只创建新文件，修改现有文件必须使用上下文精确匹配的 apply_patch。',
        state: 'builtin',
        target: 'workspace'
      },
      {
        id: 'search',
        title: '搜索发现',
        summary: '目录遍历与 PowerShell 搜索',
        detail:
          '当前没有专用 glob/grep 工具；可在工作区运行 rg，或接入文件系统、代码索引 MCP。',
        state: 'extendable',
        target: 'mcp'
      },
      {
        id: 'terminal',
        title: '执行 / 终端',
        summary: '一次性命令、持久终端与后台任务',
        detail:
          '内置 run_command、terminal_open/write/read/list 与 job_start/output/stop；优先使用 PTY，无法加载原生模块时降级为管道模式。',
        state: 'builtin',
        target: 'capabilities'
      },
      {
        id: 'lsp',
        title: '代码智能',
        summary: 'LSP 诊断、定义、引用与符号搜索',
        detail:
          '内置通用 LSP 客户端和 TypeScript/JavaScript 服务；Python、Go、Rust 可在能力页一键安装。',
        state: 'builtin',
        target: 'capabilities'
      }
    ]
  },
  {
    title: '联网、编排与交互',
    items: [
      {
        id: 'web',
        title: '联网',
        summary: '搜索、抓取与内网访问策略',
        detail:
          '内置 web_fetch 和 web_search；默认 DuckDuckGo，可切换 SearXNG、Brave 或 Tavily，默认拦截私有网络。',
        state: 'builtin',
        target: 'capabilities'
      },
      {
        id: 'browser',
        title: '浏览器',
        summary: 'Playwright 隔离 Edge',
        detail:
          '内置导航、快照、点击/填写、截图、标签页、控制台和网络记录；每个 Agent 会话使用独立持久配置。',
        state: 'builtin',
        target: 'capabilities'
      },
      {
        id: 'orchestration',
        title: '代码编排',
        summary: '原生 Agent Loop 与批量工具调用',
        detail:
          'HuiAgent 自行控制推理、工具调用、审批和结果回传；当前没有 TypeScript run_code 沙箱。',
        state: 'builtin'
      },
      {
        id: 'subagent',
        title: '子 Agent',
        summary: '独立 Provider、工作区、记忆和工具白名单',
        detail:
          '根 Agent 可串行委派边界独立的子任务；首版不允许递归委派或运行中双向追问。',
        state: 'builtin',
        target: 'agent'
      },
      {
        id: 'plan',
        title: '计划 / 待办',
        summary: '只读计划模式与结构化待办',
        detail:
          '内置 todo_write 维护多步骤任务状态；计划模式会阻止写入、执行和联网副作用工具。',
        state: 'builtin',
        target: 'capabilities'
      },
      {
        id: 'long-task',
        title: '长任务 / 工作流',
        summary: '单次会话内执行',
        detail:
          '当前没有 workflow、ralph、持久目标或定时调度；关闭应用后不会继续后台执行。',
        state: 'unavailable',
        target: 'about'
      },
      {
        id: 'interaction',
        title: '用户交互',
        summary: '结构化提问、工具审批与运行中停止',
        detail:
          '内置 ask_user_question，可暂停任务等待选项或自由回答；同时支持允许、拒绝、按任务放行和紧急停止。',
        state: 'builtin'
      }
    ]
  },
  {
    title: '扩展、交付与桌面',
    items: [
      {
        id: 'skills',
        title: '技能',
        summary: 'SKILL.md、参考资源与受控脚本',
        detail:
          '支持本地/GitHub 安装、全局启停、按需加载；脚本运行始终需要审批。',
        state: 'builtin',
        target: 'skills'
      },
      {
        id: 'office',
        title: 'Office',
        summary: 'DOCX、XLSX、PPTX 与 PDF',
        detail:
          '能力页可安装受控 Python 运行时，支持读取、创建、编辑和页面渲染；高保真 Office 渲染需要 LibreOffice。',
        state: 'extendable',
        target: 'capabilities'
      },
      {
        id: 'plugins',
        title: '插件',
        summary: 'npm、Git 与本地文件夹',
        detail:
          '兼容 DSH 工具/系统提示词插件，支持启停、重载和卸载；完整 Cordis 运行时能力仍受限。',
        state: 'builtin',
        target: 'plugins'
      },
      {
        id: 'mcp',
        title: 'MCP',
        summary: 'stdio 与 Streamable HTTP 工具服务',
        detail:
          '连接后工具直接进入模型工具列表，并纳入逐次审批。',
        state: 'builtin',
        target: 'mcp'
      },
      {
        id: 'session',
        title: '会话 / 工作区',
        summary: '多会话、工作区、Git 与 Worktree',
        detail:
          '支持会话级模型、子 Agent 工作区和委派会话；内置 Git 状态、差异、提交和 worktree 工具。',
        state: 'builtin',
        target: 'capabilities'
      },
      {
        id: 'delivery',
        title: '交付 / 图像',
        summary: '图片理解、生成与 Markdown 展示',
        detail:
          'read_image 支持常见图片与多模态上下文；generate_image 使用可配置的 OpenAI 兼容接口。',
        state: 'builtin',
        target: 'capabilities'
      },
      {
        id: 'desktop',
        title: '桌面 GUI',
        summary: '隔离 Windows 与当前 Windows 原生控制',
        detail:
          '内置 computer_observe / computer_act，支持窗口快照、元素定位、截图验证和动作审批。',
        state: 'builtin'
      }
    ]
  }
]

export function CapabilitySettings({
  agentProfiles,
  onNavigate
}: {
  agentProfiles: AgentProfile[]
  onNavigate: (tab: CapabilityTarget) => void
}): React.JSX.Element {
  const [mcpServers, setMcpServers] = useState<McpServer[]>([])
  const [plugins, setPlugins] = useState<PluginInfo[]>([])
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const [nextMcp, nextPlugins, nextSkills] = await Promise.all([
        window.hui.mcp.list(),
        window.hui.plugins.list(),
        window.hui.skills.list()
      ])
      setMcpServers(nextMcp)
      setPlugins(nextPlugins)
      setSkills(nextSkills)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const connectedMcp = mcpServers.filter(
    (server) => server.status === 'connected'
  ).length
  const readyPlugins = plugins.filter(
    (plugin) => plugin.status === 'ready'
  ).length
  const readySkills = skills.filter((skill) => skill.status === 'ready').length
  const enabledAgents = agentProfiles.filter((profile) => profile.enabled).length

  return (
    <div className="settings-section">
      <div className="section-heading">
        <div>
          <h3>能力清单</h3>
          <p>
            查看 HuiAgent 当前可直接使用的能力、需要外部接入的能力，以及尚未实现的能力边界。
          </p>
        </div>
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

      <div className="capability-summary">
        <button type="button" onClick={() => onNavigate('mcp')}>
          <Plug size={17} />
          <strong>
            {connectedMcp}/{mcpServers.length}
          </strong>
          <span>MCP 已连接</span>
        </button>
        <button type="button" onClick={() => onNavigate('plugins')}>
          <Puzzle size={17} />
          <strong>
            {readyPlugins}/{plugins.length}
          </strong>
          <span>插件已加载</span>
        </button>
        <button type="button" onClick={() => onNavigate('skills')}>
          <BookOpen size={17} />
          <strong>
            {readySkills}/{skills.length}
          </strong>
          <span>技能已启用</span>
        </button>
        <button type="button" onClick={() => onNavigate('agent')}>
          <Bot size={17} />
          <strong>{enabledAgents}</strong>
          <span>子 Agent 可用</span>
        </button>
      </div>

      <div className="capability-legend">
        <span><CheckCircle2 size={13} />内置：可直接调用</span>
        <span><Rocket size={13} />可扩展：安装插件、MCP 或技能</span>
        <span><Sparkles size={13} />部分支持：仅覆盖基础流程</span>
        <span><CircleOff size={13} />未支持：当前没有对应实现</span>
      </div>

      <CapabilityRuntimeSettings />

      {error && <div className="form-message error">{error}</div>}

      {groups.map((group) => (
        <section className="capability-group" key={group.title}>
          <h4>{group.title}</h4>
          <div className="capability-list">
            {group.items.map((item) => (
              <article className="capability-item" key={item.id}>
                <div className="capability-copy">
                  <strong>{item.title}</strong>
                  <span>{item.summary}</span>
                </div>
                <p>{item.detail}</p>
                <div className="capability-actions">
                  <span className={`capability-state ${item.state}`}>
                    {stateText[item.state]}
                  </span>
                  {item.target && (
                    <button
                      type="button"
                      className="button subtle small"
                      onClick={() => onNavigate(item.target!)}
                    >
                      管理
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
