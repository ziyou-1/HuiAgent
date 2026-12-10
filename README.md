# HuiAgent

HuiAgent 是一个本地优先的 Windows 桌面个人智能体。它支持流式聊天、会话持久化、长期记忆、可配置子 Agent 与嵌套委派、本地文件与命令工具、三档会话权限、stdio / Streamable HTTP MCP Server，以及一台由 Hyper-V 承载、可持久保存的独立 Windows Agent 电脑。

远程仓库：[https://github.com/ziyou-1/HuiAgent](https://github.com/ziyou-1/HuiAgent)

## 核心能力

- **多模型配置**：内置 DeepSeek 预设，支持 OpenAI 兼容接口，并可导入、同步本机 Magpie 的全部模型。
- **会话级模型选择**：每个会话可独立选择模型并持久化；切换会话不会互相覆盖。
- **会话级思考档位**：输入框可选默认、不思考、最少、低、中、高、更高或最大。默认不发送推理参数；其他档位通过 OpenAI 兼容接口发送 `reasoning_effort`，仅在上游模型支持时使用。
- **跨会话并发**：不同会话可以同时运行；同一会话一次只执行一个任务，运行状态和审批按会话隔离。
- **文件夹式会话列表**：侧栏按工作区文件夹分组，同一文件夹可保存多个会话；每个会话显示“未开始 / 执行中 / 已完成 / 失败 / 停止 / 中断”状态及当前执行步骤，状态持久化到本地数据库。
- **输入框工作台**：输入框内置 `+` 功能菜单、`@` 工作区文件引用和 `/` 指令/工具入口，可添加附件、设置会话目标、切换计划模式、压缩上下文、导出会话和提交本地反馈。
- **本地 Agent Runtime**：自行控制模型推理、工具调用、审批和结果回传，持续执行到完成、失败或用户停止。
- **可配置子 Agent**：每个子 Agent 可独立绑定 Provider、模型、默认工作区、工具白名单和私有记忆，并可单独新建会话；子 Agent 的单个会话也可以选择其他文件夹。
- **嵌套委派**：固定根 Agent 通过 `delegate_to_agent` 串行调用子 Agent；每次委派保存为可展开的子会话，只向父 Agent 回传最终结果。
- **三档对话权限**：每个会话可在“请求批准”“帮我批准”“完全访问”之间切换，后端按权限矩阵强制执行。
- **独立 Agent 电脑**：默认通过 Hyper-V 虚拟机提供隔离的 Windows 桌面，内嵌约 5 FPS 画面，支持启动、保存、重启、初始快照和手动接管。
- **窗口级视觉观察**：`computer_observe` 默认只截取目标窗口，最长边 1600px，并返回最多 700 个 UIA 控件、窗口列表和 `snapshotId`；读取观察免审批。
- **可验证 GUI 控制**：`computer_act` 使用快照内的 elementId 或归一化坐标，动作后自动返回新截图、新快照和 `verification`。每批最多 5 个动作，提交或未知风险动作必须单步执行。
- **当前 Windows 原生控制**：用户显式确认后，HuiAgent 通过本机 CUA Driver 直接控制窗口、元素、鼠标键盘、剪贴板和应用启动；宿主控制不再经过 PowerShell。
- **紧急停止**：全局快捷键 `Ctrl+Alt+Shift+H` 取消当前任务、退出手动接管并阻止后续自动输入。
- **工作区隔离**：`ask` / `auto` 默认阻止越界路径，外部路径必须逐次批准；`full` 才解除路径限制。
- **长期记忆**：SQLite + FTS5 trigram，支持中文检索；Agent 可主动保存、搜索、删除记忆。
- **自动摘要**：超过 20 条未摘要消息后压缩旧对话，仅保留最近 12 条原文进入上下文；长任务运行中每 20 个模型步骤也会生成检查点摘要。当前运行的任务文本和原始附件始终作为固定锚点保留，不会因最近消息轮换而丢失。
- **MCP 支持**：连接本地 stdio 服务或远程 Streamable HTTP 服务，支持 Bearer 请求头。
- **外部插件**：可从 npm、Git 或本地文件夹安装插件，支持启停、重载、卸载和工具审批；兼容 DeepSeek Harness 的工具 / 系统提示词插件。
- **技能系统**：从本地文件夹或 GitHub 安装 `SKILL.md` 技能包，支持按需加载说明、读取 references/assets，并在审批后运行 Python、Node 或 PowerShell 脚本。
- **联网与浏览器**：内置网页搜索、网页抓取、SSRF/私有网络防护和 Playwright 隔离 Edge；每个工作区使用独立持久浏览器配置。
- **对话外链**：助手回复、用户消息和工具输出中的 HTTP/HTTPS 链接均可点击，并通过系统默认浏览器打开。
- **代码智能**：内置 LSP 客户端与 TypeScript/JavaScript 语言服务器，可在能力页安装 Python、Go、Rust 语言服务器。
- **Office 与图片**：支持 DOCX/XLSX/PPTX/PDF 读取、创建、编辑和页面渲染，以及图片读取和 OpenAI 兼容图像生成。
- **本地音频识别**：支持上传 MP3/WAV/M4A/FLAC 等音频，由本机 Faster-Whisper 输出带时间戳文本、语言、BPM 与逐拍时间点；模型本身不支持音频输入时，子 Agent 也能通过 `audio_analyze` 工具完成识别。
- **持久终端与 Git**：提供 PTY 优先的终端会话、后台任务，以及 Git 状态、差异、提交和 worktree 工具。
- **视频剪辑 CutAgent**：内置视频子 Agent，通过本机 Cut Bridge 调用 Autovideo，完成素材导入、预览、报价、生产、评估与返工；成片保存到 CutAgent 工作区 `outputs/YYYY-MM-DD/`。
- **视频创作 VideoCreatorAgent**：内置视频子 Agent，通过 Trendlume 从主题或文案生成脚本、分镜、配音与成片；导出前强制完成技术检查和内容合规检查。
- **能力清单**：在“设置 → 能力”查看内置工具、可扩展能力、当前 MCP/插件/技能/子 Agent 状态和安装入口。
- **安全存储**：API Key 和 MCP 敏感配置使用 Electron `safeStorage` 加密，renderer 无法读取明文。
- **D 盘本地优先**：程序、数据库、缓存、日志、截图、ISO、VHDX、检查点和备份统一位于 `D:\HuiAgent`，不包含云同步。

## 技术架构

```text
React 桌面界面
      │ 类型化 IPC + 流式事件
Electron 主进程
      ├─ AgentRuntime
      │    ├─ AgentProfileService：根/子 Agent 配置、Provider、工作区与工具白名单
      │    ├─ Delegation：父子 Run 树、嵌套子会话、取消传播与结果回传
      │    ├─ ContextBuilder：系统提示词 + 记忆 + 摘要 + 最近消息
      │    ├─ ProviderService：DeepSeek / OpenAI 兼容模型
      │    ├─ ApprovalManager：逐次工具审批
      │    ├─ MemoryService：长期记忆与全文检索
      │    ├─ AttachmentService：附件暂存、文本/图片/Office 提取与会话存储
      │    ├─ SessionExport / Feedback：会话 ZIP 导出与本地反馈
      │    ├─ McpManager：stdio / Streamable HTTP
      │    ├─ PluginManager：外部插件、DSH 兼容层、工具与提示词注入
      │    ├─ SkillManager：SKILL.md、资源读取、脚本执行与按需加载
      │    ├─ TrendlumeRuntime：视频创作 API、FFmpeg 质检与审核闸门
      │    ├─ BrowserManager：Playwright 隔离 Edge、页面快照与截图
      │    ├─ WebService：搜索、网页抓取与网络地址策略
      │    ├─ LspManager：语言服务器、诊断、定义、引用与符号
      │    ├─ OfficeManager：Office/PDF 桥、转换与页面渲染
      │    ├─ ImageManager：多模态图片读取与图像生成
      │    ├─ TerminalManager：PTY、持久终端与后台任务
      │    ├─ GitManager：状态、差异、提交与 worktree
      │    └─ ComputerManager：Hyper-V、CUA Driver、虚拟机桌面桥、截图与动作审批
      ├─ CUA Driver：当前 Windows 的原生窗口、UIA、输入、剪贴板与浏览器控制
      ├─ PowerShell/.NET Desktop Bridge：仅用于隔离虚拟机的窗口截图与输入
      ├─ SQLite：根/子 Agent、会话、消息、记忆、配置
      ├─ safeStorage：密钥、桥 Token 与自动登录密码加密
      └─ D:\HuiAgent：App / Data / VM / ISO / Downloads / Plugins / Skills / Runtimes / Browser / Terminal / Artifacts / Temp / Backups
      │
外部资源：模型 API、工作区文件、PowerShell、MCP Server、Trendlume
```

HuiAgent 不复用 Codex、Claude Code 或其他完整 Agent 执行系统。底层复用 AI SDK、MCP SDK、Electron 与 SQLite，Agent Loop、审批、上下文、记忆和产品界面均为本项目实现。

## 子 Agent 与委派

HuiAgent 将 Agent 拆成三层：

- **Agent 配置**：`HuiAgent` 是固定根编排者；用户可在“设置 → 智能体”创建子 Agent，分别指定 Provider、模型、工作区、系统提示词和工具白名单。
- **会话**：根 Agent 和每个子 Agent 都有自己的侧栏工作区；普通会话按工作区文件夹分组，同一文件夹可包含多个会话。子 Agent 可完全独立使用，但独立运行时不能继续委派。
- **运行实例**：根 Agent 调用 `delegate_to_agent` 时，会为本次任务创建一条隐藏的委派子会话和一个挂在根 Run 下的子 Run。

委派规则：

- 父 Agent 只传递任务目标、必要资料和期望输出，不继承父会话历史。
- 子 Agent 使用自己的模型、工作区、工具和私有记忆，只把最终结果回传给父 Agent。
- 子 Agent 继承父会话的权限模式，工具审批仍按该模式生效；停止根任务会取消其子任务。
- 不允许递归委派。普通任务不会因为步数较多而自行停止；服务端会识别相同调用、相同读取结果和“参数在变但输出不变”的循环，并在单次运行超过 500 个模型步骤或 2 小时时熔断。触发后必须以明确错误结束，不能继续静默重试。
- 委派子会话可从工具卡“转为独立会话”，之后进入对应子 Agent 的侧栏工作区继续聊天。

委派会话固定使用隔离 Agent 虚拟机，不能继承根会话的“当前 Windows”目标；转为独立会话后仍需按现有双重确认流程切换目标。

## 视频剪辑 CutAgent

HuiAgent 与 Autovideo 保持独立部署。根 Agent 首次把视频任务委派给内建 `CutAgent` 时，会按需创建子 Agent 配置，并启动受 Token 保护的本地 Autovideo Cut Bridge；也可以从“设置 → 智能体”的 CutAgent 模板直接创建后独立使用。

前置条件：

- Autovideo 位于 `D:\Projects\Autovideo`，或在“设置 → 视频”改为其他目录。
- 已在 Autovideo 执行 `npm install` 与 `npm run build`，存在 `dist/main.js`。
- FFmpeg/FFprobe 可用；使用 BullMQ 队列时 Redis 可用。
- HuiAgent 首次启动视频服务时会把随机 Token 加密保存到本机数据库，只允许连接 `127.0.0.1` 或 `localhost`。

默认行为：

- 首次视频工具调用自动启动 Autovideo；连续空闲 10 分钟后停止，可在设置中调整。
- 有视频任务运行时关闭主窗口只隐藏到托盘。显式退出 HuiAgent 后 Autovideo 可继续完成当前任务，下次启动会补发聊天结果和未发送通知。
- 计划中的费用明细仅作展示，不参与执行审批；无论金额或报价置信度如何，计划生成后都可自动执行。素材上传和取消仍需逐次确认。
- 字幕关键词高亮：`outputProfile.subtitleHighlightKeywords` 非空时，Autovideo 会在 ASS 字幕中把匹配词渲染为 `subtitleHighlightColor`（默认 `#FFD84D` 金黄色），词后自动恢复正文颜色；对上传的 SRT 同样生效。
- 最终成片硬链接或复制到 CutAgent 工作区 `outputs/YYYY-MM-DD/`，预览保存在 HuiAgent 产物目录。

CutAgent 工具包括：`cut_service_status`、`cut_import_assets`、`cut_list_assets`、`cut_list_voices`、`cut_plan_production`、`cut_plan_rework`、`cut_execute_plan`、`cut_query_job`、`cut_list_jobs`、`cut_evaluate_job` 和 `cut_cancel_job`。音色列表直接读取 Autovideo 当前 TTS 服务；ComfyUI 模式下与 `DLFCosyVoiceTTS` 节点选项保持一致。HuiAgent 不调用 Autovideo 自带的 LLM Agent。

CutAgent 还会在 `cut_evaluate_job` 中附加本地深度质量审计：黑帧、冻结、亮度跳变、运动强度、镜头节奏、音频削波和静音比例，并返回关键帧与返工建议。

## 视频创作 VideoCreatorAgent

`VideoCreatorAgent` 把“创作、成片检查、合规检查”合并为一个内置子 Agent，适合从主题、文案或商品资料直接生成可交付短视频。它可以由根 Agent 通过 `delegate_to_agent` 调用，也可以从侧栏独立新建会话使用。

与 `CutAgent` 的分工：

- `CutAgent` 面向已有素材的自动化剪辑、报价、生产与返工，底层使用 Autovideo。
- `VideoCreatorAgent` 面向从零生成脚本、分镜、配音和成片，底层使用 Trendlume。
- 两者都不会调用上游产品自带的 LLM Agent；模型推理和工具编排仍由 HuiAgent 完成。

前置条件：

- Trendlume 运行在回环地址，默认 `http://127.0.0.1:8000`；只允许 `localhost`、`127.0.0.1` 和 `::1`。
- 在“设置 → 视频”填写 Trendlume 服务地址、项目目录和输出工作区，并可执行连接测试。
- 本机 `ffmpeg` 与 `ffprobe` 可用。它们用于校验成片文件、音视频流、时长、画幅，并抽取关键帧。

导出规则：

- 最终成片必须是 Trendlume 任务中的 `final_video` 产物。
- 同一会话、同一任务、同一 Job 和同一产物，必须同时通过技术检查与内容合规检查，才允许导出。
- 技术检查校验文件完整性、SHA-256、音视频流、时长和画幅；合规检查重新读取任务、分镜、来源和营销用语。
- 成片写入 VideoCreatorAgent 工作区 `outputs/YYYY-MM-DD/`，并生成 `.review.json` 审计报告。
- 第一版不自动发布到第三方平台，只负责生成、审核和导出。
- 字幕关键词高亮：`trendlume_create_video` 支持 `subtitleHighlightColor` 和 `subtitleHighlightKeywords`，Trendlume 在 ASS 字幕中按关键词插入颜色标签；留空时不启用。
- 只有 `VideoCreatorAgent` 会话显示右侧任务栏；其他 Agent 不显示该入口。
- 右侧栏按当前会话隔离，只列出该会话创建并持久化关联的 Trendlume 任务，再嵌入对应任务详情页；不会展示整个工作台或其他会话的项目与任务。
- Trendlume 工作台地址可在“设置 → 视频”中修改，默认 `http://127.0.0.1:3001`。

VideoCreatorAgent 工具包括：`trendlume_status`、`trendlume_list_projects`、`trendlume_get_task`、`trendlume_create_video`、`trendlume_approve_task`、`trendlume_start_production`、`trendlume_get_job`、`trendlume_retry_scene`、`trendlume_check_artifact`、`trendlume_check_compliance` 和 `trendlume_export`。

## 共享视频工作室工具

`CutAgent` 与 `VideoCreatorAgent` 共用一组视频工作室工具，用于把“像 PPT、卡帧、闪、没声音、镜头语言散”的问题前置到规划和验收阶段：

- `video_list_shot_recipes`：查询镜头配方卡，覆盖钩子、产品揭示、功能证明、UI 演示、匹配剪辑、甩镜、一镜到底、数据打点和 CTA。
- `video_suggest_shot_plan`：按主题、平台和时长生成镜头计划，包含镜头配方、时长、相机、转场、声音和文字提示。
- `video_analyze_reference`：拆解参考片的镜头长度、切点、静止比例、黑场、冻结、音量、静音比例和估计 BPM。
- `video_audit_quality`：对本地成片做深度质量审计，输出分数、问题列表、返工建议和关键帧。
- `motion_get_template`：返回自包含 HTML 动效模板，内置 `window.__seek(timeMs)` 逐帧接口。
- `motion_render_html`：把 HTML 动效逐帧渲染成 MP4，适合片头、转场、数据图、动态字和 UI 演示；渲染后可通过 `cut_import_assets` 导入 Autovideo。
- `remotion_render`：将口播原片、可选独立音频与分镜文案渲染为带动态字和原片竖屏画中画的成片。在“设置 → 视频”选择 Remotion 工程目录，并在该目录运行 `npm install`。传入工作区内的 `sourceVideo`、`script.scenes`（`fromMs`/`toMs` 是原片时间轴）、可选 `audio`、`speed`（如 `1.25`），输出到工作区的 `remotion-output/`；可直接交付，也可再用 `cut_import_assets` 导入。

`trendlume_check_artifact` 同样会附加深度质量审计，供 VideoCreatorAgent 在导出前判断是否返工。

## 开发环境

- Windows 10/11 x64
- Node.js 24 或更高版本
- npm 11 或更高版本

```powershell
npm install
npm run dev
```

首次启动会创建一个空白会话。打开“设置 → 模型”填写 DeepSeek API Key，随后可配置工作区、MCP Server、外部插件和技能。

## 模型配置

DeepSeek 默认参数：

```text
Base URL: https://api.deepseek.com/v1
Model: deepseek-chat
```

也可以填写任意兼容 `/chat/completions` 的服务。保存后点击“测试连接”可验证 Base URL、模型名和 API Key。

### 复用 Magpie 模型

如果本机正在运行 Magpie，打开“设置 → 模型”，点击“导入全部 Magpie 模型”。HuiAgent 会读取 `~/.config/magpie/gateway.json` 和本地调用密钥，把当前可用模型全部写入本地数据库，并允许选择一个作为默认模型。

- 输入框的 `+` 菜单中可切换模型，选择结果保存到当前会话。
- 应用启动时会静默同步已导入的 Magpie 模型；也可在输入框模型面板或模型设置中点击“同步”手动刷新。
- Magpie 停止运行时，HuiAgent 仍会保留上次同步的模型目录和默认模型，恢复 Magpie 后再同步即可。

- Magpie 调用密钥只在 Electron 主进程读取，随后通过 `safeStorage` 加密保存。
- HuiAgent 仅连接本机回环地址，不读取或展示 Magpie 中各个上游 Provider 的原始密钥。
- Magpie 网关地址变化后，重新执行一次导入即可更新 Base URL。
- HuiAgent 请求带有 `User-Agent: HuiAgent/0.1.0`，Magpie 的使用统计可将其识别为独立客户端。它不是 Magpie 内置的 Agent 插件，也不会出现在 Magpie 自己的 Agent 注册表中。

## 工作区与工具

选择工作区后启用以下内置工具：

| 工具 | 权限 | 限制 |
| --- | --- | --- |
| `list_directory` | 读取 | 最多 300 个条目，递归深度 3 |
| `read_file` | 读取 | 单个文件最大 1 MB |
| `write_file` | 写入 | 只创建新文件；已有文件不可覆盖，单个文件最大 1 MB |
| `apply_patch` | 写入 | 修改现有文件的首选方式；上下文必须精确匹配，单次最多 40 个文件 |
| `run_command` | 执行 | PowerShell，超时 120 秒，输出截断至 50 KB |
| `todo_write` | 读取 | 不依赖工作区；维护多步骤任务清单，最多一个进行中事项 |
| `ask_user_question` | 读取 | 不依赖工作区；暂停任务，等待用户选择或自由回答 |

### Codex 式文件编辑

HuiAgent 采用与 Codex 相同的核心编辑流程：

- 先读取目标文件和必要上下文，再生成最小补丁。
- 修改已有文件必须使用 `apply_patch`；`write_file` 只能创建新文件。
- 小于补丁适合单次完成，较大文件先创建最小骨架，再用多个小补丁逐段补全。
- 补丁上下文不匹配时重新读取目标区域，不用整文件覆盖规避。
- 补丁完成后运行最相关的测试或构建；不重复读取刚刚确认的文件。
- 不使用 PowerShell 重定向、`Set-Content`、`Out-File` 或 `sed` 绕过编辑工具。

运行时不会设置固定的主生成 token 上限。工具参数 JSON 被截断时，HuiAgent 会把错误作为可恢复的工具结果返回给模型，并提示改用 `apply_patch` 分段完成，而不是直接终止整个会话。

HuiAgent 从工作区、Git 仓库根目录以及当前工具实际访问的子目录加载 `AGENTS.md`；更接近目标文件的规则优先，但不得覆盖系统安全策略和用户明确指令。

扩展能力工具按工作区和当前设置动态加载：

| 能力 | 工具 | 说明 |
| --- | --- | --- |
| 联网 | `web_search`、`web_fetch` | 搜索公开网页并抓取页面文本；默认阻止本机、回环和私有网络地址 |
| 浏览器 | `browser_navigate`、`browser_snapshot`、`browser_act`、`browser_screenshot`、`browser_tabs`、`browser_console`、`browser_network` | 在独立 Edge 配置中导航、定位元素、点击、填写、截图和读取控制台/网络记录 |
| 代码智能 | `lsp_diagnostics`、`lsp_definition`、`lsp_references`、`lsp_hover`、`lsp_symbols`、`lsp_workspace_symbols`、`lsp_restart` | 读取编译器诊断和代码符号，不修改文件 |
| Office | `office_inspect`、`office_read`、`office_create`、`office_edit`、`office_convert`、`office_render` | 读取或生成 DOCX/XLSX/PPTX/PDF；转换和渲染需要 LibreOffice 与 Office 运行时 |
| 图片 | `read_image`、`generate_image` | 将图片放入多模态上下文，或调用 OpenAI 兼容图像接口生成图片 |
| 终端 | `terminal_open`、`terminal_write`、`terminal_read`、`terminal_list`、`terminal_close`、`job_start`、`job_output`、`job_stop` | 持久 PTY 会话和后台任务；原生 PTY 不可用时降级为管道模式 |
| Git | `git_status`、`git_diff`、`git_log`、`git_blame`、`git_stage`、`git_unstage`、`git_commit`、`git_worktree_*` | 查看仓库状态、暂存、提交和管理 worktree |

### 输入框快捷操作

输入框左下角的 `+` 打开功能菜单，包含：

- **添加文件**：选择本地文件作为下一条消息的附件。
- **设置目标**：为当前会话保存最多 4000 字的长期目标，并加入后续轮次的系统上下文。
- **计划模式**：进入只读分析状态，只允许读取、搜索和制定方案；切换运行中的会话会被拒绝。
- **压缩上下文**：手动把较早消息整理成摘要，原始消息仍保留在数据库中；没有可压缩内容或摘要失败时会明确提示。
- **导出会话**：选择目标路径生成 ZIP，包含 `session.json`、`messages.json`、`conversation.md` 和 `attachments/`。
- **提交反馈**：把反馈保存为 `D:\HuiAgent\Data\feedback` 下的本地 JSON，不包含对话、附件或密钥。
- **权限、模型、日志目录**：切换当前会话权限和模型，或打开本地日志目录；任务运行期间权限、模型、目标和计划模式均不可修改。

附件规则：

- 单条消息最多 5 个附件，单个文件不超过 20 MB（视频 1 GB、音频 256 MB），总计不超过 50 MB。
- 支持文本、代码和常见配置文件；图片会转换为最多 2048×2048 的 PNG 并作为多模态内容；PDF、DOCX、XLSX、PPTX 会提取文本。
- 音频支持 MP3、WAV、M4A、AAC、FLAC、OGG、OPUS、WMA。即使当前模型不支持音频输入，也可由本机 `audio_analyze` 工具完成转写、时间戳和节拍分析。
- 文本附件最多读取 256 KB，文档提取最多保留 100000 字符，超出部分会标注“内容已截断”。
- 附件按会话存储在 `D:\HuiAgent\Data\attachments\<会话 ID>`，删除会话时会同步清理；未发送的暂存附件 24 小时后自动清理。

音频识别默认使用 `D:\HuiAgent\Runtimes\audio` 下的 Python 运行时和 Faster-Whisper 模型，全程不把音频上传到第三方。可用环境变量 `HUIAGENT_AUDIO_PYTHON`、`HUIAGENT_WHISPER_MODEL`、`HUIAGENT_AUDIO_SCRIPT` 分别覆盖 Python、模型和脚本路径；FFmpeg 可用 `FFMPEG_PATH` / `FFPROBE_PATH` 指定。歌曲识别结果可能有误，引用歌词前应结合原音频核对。

`@` 会在当前会话工作区中搜索可附件化的文件，最多展示 20 个匹配项；选择后作为附件引用加入下一条消息。搜索跳过 `.git`、`node_modules`、`dist`、`release` 等目录，主进程会再次校验路径必须位于当前工作区。

`/` 会列出内置指令和当前会话实际可用的工具：

| 指令 | 作用 |
| --- | --- |
| `/goal` | 设置或编辑会话目标 |
| `/plan` | 进入或退出计划模式 |
| `/compact` | 手动压缩上下文 |
| `/attach` | 选择附件 |
| `/export` | 导出会话 ZIP |
| `/feedback` | 打开本地反馈表单 |
| `/技能名称` | 插入“使用技能「技能名称」：”提示，继续输入具体任务 |

已启用且加载成功的技能会以技能名称出现在 `/` 菜单中，可按名称或描述过滤，例如 `/grilling`。选择技能后会插入“使用技能「grilling」：”前缀，随后输入具体任务即可；模型会通过 `load_skill` 读取完整说明。禁用或加载失败的技能不会显示。

选择工具后会显示基于工具 JSON Schema 的参数表单；对象和数组使用 JSON 输入。直接调用仍受当前会话权限、计划模式、子 Agent 工具白名单和审批流程约束，不会绕过服务端安全检查。

### 对话权限

每个会话独立保存权限模式，新会话和旧版本迁移后的会话默认使用“请求批准”。可在输入框 `+` 菜单的“权限”面板中切换；任务运行期间不能修改，后端会拒绝绕过界面的并发修改。

| 操作 | 请求批准 `ask` | 帮我批准 `auto` | 完全访问 `full` |
| --- | --- | --- | --- |
| 工作区内读取 | 自动 | 自动 | 自动 |
| 工作区内写入 | 逐次批准 | 自动 | 自动 |
| 工作区外读取或写入 | 逐次批准 | 逐次批准 | 自动 |
| PowerShell、MCP、插件、技能脚本 | 逐次批准 | 逐次批准 | 自动 |
| 记忆写入或删除 | 逐次批准 | 逐次批准 | 自动 |
| 电脑观察 | 自动 | 自动 | 自动 |
| 安全电脑动作 | 逐次批准 | 自动 | 自动 |
| 提交或无法判定风险的电脑动作 | 逐次批准 | 逐次批准 | 自动 |

“完全访问权限”需要二次确认，并在界面上保持红色高风险状态。它不会自动切换当前电脑目标：从 Agent 虚拟机切到当前 Windows 仍需用户完成双重确认。委派子会话继承根会话的权限模式，但仍受子 Agent 的工具白名单限制。

电脑观察始终免审批。在“请求批准”模式下，`computer_act` 动作组会展示可读摘要并等待批准；在“帮我批准”模式下仅提交或未知风险动作等待批准，安全动作自动执行。

## 扩展能力

“设置 → 能力”集中管理以下运行时、凭据和状态。安装均由用户发起，模型不能自行下载或安装软件。

### 网页搜索、抓取与浏览器

- 搜索供应商支持 DuckDuckGo、SearXNG、Brave Search 和 Tavily。DuckDuckGo 无需密钥；SearXNG 需要可访问的实例地址；Brave 和 Tavily 的密钥使用 `safeStorage` 加密保存。
- `web_fetch` 只接受 HTTP/HTTPS，最多跟随 5 次重定向，限制响应为 2 MiB，并默认拒绝本机、回环、链路本地和私有网络地址。
- 只有显式勾选“允许访问本机与内网地址”后，`web_fetch` 和浏览器才会放行这些地址。
- 浏览器使用 Playwright 启动 Microsoft Edge，默认无头运行，并在 `D:\HuiAgent\Browser\Profiles\<工作区哈希>` 保存独立的持久配置。需要观察窗口时可设置 `HUIAGENT_BROWSER_HEADLESS=false`。
- 页面快照最多返回 250 个可见交互元素；动作通过快照 `ref` 定位。浏览器在应用退出时关闭，不会继承 Codex 或系统浏览器的登录状态。

### 语言服务器与 Office

- TypeScript/JavaScript 语言服务器随应用提供。Python、Go、Rust 语言服务器可在能力页安装，分别依赖本机 Python、Go 和 rustup。
- Python 语言服务器使用 `D:\HuiAgent\Runtimes\lsp-python` 下的独立虚拟环境，并安装 `python-lsp-server`。
- Office 文档运行时安装 `python-docx`、`openpyxl`、`python-pptx`、`pypdf`、`pdfplumber`、`Pillow` 和 `pypdfium2`，用于读写和 PDF 页面渲染。
- 将 Office 文件转换为 PDF 或进行高保真页面渲染还需要本机 LibreOffice。可通过 `HUIAGENT_LIBREOFFICE_PATH` 指定 `soffice` 路径。
- 能力页会把缺失依赖标记为“需要修复”，并在运行时检查 Python 包或语言服务器是否真正可导入，而不是只看可执行文件是否存在。

### 图像、终端与 Git

- `read_image` 支持 PNG、JPEG、WebP 和 GIF，把缩放后的图片作为多模态附件返回；单个文件上限 20 MiB。近似全黑或纯色的图片会附带质量警告，提示模型不要继续微调裁剪坐标。
- `generate_image` 使用“设置 → 能力 → 图像生成”中配置的 OpenAI 兼容 Base URL、模型和密钥。密钥加密保存，生成操作按会话权限审批并可能产生接口费用。
- 终端优先使用 `node-pty`。如果当前 Electron ABI 无法加载原生模块，会明确降级到管道模式；两种模式都支持后台任务、增量读取输出和终止。
- 终端和后台任务在应用退出时终止，运行记录可在能力页查看；应用不会在退出后继续托管任务。
- Git 工具要求目标目录是 Git 仓库，并使用系统 `git`。提交不会自动推送到远程；worktree 创建和删除由模型工具或用户显式操作触发。

## Agent 电脑

侧栏“Agent 电脑”提供一台持久化的 Windows 虚拟机，默认与当前 Windows 桌面隔离。

首次使用步骤：

1. 点击“启用 Hyper-V”，在 UAC 提示中确认；如果要求重启，请重启后回到同一页面。
2. 将 Windows 10/11 x64 ISO 放入 `D:\HuiAgent\ISO`，点击“选择 Windows ISO”。
3. 点击“创建”。HuiAgent 会创建 Gen 2 虚拟机、4 vCPU、8 GB 起始内存、80 GB 动态 VHDX、Secure Boot、vTPM、1920×1080，并打开 VMConnect。
4. 在 VMConnect 中完成 Windows 安装并创建管理员账号。
5. 回到 HuiAgent 输入一次虚拟机管理员凭据。程序会在来宾系统中创建专用 `HuiAgent` 用户、配置 `192.168.240.2` 内网地址、自动登录和交互式桌面桥任务，并创建 `HuiAgent-Clean` 检查点。

### 当前 Windows 的原生 CUA 控制

“当前 Windows”目标不再启动 PowerShell 桌面桥。安装包会自带 CUA Driver，并使用独立命名管道启动一个私有驱动实例。HuiAgent 按以下顺序寻找 `cua-driver.exe`：

1. 环境变量 `HUIAGENT_CUA_DRIVER`。
2. HuiAgent 资源目录中的 `cua-driver.exe`（安装后位于 `D:\HuiAgent\App\resources\cua-driver.exe`）。
3. 本机 OpenMausBot 安装目录 `%LOCALAPPDATA%\Programs\openmausbot\resources\cua-driver.exe`。
4. 常见的 OpenMausBot / MausBot 安装目录。

当前 Windows 的观察与动作通过一个持久化的 MCP stdio 连接直接调用 CUA Driver 的 `list_windows`、`get_window_state`、`click`、`type_text`、`press_key`、`scroll`、`drag`、`launch_app`、`clipboard_read/write` 等原生工具，不会为每一帧或每个动作启动新的脚本进程。优先使用后台 UIA/PostMessage；目标确实不接受后台输入时才自动切到前台并恢复原前台窗口。启动应用后会根据新窗口、进程、标题和前台变化自动定位目标窗口，不需要脚本轮询。

随包分发的 CUA Driver 及 OpenMausBot 许可与 NOTICE 位于 `resources/licenses`。

Hyper-V 网络为 `HuiAgent-Internal`，NAT 网段 `192.168.240.0/24`；宿主为 `192.168.240.1`，虚拟机为 `192.168.240.2`。虚拟机磁盘、配置、保存状态和检查点都位于 `D:\HuiAgent\VM`。虚拟机内部的 Windows 系统盘显示为虚拟 C 盘，但底层 VHDX 不落宿主 C 盘。

安全边界：

- 默认目标是隔离虚拟机。切换到“当前 Windows”必须连续确认两次，切换后聊天与电脑页面都会持续显示红色警示。
- 模型不能修改电脑目标；目标只能由 renderer 发起、由主进程校验确认值后写入会话。
- 手动接管期间 HuiAgent 自动电脑输入暂停；用户可直接在内嵌画面中操作鼠标和键盘。
- `Ctrl+Alt+Shift+H` 是全局紧急停止。恢复自动输入需要用户显式点击恢复。
- 当前 Windows 使用本机私有命名管道连接 CUA Driver；虚拟机桌面桥只提供 `/health`、`/observe`、`/act`、`/frame`，使用随机 Bearer Token，并只接受宿主回环地址或 `192.168.240.1`。

桌面控制循环参考 OpenMausBot 的核心思路：

1. `computer_observe` 先读取当前窗口或指定窗口，得到窗口截图、控件树和 `snapshotId`。
2. 模型先聚焦正确窗口，再使用同一快照里的 `elementId` 或截图归一化坐标执行动作。
3. 快照 ID 不匹配时 CUA Driver 拒绝动作并要求重新观察，避免在过期画面上盲点。
4. 动作组执行后自动观察新前景窗口，返回新截图、新快照以及窗口是否切换、UI 是否变化。
5. 模型根据 `verification` 决定继续、重新观察或停止，不再把 PowerShell/Win32 当作 GUI 失败后的绕过手段。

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

## 外部插件

打开“设置 → 插件”，可以：

- 输入 npm 包名、Git 地址或 `github:user/repo` 安装注册表插件。
- 选择包含 `package.json` 的本地文件夹安装开发中的插件。
- 启用、停用、重新加载或卸载插件。
- 查看插件提供的工具、提示词段和加载错误。

插件安装到 `D:\HuiAgent\Plugins`，安装和更新使用 npm。需要本机可用的 Node.js/npm；依赖安装脚本默认禁用。

### DeepSeek Harness 插件兼容范围

HuiAgent 会识别带 `dsh.bundle` 的 DSH 插件包，并注入一层轻量兼容模块：

- 支持 `ctx.tools.register(...)`、`defineTool(...)` 注册的工具。
- 支持 `ctx.systemPrompt.section(...)`、`context(...)` 和 `variable(...)` 注入的系统提示词、动态上下文与变量。
- 支持 ESM 和 CommonJS 两种插件入口；`defineTool` 会校验输入和输出 schema。
- 支持常见的 `ctx.effect(...)`、`ctx.on(...)`、`ctx.inject(...)` 和日志接口。
- `ctx.inject(...)` 或插件导出的 `inject` 声明了 `settings`、`llm`、`agents` 等未提供服务时会明确报错；`connection`、`commands` 只是占位接口，实际调用也会报错，不会静默假装成功。
- DSH 工具插件至少包含 `package.json`、JavaScript 入口和 `dsh.bundle` 声明。

HuiAgent 不是完整的 Cordis/DSH 运行时。依赖 `settings`、`webServer`、`attachments`、`llm`、`agents`、DSH 客户端 UI 或会话投影的插件会显示加载失败，不会静默降级为“已加载”。例如 `dsh-global-prompt` 这类需要完整 DSH 设置页和 Web 服务的插件，当前不能直接使用。

插件代码以当前用户权限运行，可能读取文件、使用凭据或访问网络。工具调用在 `ask` / `auto` 下逐次审批，`full` 下免审批；审批不沙箱化插件代码，只安装可信来源。

### HuiAgent 原生插件格式

不依赖 DSH 的插件只需要一个 `package.json` 和 JavaScript 入口，导出一个 `apply(ctx)`：

```js
export function apply(ctx) {
  ctx.tools.register({
    name: 'hello',
    description: 'Say hello.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name']
    },
    async execute(input) {
      return `Hello, ${input.name}!`
    }
  })

  ctx.effect(() =>
    ctx.systemPrompt.section({
      name: 'hello-policy',
      order: 100,
      text: '回答时保持简洁。'
    })
  )
}
```

插件工具会自动出现在模型工具列表中，来源标记为“插件”；`ask` / `auto` 下强制逐次审批，`full` 下免审批。

## 技能

打开“设置 → 技能”，可以：

- 选择包含 `SKILL.md` 的本地文件夹安装。
- 从 GitHub 仓库安装，支持指定分支/标签和仓库子目录。
- 启用、停用、重新加载或删除技能。
- 查看技能引用、资源和脚本数量，以及解析错误。

`SKILL.md` 必须使用 YAML frontmatter：

```markdown
---
name: example-skill
description: 说明这个技能适合处理什么任务
---

# 使用说明

在这里编写按需加载的完整步骤。
```

技能安装到 `D:\HuiAgent\Skills`。系统提示只注入已启用技能的名称和描述；模型匹配任务后通过 `load_skill` 加载正文，通过 `read_skill_resource` 读取 `references/`、`assets/` 或 `scripts/`，通过 `run_skill_script` 运行脚本。

脚本以当前用户权限运行，在 `ask` / `auto` 下每次执行都需要审批，`full` 下免审批，且不会经过 shell 拼接。当前支持 `.py`、`.js`、`.mjs` 和 `.ps1`；Bash 脚本及缺失的解释器会明确报错。

## 数据与安全

- 统一根目录：`D:\HuiAgent`
- 程序：`D:\HuiAgent\App`
- 数据库与密钥：`D:\HuiAgent\Data\huiagent.db`
- 虚拟机与检查点：`D:\HuiAgent\VM`
- ISO：`D:\HuiAgent\ISO`
- 临时文件与截图：`D:\HuiAgent\Temp` 与 `D:\HuiAgent\Data`
- 插件：`D:\HuiAgent\Plugins`
- 技能：`D:\HuiAgent\Skills`
- 能力运行时：`D:\HuiAgent\Runtimes`
- 浏览器配置：`D:\HuiAgent\Browser`
- 终端记录：`D:\HuiAgent\Terminal`
- Office/图片产物：`D:\HuiAgent\Artifacts`
- 备份：`D:\HuiAgent\Backups`
- API Key：Windows DPAPI 加密后保存在数据库
- 桥 Token、虚拟机自动登录密码：`safeStorage` 加密后保存在数据库
- renderer：开启 `contextIsolation` 与 `sandbox`，关闭 `nodeIntegration`
- IPC：只暴露白名单方法，文件路径在主进程再次校验
- 工具：`ask` / `auto` 按权限矩阵逐次审批，`full` 免工具审批但切换宿主桌面前仍需双重确认
- 子 Agent：未授权工具不会暴露给模型，记忆按 Agent 归属过滤，委派不能递归或提升权限
- 安装器：默认安装到 `D:\HuiAgent\App`；升级和卸载不会删除 `Data`、`VM` 或 `Backups`

首次从旧版本升级时，HuiAgent 会把 `%APPDATA%\HuiAgent` 备份到 `D:\HuiAgent\Backups\appdata-pre-migration-<时间>`，复制到 `D:\HuiAgent\Data`，校验 SQLite 完整性和 `safeStorage` 密钥后再删除旧目录。任一步失败会停止启动并保留旧数据。

如果 `D:\HuiAgent` 不可用，或创建虚拟机时 D 盘可用空间低于 120 GB，虚拟机创建会被阻止，不会静默回退到 C 盘。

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

E2E 测试会启动本地 Mock OpenAI 服务，验证首次配置、流式回复、记忆工具审批、跨会话并发、子 Agent 委派与转为独立会话、文件夹式会话列表、输入框附件/提及/目标/计划/工具调用/导出/反馈，以及 Agent 电脑页面和宿主切换确认。测试不需要真实 API Key，也不会创建真实虚拟机。

## 当前边界

- 仅支持 Windows x64、单用户和本地数据
- 不包含文档知识库、向量检索、语音、移动端、云同步或自动更新
- 不包含 MCP OAuth
- 不包含完整 DSH/Cordis 运行时；DSH UI、settings、agent/llm 服务类插件暂不兼容
- 不包含插件市场；当前通过 npm/Git/本地文件夹安装
- 浏览器首版仅使用 Microsoft Edge，不支持 Firefox/WebKit 或完整 DevTools 协议操作
- 不包含 `run_code` 沙箱、`workflow`、`ralph` 或内置定时调度
- 图像生成依赖用户配置的 OpenAI 兼容接口；Office 转换和渲染依赖本机 LibreOffice
- Python LSP、Go LSP、Rust LSP 和 Office 运行时依赖本机工具链，安装失败会在能力页显示原因
- 子 Agent 首版仅支持串行委派，不支持父子运行中双向对话或并行子任务
- 反馈只会写入本地 JSON，不会自动上传；会话导出只生成本地 ZIP，不包含遥测或云同步
- Hyper-V 组件本身由 Windows 安装在系统盘；HuiAgent 只保证所有虚拟机文件、检查点和运行数据位于 D 盘
- 安装包未签名
