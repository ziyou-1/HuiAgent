import { BrowserWindow, ipcMain, dialog, shell } from 'electron'
import { stat } from 'node:fs/promises'
import type {
  AgentSettings,
  ApprovalInput,
  ChatEvent,
  ChatSendInput,
  McpServerDraft,
  MemoryDraft,
  ProviderDraft
} from '@shared/contracts'
import type { AgentRuntime } from '../agent/agent-runtime'
import type { HuiDatabase } from '../db/database'
import type { McpManager } from '../mcp/mcp-manager'
import type { MemoryService } from '../memory/memory-service'
import type { ProviderService } from '../providers/provider-service'

export interface IpcServices {
  db: HuiDatabase
  providers: ProviderService
  memory: MemoryService
  mcp: McpManager
  agent: AgentRuntime
  getWindow: () => BrowserWindow | null
  getDataDir: () => string
  version: string
}

function broadcastChatEvent(event: ChatEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('chat:event', event)
  }
}

export function registerIpc(services: IpcServices): void {
  const { db, providers, memory, mcp, agent } = services

  ipcMain.handle('app:bootstrap', () => ({
    version: services.version,
    platform: process.platform,
    dataDir: services.getDataDir(),
    settings: db.getSettings(),
    providers: providers.list(),
    sessions: db.listSessions()
  }))

  ipcMain.handle('app:open-data-dir', async () => {
    await shell.openPath(services.getDataDir())
  })

  ipcMain.handle('provider:list', () => providers.list())
  ipcMain.handle('provider:save', (_event, draft: ProviderDraft) => providers.save(draft))
  ipcMain.handle('provider:remove', (_event, id: string) => providers.remove(id))
  ipcMain.handle('provider:test', (_event, draft: ProviderDraft) => providers.test(draft))
  ipcMain.handle('provider:set-default', (_event, id: string) => providers.setDefault(id))

  ipcMain.handle('workspace:select', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择 HuiAgent 工作区',
      properties: ['openDirectory', 'createDirectory']
    }
    const parent = services.getWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const selected = result.filePaths[0]
    const settings = db.getSettings()
    db.saveSettings({ ...settings, workspacePath: selected })
    return selected
  })

  ipcMain.handle('settings:get', () => db.getSettings())
  ipcMain.handle('settings:update', async (_event, settings: AgentSettings) => {
    const clean: AgentSettings = {
      systemPrompt: settings.systemPrompt,
      workspacePath: settings.workspacePath || null
    }
    if (clean.workspacePath) {
      const info = await stat(clean.workspacePath)
      if (!info.isDirectory()) throw new Error('所选工作区不是目录')
    }
    return db.saveSettings(clean)
  })

  ipcMain.handle('session:list', () => db.listSessions())
  ipcMain.handle('session:create', (_event, title?: string) => db.createSession(title))
  ipcMain.handle('session:rename', (_event, id: string, title: string) => db.renameSession(id, title))
  ipcMain.handle('session:remove', (_event, id: string) => db.deleteSession(id))
  ipcMain.handle('session:messages', (_event, id: string) => db.getMessages(id))

  ipcMain.handle('chat:send', (_event, input: ChatSendInput) => agent.send(input))
  ipcMain.handle('chat:stop', (_event, runId: string) => agent.stop(runId))
  ipcMain.handle('chat:approve', (_event, input: ApprovalInput) => agent.approve(input))

  ipcMain.handle('memory:list', () => memory.list())
  ipcMain.handle('memory:search', (_event, query: string, limit?: number) =>
    memory.search(query, db.getSettings().workspacePath, limit ?? 20)
  )
  ipcMain.handle('memory:save', (_event, draft: MemoryDraft) => memory.save(draft))
  ipcMain.handle('memory:remove', (_event, id: string) => memory.remove(id))

  ipcMain.handle('mcp:list', () => mcp.listServers())
  ipcMain.handle('mcp:save', (_event, draft: McpServerDraft) => mcp.save(draft))
  ipcMain.handle('mcp:remove', (_event, id: string) => mcp.remove(id))
  ipcMain.handle('mcp:test', (_event, draft: McpServerDraft) => mcp.test(draft))
  ipcMain.handle('mcp:restart', (_event, id: string) => mcp.restart(id))
  ipcMain.handle('mcp:tools', (_event, id: string) => mcp.getServer(id).tools)
}

export function createChatEmitter(): (event: ChatEvent) => void {
  return broadcastChatEvent
}
