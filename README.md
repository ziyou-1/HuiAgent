# HuiAgent

HuiAgent 是一个本地优先的 Windows 桌面个人智能体。它支持流式聊天、会话持久化、长期记忆、本地文件与命令工具、逐次工具审批，以及 stdio / Streamable HTTP MCP Server。

远程仓库：[https://github.com/ziyou-1/HuiAgent](https://github.com/ziyou-1/HuiAgent)

## 核心能力

- **多模型配置**：内置 DeepSeek 预设，支持 OpenAI 兼容接口。
- **本地 Agent Runtime**：自行控制模型推理、工具调用、审批、结果回传和最大步数。
- **逐次工具审批**：文件读取、文件写入、PowerShell 命令、MCP 工具和记忆操作均需用户确认。
- **工作区隔离**：路径必须位于选定工作区，阻止 `..`、越界绝对路径和符号链接逃逸。
- **长期记忆**：SQLite + FTS5 trigram，支持中文检索；Agent 可主动保存、搜索、删除记忆。
- **自动摘要**：超过 20 条未摘要消息后压缩旧对话，仅保留最近 12 条原文进入上下文。
- **MCP 支持**：连接本地 stdio 服务或远程 Streamable HTTP 服务，支持 Bearer 请求头。
- **安全存储**：API Key 和 MCP 敏感配置使用 Electron `safeStorage` 加密，renderer 无法读取明文。
- **本地优先**：会话、记忆和设置保存在 `%APPDATA%\HuiAgent`，不包含云同步。

## 技术架构

```text
React 桌面界面
      │ 类型化 IPC + 流式事件
Electron 主进程
      ├─ AgentRuntime
      │    ├─ ContextBuilder：系统提示词 + 记忆 + 摘要 + 最近消息
      │    ├─ ProviderService：DeepSeek / OpenAI 兼容模型
      │    ├─ ApprovalManager：逐次工具审批
      │    ├─ MemoryService：长期记忆与全文检索
      │    └─ McpManager：stdio / Streamable HTTP
      ├─ SQLite：会话、消息、记忆、配置
      └─ safeStorage：密钥加密
      │
外部资源：模型 API、工作区文件、PowerShell、MCP Server
```

HuiAgent 不复用 Codex、Claude Code 或其他完整 Agent 执行系统。底层复用 AI SDK、MCP SDK、Electron 与 SQLite，Agent Loop、审批、上下文、记忆和产品界面均为本项目实现。

## 开发环境

- Windows 10/11 x64
- Node.js 24 或更高版本
- npm 11 或更高版本

```powershell
npm install
npm run dev
```

首次启动会创建一个空白会话。打开“设置 → 模型”填写 DeepSeek API Key，随后可配置工作区和 MCP Server。

## 模型配置

DeepSeek 默认参数：

```text
Base URL: https://api.deepseek.com/v1
Model: deepseek-chat
```

也可以填写任意兼容 `/chat/completions` 的服务。保存后点击“测试连接”可验证 Base URL、模型名和 API Key。

## 工作区与工具

选择工作区后启用以下内置工具：

| 工具 | 权限 | 限制 |
| --- | --- | --- |
| `list_directory` | 读取 | 最多 300 个条目，递归深度 3 |
| `read_file` | 读取 | 单个文件最大 1 MB |
| `write_file` | 写入 | 单个文件最大 1 MB |
| `run_command` | 执行 | PowerShell，超时 120 秒，输出截断至 50 KB |

所有工具调用都会暂停，并在界面显示参数、风险级别和“允许本次 / 拒绝”按钮。

## MCP 配置

### 本地 stdio

```text
名称: 文件系统
连接方式: stdio
启动命令: npx
参数:
-y
@modelcontextprotocol/server-filesystem
D:\Projects
```

环境变量和 HTTP 请求头使用 `KEY=value` 格式，每行一个。编辑已有 Server 时留空敏感字段会保留原值。

### 远程 HTTP

填写 Streamable HTTP MCP URL，并在请求头中添加例如：

```text
Authorization=Bearer your-token
```

首版不包含 OAuth 流程。

## 数据与安全

- 数据库：`%APPDATA%\HuiAgent\huiagent.db`
- API Key：Windows DPAPI 加密后保存在数据库
- renderer：开启 `contextIsolation` 与 `sandbox`，关闭 `nodeIntegration`
- IPC：只暴露白名单方法，文件路径在主进程再次校验
- 工具：每次调用必须审批，不提供永久放行

请勿在公开仓库、日志或截图中提交真实 API Key。

## 测试与构建

```powershell
npm run lint
npm run typecheck
npm test
npm run test:e2e
npm run build
npm run dist
```

安装包输出到 `release/HuiAgent-0.1.0-x64.exe`。当前版本未做代码签名，Windows SmartScreen 可能显示未知发布者提示。

E2E 测试会启动本地 Mock OpenAI 服务，验证首次配置、流式回复、记忆工具审批和本地持久化，不需要真实 API Key。

## 当前边界

- 仅支持 Windows x64、单用户和本地数据
- 不包含文档知识库、向量检索、语音、移动端、云同步或自动更新
- 不包含 MCP OAuth
- 安装包未签名
