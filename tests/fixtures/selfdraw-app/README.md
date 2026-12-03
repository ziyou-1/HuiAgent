# HuiAgent 自绘测试应用

本地 Electron canvas 应用，用于验证 HuiAgent 在没有可靠 UIA 树时的电脑控制能力。

- 不登录微信或任何账号，不访问网络。
- 联系人、输入框、发送按钮和模态框全部绘制在 canvas 上。
- 点击“发送”只把消息写入本地 JSON，默认路径为
  `D:\HuiAgent\Temp\selfdraw-messages.json`，可用 `HUIAGENT_SELFDRAW_OUT` 覆盖。

运行：

```powershell
cd D:\Projects\MyAgent
npx electron tests/fixtures/selfdraw-app/main.js
```

建议验收：

1. 点击联系人，确认标题不变且输入框可聚焦。
2. 用 `computer_act` 的 `type` 输入中文，并确认只产生一条 JSON 消息。
3. 打开“对话框”，让 Agent 识别后点击“关闭”。
4. 用 `computer_zoom` 放大发送按钮，再用 `targetLabel` 坐标点击。
5. 用 `expect` 验证消息出现；UIA 为空时必须返回 `unknown`。
