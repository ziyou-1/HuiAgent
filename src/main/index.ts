import { app, BrowserWindow, Menu, shell } from 'electron'
import { join, resolve } from 'node:path'
import { AgentRuntime } from './agent/agent-runtime'
import { HuiDatabase } from './db/database'
import { createChatEmitter, registerIpc } from './ipc/register-ipc'
import { McpManager } from './mcp/mcp-manager'
import { MemoryService } from './memory/memory-service'
import { ProviderService } from './providers/provider-service'
import { ElectronSecretStore } from './security/secret-store'

let mainWindow: BrowserWindow | null = null
let db: HuiDatabase | null = null
let mcp: McpManager | null = null
let agent: AgentRuntime | null = null
let quitting = false

app.setName('HuiAgent')
app.setAppUserModelId('com.huiagent.desktop')
if (process.env.HUIAGENT_DATA_DIR) {
  app.setPath('userData', resolve(process.env.HUIAGENT_DATA_DIR))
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

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    const dataDir = app.getPath('userData')
    db = new HuiDatabase(join(dataDir, 'huiagent.db'))
    const secretStore = new ElectronSecretStore()
    const providers = new ProviderService(db, secretStore)
    const memory = new MemoryService(db)
    mcp = new McpManager(db, secretStore)
    agent = new AgentRuntime(db, providers, memory, mcp, createChatEmitter())

    registerIpc({
      db,
      providers,
      memory,
      mcp,
      agent,
      getWindow: () => mainWindow,
      getDataDir: () => dataDir,
      version: app.getVersion()
    })

    createWindow()
    void mcp.connectEnabled()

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
  if (!agent && !mcp && !db) return
  event.preventDefault()
  quitting = true
  agent?.stopAll()
  void (async () => {
    await mcp?.closeAll().catch(() => undefined)
    db?.close()
    app.quit()
  })()
})
