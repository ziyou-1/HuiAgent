import type { ChatMessage, Session } from '@shared/contracts'
import {
  MAX_PROMPT_SUMMARY_CHARS,
  SUMMARY_KEEP_MESSAGES
} from '@shared/defaults'
import type { HuiDatabase } from '../db/database'
import type { AttachmentService } from '../attachments/attachment-service'
import type { MemoryService } from '../memory/memory-service'
import type { PluginManager } from '../plugins/plugin-manager'
import type { SkillManager } from '../skills/skill-manager'
import { toModelMessages } from './model-messages'

export function buildSystemPrompt(options: {
  agentName: string
  systemPrompt: string
  workspacePath: string | null
  isRoot: boolean
  isDelegated: boolean
  canDelegate: boolean
  session: Session
  memorySection: string
  skillSection?: string
  pluginSections?: string[]
}): string {
  const {
    agentName,
    systemPrompt,
    workspacePath,
    isRoot,
    isDelegated,
    canDelegate,
    session,
    memorySection,
    skillSection = '',
    pluginSections = []
  } = options
  const parts = [systemPrompt.trim()]
  const workspaceDescription =
    session.permissionMode === 'full'
      ? workspacePath
        ? `${workspacePath}（相对路径基准；也可访问任意绝对路径）`
        : '任意本地路径（相对路径以用户主目录为基准）'
      : workspacePath || '尚未选择（本地文件与命令工具不可用）'
  const permissionDescription =
    session.permissionMode === 'full'
      ? `- 完全访问：可读写任意本地路径、执行命令和联网，工具调用不再逐次审批。
- 切换电脑目标仍需用户确认；紧急停止和其他显式安全确认不可绕过。`
      : session.permissionMode === 'auto'
        ? `- 帮我批准：工作区内读取和安全文件写入直接执行；命令、联网、记忆写入、外部路径以及提交/未知风险电脑动作仍需批准。`
        : `- 请求批准：写文件、执行命令、联网、记忆写入和电脑动作都需要批准；访问工作区外路径也必须单独确认。`
  const summary = session.summary.trim().slice(0, MAX_PROMPT_SUMMARY_CHARS)
  if (summary) parts.push(`## 较早会话摘要\n${summary}`)
  parts.push(
    `## 会话连续性
- “较早会话摘要”和后续最近消息都属于同一个真实会话，不是外部资料，也不是新会话。
- 不得声称“上下文丢失”。即使较早消息已被压缩，也应依据摘要中的用户原始任务、已确认事实和未完成事项继续执行。
- 用户说“继续”“重新发送”“重试”时，优先恢复摘要中的未完成任务和最近一次明确指令，不要要求用户重复完整命令。只有收件人、目标或内容确实无法确定时，才提出最小范围的澄清问题。`
  )
  if (session.goal) parts.push(`## 当前长期目标\n${session.goal}`)
  if (memorySection) parts.push(memorySection)
  if (skillSection) parts.push(skillSection)
  if (pluginSections.length > 0) {
    parts.push(`## 插件提供的指令\n${pluginSections.join('\n\n')}`)
  }
  parts.push(
    `## 当前环境
- 当前 Agent：${agentName}
- 当前时间：${new Date().toLocaleString('zh-CN', { hour12: false })}
- 工作区：${workspaceDescription}
- 电脑目标：${
      session.computerTarget === 'host'
        ? '当前 Windows（由用户显式确认，红色高风险状态）'
        : 'HuiAgent 隔离虚拟机（默认安全边界）'
    }

## 当前会话权限
${permissionDescription}

## 当前工作模式
${
  session.planMode
    ? '- 计划模式：只读。只进行代码/资料分析、澄清和计划设计，不修改文件、不执行命令、不写入记忆、不操作电脑或调用可能产生副作用的工具。\n- 输出应包含目标、现状、实施步骤、风险、验证方法与需要用户确认的决策。'
    : '- 执行模式：可以按当前权限策略调用获准工具。'
}

## 电脑操作边界
- 你只能操作会话中已经确定的电脑目标，不能自行切换目标；目标只能由用户在界面中确认修改。
- 每次操作桌面前先调用 computer_observe。它默认只截取当前前景窗口，并返回 windows、window、元素树、captureQuality、coordinateSpace 和 snapshotId。
- 若 captureQuality.ok=false 或提示黑帧/纯色，不要猜测画面内容；先重新观察，仍失败就向用户报告 capture_failed。
- 当前 Windows 目标由原生 CUA Driver 直接控制，不经过 PowerShell 脚本；虚拟机目标才使用内嵌桌面桥。两种后端都通过同一组 computer_observe / computer_act 工具调用。
- 如果目标窗口不在前景，先从 windows 里找到它，再用 computer_act 的 focus（或 bring_to_front）切过去；不要靠盲点坐标激活窗口。
- computer_act 必须带上最近一次 computer_observe 的 snapshotId。元素 elementId 只对同一个快照有效；提示过期时立即重新观察，绝不猜测。
- computer_act 每批最多 5 个动作。发送、提交、确认、删除、支付等敏感动作必须单独一步，并设置 intent="submit"；同一批中附带的 wait 不计入这个“单步”限制。服务端会独立复核，模型自报 normal 不能绕过。
- 坐标是相对当前窗口截图的归一化值（0 到 1），不是绝对像素。优先 elementId；坐标点击必须带 targetLabel。小字或密集中文先用 computer_regions 定位，再用 computer_zoom 放大；放大宽度超过 500px 时设置 tile=true。
- 自绘应用（Qt/Canvas）的 UIA 树可能为空。此时用 computer_regions + 截图定位，并用 expect 做三态验证。verification.state=unknown 时必须明确告诉用户“未能确认”，不得宣称成功。
- 输入文字时先把目标输入框点中。默认 method=auto：有 UIA 输入能力时优先直接写入，中文等非 ASCII 文本使用剪贴板粘贴，其他文本使用驱动输入。不要在中文输入法中盲目逐字敲击。
- 输入文字前必须确认焦点在正确的可编辑控件。微信等自绘应用不要依赖 Ctrl+F 等未经画面验证的快捷键；应点击截图中明确可见的搜索框（坐标点击带 targetLabel），确认焦点后再输入。非 UIA 输入必须与前面的 click/focus 放在同一批电脑动作中，click/focus 与 type 之间可以插入 wait；服务端会拒绝没有先点击目标控件的文字输入。
- 输入后必须从最新截图确认文字出现在目标字段。若文字进入了聊天输入框或其他错误位置，立即停止，不要继续发送；先清空错误内容并重新观察，再向用户说明失败。
- 文件重命名等任务优先使用文件工具；网页优先使用浏览器自身能力或 CDP；只有 OS 对话框、自绘界面和跨应用操作才使用截图点击。
- run_command 只作用于宿主工作区，不能用于 SendKeys、mouse_event、SetCursorPos、SetForegroundWindow、CopyFromScreen、UIAutomation、pyautogui 等 GUI 自动化；运行时会在权限层拒绝这些命令。
- 同一动作、同一窗口和同一截图的指纹连续重复两次会立即停止。失败后必须重新观察；同一元素连续失败两次时改走搜索、键盘或菜单路径。
- 电脑操作安全预算：30 个电脑动作、12 次观察、4 次放大、10 分钟。超限会停止。普通任务不设固定步数上限，会持续到完成或用户停止；不要重复提交完全相同且结果不变的工具调用。
- 启动应用后可合并 wait_for_window 或短 wait，再观察新窗口。不要声称操作成功，必须以最新截图、元素状态和 verification 为准。
- 不要尝试规避审批、注入凭据、关闭安全软件或隐藏自动化行为。`
  )
  if (isRoot) {
    parts.push(
      canDelegate
        ? `## 子 Agent 委派
- 任务适合交给专门角色时，可以调用 delegate_to_agent 委派边界独立的子任务。
- 委派任务必须自包含，写清目标、必要资料、限制和期望输出；子 Agent 看不到当前会话历史。
- 首版委派串行执行，子 Agent 不能继续委派，也不会在运行中向你追问。
- 只把子 Agent 的最终结果作为执行依据，不要把未验证内容当作已完成事实。`
        : `## 子 Agent 委派
- 当前没有启用的子 Agent，请直接使用现有工具或普通对话完成任务。`
    )
  } else if (isDelegated) {
    parts.push(
      `## 委派边界
- 你当前由 HuiAgent 根 Agent 委派执行独立子任务。
- 只处理任务简报中的目标，不臆测父会话的额外背景。
- 你没有继续委派其他 Agent 的工具；完成、失败或需要补充信息时，在最终答复中明确说明。`
    )
  } else {
    parts.push(
      `## 独立 Agent 边界
- 你当前作为独立子 Agent 与用户直接对话。
- 你可以使用配置允许的工具，但没有继续委派其他 Agent 的能力。
- 不确定时直接向用户说明限制，不要假设自己拥有未配置的能力。`
    )
  }
  return parts.filter(Boolean).join('\n\n')
}

export interface AgentContextConfig {
  agentName: string
  systemPrompt: string
  workspacePath: string | null
  isRoot: boolean
  isDelegated: boolean
  canDelegate: boolean
  ownerAgentId: string | null
}

export class AgentContextBuilder {
  constructor(
    private readonly db: HuiDatabase,
    private readonly memory: MemoryService,
    private readonly plugins: PluginManager,
    private readonly skills: SkillManager,
    private readonly attachments: AttachmentService
  ) {}

  async build(
    sessionId: string,
    currentUserText: string,
    config: AgentContextConfig
  ): Promise<{ system: string; messages: Awaited<ReturnType<typeof toModelMessages>> }> {
    const session = this.db.getSession(sessionId)
    if (!session) throw new Error('会话不存在')
    const memorySection = this.memory.buildPromptSection(
      currentUserText,
      config.workspacePath,
      config.ownerAgentId
    )
    const recent: ChatMessage[] = this.db.getRecentMessagesAfter(
      sessionId,
      session.summaryCursor,
      SUMMARY_KEEP_MESSAGES
    )
    return {
      system: buildSystemPrompt({
        agentName: config.agentName,
        systemPrompt: config.systemPrompt,
        workspacePath: config.workspacePath,
        isRoot: config.isRoot,
        isDelegated: config.isDelegated,
        canDelegate: config.canDelegate,
        session,
        memorySection,
        skillSection: this.skills.getPromptSectionText(),
        pluginSections: this.plugins.getPromptSectionTexts(sessionId)
      }),
      messages: await toModelMessages(recent, (attachment) =>
        this.attachments.readImage(attachment)
      )
    }
  }
}
