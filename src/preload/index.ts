import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentSettings,
  ApprovalInput,
  ChatEvent,
  ChatSendInput,
  HuiApi,
  McpServerDraft,
  MemoryDraft,
  ProviderDraft
} from '@shared/contracts'

const api: HuiApi = {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  providers: {
    list: () => ipcRenderer.invoke('provider:list'),
    save: (draft: ProviderDraft) => ipcRenderer.invoke('provider:save', draft),
    remove: (id: string) => ipcRenderer.invoke('provider:remove', id),
    test: (draft: ProviderDraft) => ipcRenderer.invoke('provider:test', draft),
    setDefault: (id: string) => ipcRenderer.invoke('provider:set-default', id)
  },
  workspace: {
    select: () => ipcRenderer.invoke('workspace:select')
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (settings: AgentSettings) => ipcRenderer.invoke('settings:update', settings)
  },
  sessions: {
    list: () => ipcRenderer.invoke('session:list'),
    create: (title?: string) => ipcRenderer.invoke('session:create', title),
    rename: (id: string, title: string) => ipcRenderer.invoke('session:rename', id, title),
    remove: (id: string) => ipcRenderer.invoke('session:remove', id),
    messages: (id: string) => ipcRenderer.invoke('session:messages', id)
  },
  chat: {
    send: (input: ChatSendInput) => ipcRenderer.invoke('chat:send', input),
    stop: (runId: string) => ipcRenderer.invoke('chat:stop', runId),
    approve: (input: ApprovalInput) => ipcRenderer.invoke('chat:approve', input),
    onEvent: (listener: (event: ChatEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: ChatEvent): void => listener(payload)
      ipcRenderer.on('chat:event', wrapped)
      return () => ipcRenderer.removeListener('chat:event', wrapped)
    }
  },
  memory: {
    list: () => ipcRenderer.invoke('memory:list'),
    search: (query: string, limit?: number) => ipcRenderer.invoke('memory:search', query, limit),
    save: (draft: MemoryDraft) => ipcRenderer.invoke('memory:save', draft),
    remove: (id: string) => ipcRenderer.invoke('memory:remove', id)
  },
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list'),
    save: (draft: McpServerDraft) => ipcRenderer.invoke('mcp:save', draft),
    remove: (id: string) => ipcRenderer.invoke('mcp:remove', id),
    test: (draft: McpServerDraft) => ipcRenderer.invoke('mcp:test', draft),
    restart: (id: string) => ipcRenderer.invoke('mcp:restart', id),
    tools: (id: string) => ipcRenderer.invoke('mcp:tools', id)
  },
  app: {
    openDataDir: () => ipcRenderer.invoke('app:open-data-dir')
  }
}

contextBridge.exposeInMainWorld('hui', api)
