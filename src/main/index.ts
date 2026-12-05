import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  Menu,
  nativeImage,
  Notification,
  shell,
  Tray
} from 'electron'
import { join } from 'node:path'
import { AgentRuntime } from './agent/agent-runtime'
import { AgentProfileService } from './agent/agent-profile-service'
import { AttachmentService } from './attachments/attachment-service'
import {
  ensureHuiAgentPaths,
  ensureHuiAgentPathsSync,
  migrateLegacyData,
  resolveHuiAgentPaths,
  seedLegacyEncryptionStateSync
} from './app-paths'
import { ComputerManager } from './computer/computer-manager'
import { CapabilityManager } from './capabilities/capability-manager'
import { BrowserManager } from './browser/browser-manager'
import { HuiDatabase } from './db/database'
import { FeedbackService } from './feedback/feedback-service'
import { GitManager } from './git/git-manager'
import { ImageManager } from './images/image-manager'
import { createChatEmitter, registerIpc } from './ipc/register-ipc'
import { LspManager } from './lsp/lsp-manager'
import { McpManager } from './mcp/mcp-manager'
import { MemoryService } from './memory/memory-service'
import { OfficeManager } from './office/office-manager'
import { PluginManager } from './plugins/plugin-manager'
import { ProviderService } from './providers/provider-service'
import { ElectronSecretStore } from './security/secret-store'
import { SkillManager } from './skills/skill-manager'
import { TerminalManager } from './terminal/terminal-manager'
import { WebService } from './web/web-service'
import { VideoRuntime } from './video/video-runtime'
import type { VideoJobNotification } from './video/video-job-watcher'
import {
  handleVideoProtocol,
  registerVideoProtocolScheme
} from './video/video-protocol'
import { TrendlumeRuntime } from './trendlume/trendlume-runtime'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let db: HuiDatabase | null = null
let mcp: McpManager | null = null
let plugins: PluginManager | null = null
let skills: SkillManager | null = null
let agent: AgentRuntime | null = null
let computer: ComputerManager | null = null
let browser: BrowserManager | null = null
let terminal: TerminalManager | null = null
let lsp: LspManager | null = null
let videoRuntime: VideoRuntime | null = null
let trendlumeRuntime: TrendlumeRuntime | null = null
let pendingVideoSessionId: string | null = null
let quitting = false

app.setName('HuiAgent')
app.setAppUserModelId('com.huiagent.desktop')
registerVideoProtocolScheme()
const appPaths = resolveHuiAgentPaths(process.env)
const legacyDataDir = join(app.getPath('appData'), 'HuiAgent')
let startupPathError = ''
let startupEncryptionError = ''
try {
  ensureHuiAgentPathsSync(appPaths)
} catch (error) {
  startupPathError = error instanceof Error ? error.message : String(error)
}
app.setPath('userData', appPaths.data)
const sessionDataDir = join(appPaths.data, 'Chromium')
app.setPath('sessionData', sessionDataDir)
app.setPath('logs', join(appPaths.data, 'Logs'))
app.setPath('temp', appPaths.temp)

if (!process.env.HUIAGENT_DATA_DIR) {
  try {
    seedLegacyEncryptionStateSync({
      paths: appPaths,
      legacyDataDir,
      sessionDataDir,
      log: (message) => console.log(`[HuiAgent migration] ${message}`)
    })
  } catch (error) {
    startupEncryptionError =
      error instanceof Error ? error.message : String(error)
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: 'HuiAgent',
    backgroundColor: '#0d1117',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  mainWindow.webContents.on('did-finish-load', deliverPendingVideoSession)
  mainWindow.on('close', (event) => {
    if (quitting || !videoRuntime?.hasActiveJobs()) return
    event.preventDefault()
    if (tray) mainWindow?.hide()
    else mainWindow?.minimize()
    if (process.platform === 'win32') {
      tray?.displayBalloon({
        title: 'HuiAgent 仍在运行',
        content: '视频任务完成后会通知你，可从托盘重新打开。',
        iconType: 'info'
      })
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function deliverPendingVideoSession(): void {
  if (!pendingVideoSessionId || !mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.webContents.isLoadingMainFrame()) return
  const sessionId = pendingVideoSessionId
  pendingVideoSessionId = null
  mainWindow.webContents.send('video:open-session', sessionId)
}

function createTray(): void {
  if (tray) return
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(app.getAppPath(), 'build', 'icon.png')
  const icon = nativeImage.createFromPath(iconPath)
  if (icon.isEmpty()) {
    console.warn(`HuiAgent tray icon could not be loaded: ${iconPath}`)
    return
  }
  tray = new Tray(icon.resize({ width: 32, height: 32 }))
  tray.setToolTip('HuiAgent')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: '显示 HuiAgent',
        click: showMainWindow
      },
      { type: 'separator' },
      {
        label: '退出 HuiAgent',
        click: () => app.quit()
      }
    ])
  )
  tray.on('click', showMainWindow)
  console.log('HuiAgent tray icon registered')
}

function showVideoNotification(notification: VideoJobNotification): void {
  if (!Notification.isSupported()) return
  const item = new Notification({
    title: notification.title,
    body: notification.body
  })
  item.on('click', () => {
    pendingVideoSessionId = notification.sessionId
    showMainWindow()
    deliverPendingVideoSession()
    if (notification.outputPath) {
      void shell.openPath(notification.outputPath)
    }
  })
  item.show()
}

async function prepareBuiltInAgents(
  profiles: AgentProfileService
): Promise<void> {
  const builtIns: Array<[string, () => unknown]> = [
    ['CutAgent', () => profiles.ensureCutAgent()],
    ['VideoCreatorAgent', () => profiles.ensureVideoCreatorAgent()]
  ]
  for (const [name, ensure] of builtIns) {
    try {
      ensure()
      console.log(`[HuiAgent startup] ${name} is ready`)
    } catch (error) {
      console.warn(
        `[HuiAgent startup] ${name} preparation failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
}

async function prepareAgentServices(options: {
  profiles: AgentProfileService
  mcp: McpManager
  plugins: PluginManager
  video: VideoRuntime
  trendlume: TrendlumeRuntime
}): Promise<void> {
  const tasks: Array<[string, () => Promise<unknown>]> = [
    ['MCP servers', () => options.mcp.connectEnabled()],
    ['Plugins', () => options.plugins.loadEnabled()],
    ['Autovideo service', () => options.video.manager.ensureStarted()],
    [
      'Trendlume backend and frontend',
      () => options.trendlume.ensureServices({ waitForFrontend: true })
    ]
  ]
  await Promise.all(
    tasks.map(async ([name, run]) => {
      try {
        await run()
        console.log(`[HuiAgent startup] ${name} is ready`)
      } catch (error) {
        console.warn(
          `[HuiAgent startup] ${name} preparation failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    })
  )
  const report = options.profiles.prepareAll(options.mcp.listServers())
  for (const warning of report.setupWarnings) {
    console.warn(`[HuiAgent startup] Agent setup warning: ${warning}`)
  }
  for (const agent of report.agents) {
    if (!agent.enabled) {
      console.log(`[HuiAgent startup] Agent ${agent.name} is disabled`)
      continue
    }
    if (agent.ready) {
      console.log(`[HuiAgent startup] Agent ${agent.name} is ready`)
      continue
    }
    const details = [...agent.errors, ...agent.warnings].join('；')
    console.warn(
      `[HuiAgent startup] Agent ${agent.name} is not fully ready${
        details ? `: ${details}` : ''
      }`
    )
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', showMainWindow)

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    if (startupPathError) {
      dialog.showErrorBox(
        'HuiAgent 无法启动',
        `无法创建 D 盘数据目录 ${appPaths.root}：${startupPathError}`
      )
      app.quit()
      return
    }
    if (startupEncryptionError) {
      dialog.showErrorBox(
        'HuiAgent 安全存储初始化失败',
        `无法准备旧版 Windows 加密状态，启动已停止。\n\n${startupEncryptionError}`
      )
      app.quit()
      return
    }
    try {
      await ensureHuiAgentPaths(appPaths)
    } catch (error) {
      dialog.showErrorBox(
        'HuiAgent 无法启动',
        `无法创建 D 盘数据目录 ${appPaths.root}：${
          error instanceof Error ? error.message : String(error)
        }`
      )
      app.quit()
      return
    }

    const secretStore = new ElectronSecretStore()
    if (!process.env.HUIAGENT_DATA_DIR) {
      try {
        await migrateLegacyData({
          paths: appPaths,
          legacyDataDir,
          verifySecrets: (encryptedValues) => {
            if (encryptedValues.length === 0) return
            if (!secretStore.available()) {
              throw new Error('当前系统无法读取旧版安全存储中的密钥')
            }
            for (const value of encryptedValues) secretStore.decrypt(value)
          },
          log: (message) => console.log(`[HuiAgent migration] ${message}`)
        })
      } catch (error) {
        dialog.showErrorBox(
          'HuiAgent 数据迁移失败',
          `旧 C 盘数据没有被删除，启动已停止。\n\n${
            error instanceof Error ? error.message : String(error)
          }`
        )
        app.quit()
        return
      }
    }

    db = new HuiDatabase(join(appPaths.data, 'huiagent.db'))
    handleVideoProtocol(db)
    const providers = new ProviderService(db, secretStore)
    const memory = new MemoryService(db)
    mcp = new McpManager(db, secretStore)
    plugins = new PluginManager(db, appPaths.plugins)
    skills = new SkillManager(db, appPaths.skills)
    const capabilities = new CapabilityManager(db, appPaths)
    const web = new WebService(db, secretStore)
    browser = new BrowserManager(web, appPaths.browser)
    const images = new ImageManager(
      db,
      secretStore,
      join(appPaths.artifacts, 'images')
    )
    lsp = new LspManager(db, appPaths.runtimes)
    const officeScript = app.isPackaged
      ? join(process.resourcesPath, 'office', 'office_bridge.py')
      : join(app.getAppPath(), 'resources', 'office', 'office_bridge.py')
    const office = new OfficeManager(
      join(appPaths.runtimes, 'office-python'),
      officeScript,
      join(appPaths.artifacts, 'office')
    )
    const attachments = new AttachmentService(
      appPaths.data,
      office
    )
    await attachments.initialize()
    const feedback = new FeedbackService(appPaths.data)
    terminal = new TerminalManager(appPaths.terminals)
    const git = new GitManager()
    const scriptsDir = app.isPackaged
      ? join(process.resourcesPath, 'computer')
      : join(app.getAppPath(), 'resources', 'computer')
    computer = new ComputerManager(db, secretStore, appPaths, scriptsDir)
    const emitChat = createChatEmitter()
    videoRuntime = new VideoRuntime({
      db,
      attachments,
      secrets: secretStore,
      dataDir: appPaths.data,
      artifactsDir: appPaths.artifacts,
      emit: emitChat,
      notify: showVideoNotification,
      defaultProjectRoot: 'D:\\Projects\\Autovideo'
    })
    await videoRuntime.initialize()
    const trendlume = new TrendlumeRuntime({
      db,
      artifactsDir: appPaths.artifacts,
      dataDir: appPaths.data
    })
    trendlumeRuntime = trendlume
    await trendlume.initialize()
    const agentProfiles = new AgentProfileService(
      db,
      providers,
      videoRuntime.fallbackWorkspace,
      () => trendlume.getSettings().outputWorkspace
    )
    await prepareBuiltInAgents(agentProfiles)
    agent = new AgentRuntime(
      db,
      providers,
      attachments,
      memory,
      mcp,
      plugins,
      skills,
      computer,
      agentProfiles,
      browser,
      web,
      images,
      lsp,
      office,
      terminal,
      git,
      videoRuntime,
      trendlume,
      emitChat
    )
    computer.setSessionActiveGuard((sessionId) => agent?.isSessionActive(sessionId) ?? false)
    computer.subscribe((status) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send('computer:status', status)
      }
    })

    registerIpc({
      db,
      providers,
      memory,
      mcp,
      plugins,
      skills,
      attachments,
      feedback,
      capabilities,
      web,
      images,
      lsp,
      terminal,
      agentProfiles,
      agent,
      computer,
      video: videoRuntime,
      trendlume,
      getWindow: () => mainWindow,
      getDataDir: () => appPaths.data,
      getAppRoot: () => appPaths.root,
      getIsoDir: () => appPaths.iso,
      getPluginsDir: () => appPaths.plugins,
      getSkillsDir: () => appPaths.skills,
      getRuntimesDir: () => appPaths.runtimes,
      version: app.getVersion()
    })

    await skills.loadEnabled()
    await terminal.initialize()
    createWindow()
    createTray()
    void prepareAgentServices({
      profiles: agentProfiles,
      mcp: mcp!,
      plugins: plugins!,
      video: videoRuntime!,
      trendlume
    }).catch((error) => {
      console.warn(
        `[HuiAgent startup] Agent preparation failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    })
    const registered = globalShortcut.register('CommandOrControl+Alt+Shift+H', () => {
      agent?.stopAll()
      void computer?.emergencyStop()
    })
    if (!registered) {
      console.warn('HuiAgent emergency shortcut could not be registered')
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (event) => {
  if (quitting) return
  if (!agent && !mcp && !db && !computer && !plugins && !skills) return
  event.preventDefault()
  quitting = true
  globalShortcut.unregisterAll()
  tray?.destroy()
  tray = null
  agent?.stopAll()
  void (async () => {
    await computer?.prepareQuit().catch(() => undefined)
    await browser?.closeAll().catch(() => undefined)
    await lsp?.closeAll().catch(() => undefined)
    await terminal?.closeAll().catch(() => undefined)
    await plugins?.closeAll().catch(() => undefined)
    await mcp?.closeAll().catch(() => undefined)
    await videoRuntime?.close().catch(() => undefined)
    trendlumeRuntime?.dispose()
    db?.close()
    app.quit()
  })()
})
