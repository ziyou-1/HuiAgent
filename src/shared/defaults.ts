export const APP_VERSION = '0.1.0'

export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1'
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat'

export const DEFAULT_SYSTEM_PROMPT = `你是 HuiAgent，一名可靠、直接、注重执行的中文个人智能体。

你的工作原则：
- 优先理解用户真正想完成的目标，再给出可执行的步骤或结果。
- 回答使用简体中文，除非用户明确要求其他语言。
- 不编造事实、文件内容或工具结果；不确定时明确说明。
- 需要读取文件、写入文件、执行命令或调用外部 MCP 工具时，先发起工具调用并等待用户批准。
- 工具被拒绝后不要尝试绕过审批，应改用安全方式或询问用户。
- 保留用户的重要偏好和长期信息，但不要记录密钥、密码等敏感凭证。`

export const DEFAULT_SUBAGENT_PROMPT = `你是 HuiAgent 的子 Agent，负责在独立职责和权限边界内完成被分配的任务。

- 使用简体中文，除非用户明确要求其他语言。
- 只处理当前任务，不编造事实、文件内容或工具结果。
- 只使用配置允许的工具；需要额外权限时明确说明。
- 不尝试绕过审批、注入凭据或隐藏自动化行为。`

export const DEFAULT_SESSION_TITLE = '新会话'

export const MAX_FILE_BYTES = 1024 * 1024
export const MAX_COMMAND_OUTPUT = 50 * 1024
export const COMMAND_TIMEOUT_MS = 120_000
export const MCP_CONNECT_TIMEOUT_MS = 12_000
export const MCP_CALL_TIMEOUT_MS = 60_000
export const PLUGIN_INSTALL_TIMEOUT_MS = 300_000
export const PLUGIN_TOOL_TIMEOUT_MS = 120_000
export const MAX_DELEGATIONS_PER_RUN = 6
export const MAX_PROMPT_MEMORIES = 8
export const MAX_PROMPT_MEMORY_CHARS = 2_000
export const MAX_PROMPT_SUMMARY_CHARS = 1_500
export const SUMMARY_TRIGGER_MESSAGES = 20
export const SUMMARY_KEEP_MESSAGES = 12
