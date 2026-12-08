# 口播重制视频（Remotion）

把原始口播重制成 1080x1920 竖屏短视频，原片以竖屏画中画形式固定在右下角，保留原声并配上逐句字幕与动效。成片按 1.25 倍速加速，音高保持不变。

- 成片：`out/talk-remix.mp4`
- 规格：1080x1920 / 30fps / 38.37 秒 / 1.25x / H.264 + AAC 48kHz 立体声
- 原始素材：`D:/app/wechat/Documents/xwechat_files/wxid_k6st0vx42t4q22_60f5/msg/video/2026-12/9e09d344f4fb884d55a8b31cf27e8247_raw.mp4`
- 原片代理：`public/source-pip.mp4`（原生竖屏 540x960 / 30fps / 已按 1.25x 预加速）
- 原声音轨：`public/voice.m4a`（`atempo=1.25`，保留音高）

原始文件带 `-90°` 旋转标记，实际画面是 1080x1920 竖屏。代理素材保留旋转后的构图，不要再按 16:9 缩放。

## 结构

- `src/data.ts`：10 个镜头区间与字幕文案。
- `src/scenes.tsx`：镜头视觉与动画。
- `src/components/`：背景、页头、进度条、画中画、字幕。
- `src/TalkRemix.tsx`：时间线、音频、镜头序列。
- `transcribe.py`：使用 faster-whisper 生成 `transcript.json`。

## 重新渲染

```powershell
cd D:\Projects\MyAgent\remotion-video
npm install
npm run render
```

预览时间线：

```powershell
npm run studio
```

渲染使用本机 Chrome，避免额外下载浏览器：

```text
--browser-executable="C:/Program Files/Google/Chrome/Application/chrome.exe"
```

## 修改文案

编辑 `src/data.ts` 中对应镜头的 `lines` 与 `emphasis`，再执行 `npm run render`。字幕字号会根据最长行自动缩放，长句建议控制在 12 个汉字以内。

## CutAgent 复用模板

`TalkPip` 是可复用的口播画中画 Composition。CutAgent 的 `remotion_render` 工具接收工作区里的 `sourceVideo` 或当前会话视频附件的 `attachmentId`、可选 `audio`，以及 `script` 或 `scriptPath`。分镜按原片时间轴使用毫秒，须从 0 连续覆盖到原片结尾：

在 CutAgent 聊天底部点击「口播画中画」，附上口播视频或在消息里提供工作区路径，然后发送制作要求。视频附件可由工具使用当前会话的 `attachmentId` 读取；无需另行复制进工作区。也可以在聊天框输入 `/remotion_render` 查看工具。

```json
{"scenes":[{"fromMs":0,"toMs":2000,"title":"一句话主题","lines":["第一句重点"],"emphasis":"重点"}]}
```

工具按 `speed` 同步调整画面与音频（默认 1，支持 0.5–2），输出动态文案、右下角画中画、海报和独立音轨。默认 9:16、1080×1920、30fps；可通过 `aspect` 和 `pip` 调整。结果保存在 CutAgent 工作区 `remotion-output/`，可直接交付，或将 MP4 和 `voice.m4a` 用 `cut_import_assets` 导入 Autovideo，后续合成时设置 `generateVoice=false`、`subtitles=false`、`videoSpeed=1`。设置中的工程目录须包含本项目的 `TalkPip` Composition 和已安装的 Remotion 依赖。
