import {
  Brain,
  FolderOpen,
  Info,
  Plug,
  SlidersHorizontal,
  Sparkles,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  AgentSettings,
  BootstrapData,
  ProviderProfile
} from '@shared/contracts'
import { AboutSettings } from './AboutSettings'
import { AgentSettings as AgentBehaviorSettings } from './AgentSettings'
import { McpSettings } from './McpSettings'
import { MemorySettings } from './MemorySettings'
import { ProviderSettings } from './ProviderSettings'
import { WorkspaceSettings } from './WorkspaceSettings'

export type SettingsTab =
  | 'providers'
  | 'workspace'
  | 'memory'
  | 'mcp'
  | 'agent'
  | 'about'

const tabs: Array<{
  id: SettingsTab
  label: string
  icon: typeof Sparkles
}> = [
  { id: 'providers', label: '模型', icon: Sparkles },
  { id: 'workspace', label: '工作区', icon: FolderOpen },
  { id: 'agent', label: '智能体', icon: SlidersHorizontal },
  { id: 'memory', label: '记忆', icon: Brain },
  { id: 'mcp', label: 'MCP', icon: Plug },
  { id: 'about', label: '关于', icon: Info }
]

export function SettingsDialog({
  open,
  initialTab,
  boot,
  providers,
  settings,
  onClose,
  onProvidersChanged,
  onSettingsChanged
}: {
  open: boolean
  initialTab: SettingsTab
  boot: BootstrapData
  providers: ProviderProfile[]
  settings: AgentSettings
  onClose: () => void
  onProvidersChanged: () => Promise<void>
  onSettingsChanged: (settings: AgentSettings) => void
}): React.JSX.Element | null {
  const [tab, setTab] = useState<SettingsTab>(initialTab)

  useEffect(() => {
    if (open) setTab(initialTab)
  }, [open, initialTab])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="settings-dialog">
        <aside className="settings-nav">
          <div className="settings-nav-head">
            <strong>设置</strong>
            <span>HuiAgent</span>
          </div>
          <nav>
            {tabs.map((item) => {
              const Icon = item.icon
              return (
                <button
                  type="button"
                  key={item.id}
                  className={tab === item.id ? 'active' : ''}
                  onClick={() => setTab(item.id)}
                >
                  <Icon size={16} />
                  {item.label}
                </button>
              )
            })}
          </nav>
          <div className="settings-nav-foot">数据默认仅保存在本机</div>
        </aside>
        <main className="settings-main">
          <button type="button" className="settings-close" onClick={onClose} title="关闭">
            <X size={18} />
          </button>
          <div className="settings-scroll">
            {tab === 'providers' && (
              <ProviderSettings providers={providers} onChanged={onProvidersChanged} />
            )}
            {tab === 'workspace' && (
              <WorkspaceSettings settings={settings} onSettings={onSettingsChanged} />
            )}
            {tab === 'agent' && (
              <AgentBehaviorSettings settings={settings} onSettings={onSettingsChanged} />
            )}
            {tab === 'memory' && <MemorySettings settings={settings} />}
            {tab === 'mcp' && <McpSettings />}
            {tab === 'about' && <AboutSettings boot={boot} />}
          </div>
        </main>
      </div>
    </div>
  )
}
