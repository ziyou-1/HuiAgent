import {
  Archive,
  Brain,
  BookOpen,
  Film,
  FolderOpen,
  Info,
  Layers3,
  Plug,
  Puzzle,
  SlidersHorizontal,
  Sparkles,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  AgentProfile,
  AgentSettings,
  BootstrapData,
  ProviderProfile,
  Session
} from '@shared/contracts'
import { AboutSettings } from './AboutSettings'
import { AgentSettings as AgentBehaviorSettings } from './AgentSettings'
import { ArchiveSettings } from './ArchiveSettings'
import { CapabilitySettings } from './CapabilitySettings'
import { McpSettings } from './McpSettings'
import { MemorySettings } from './MemorySettings'
import { ProviderSettings } from './ProviderSettings'
import { PluginSettings } from './PluginSettings'
import { SkillSettings } from './SkillSettings'
import { WorkspaceSettings } from './WorkspaceSettings'
import { VideoSettings } from './VideoSettings'

export type SettingsTab =
  | 'capabilities'
  | 'providers'
  | 'workspace'
  | 'archive'
  | 'memory'
  | 'mcp'
  | 'plugins'
  | 'skills'
  | 'agent'
  | 'video'
  | 'about'

const tabs: Array<{
  id: SettingsTab
  label: string
  icon: typeof Sparkles
}> = [
  { id: 'capabilities', label: '能力', icon: Layers3 },
  { id: 'providers', label: '模型', icon: Sparkles },
  { id: 'workspace', label: '工作区', icon: FolderOpen },
  { id: 'archive', label: '归档', icon: Archive },
  { id: 'agent', label: '智能体', icon: SlidersHorizontal },
  { id: 'video', label: '视频', icon: Film },
  { id: 'memory', label: '记忆', icon: Brain },
  { id: 'mcp', label: 'MCP', icon: Plug },
  { id: 'plugins', label: '插件', icon: Puzzle },
  { id: 'skills', label: '技能', icon: BookOpen },
  { id: 'about', label: '关于', icon: Info }
]

export function SettingsDialog({
  open,
  initialTab,
  boot,
  providers,
  agentProfiles,
  settings,
  sessions,
  onClose,
  onProvidersChanged,
  onAgentsChanged,
  onSettingsChanged,
  onRestoreSession,
  onDeleteSession
}: {
  open: boolean
  initialTab: SettingsTab
  boot: BootstrapData
  providers: ProviderProfile[]
  agentProfiles: AgentProfile[]
  settings: AgentSettings
  sessions: Session[]
  onClose: () => void
  onProvidersChanged: () => Promise<void>
  onAgentsChanged: () => Promise<void>
  onSettingsChanged: (settings: AgentSettings) => void
  onRestoreSession: (id: string) => void
  onDeleteSession: (id: string) => void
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
            {tab === 'capabilities' && (
              <CapabilitySettings
                agentProfiles={agentProfiles}
                onNavigate={setTab}
              />
            )}
            {tab === 'providers' && (
              <ProviderSettings providers={providers} onChanged={onProvidersChanged} />
            )}
            {tab === 'workspace' && (
              <WorkspaceSettings settings={settings} onSettings={onSettingsChanged} />
            )}
            {tab === 'archive' && (
              <ArchiveSettings
                sessions={sessions}
                agentProfiles={agentProfiles}
                onRestore={onRestoreSession}
                onDelete={onDeleteSession}
              />
            )}
            {tab === 'agent' && (
              <AgentBehaviorSettings
                settings={settings}
                providers={providers}
                agentProfiles={agentProfiles}
                onSettings={onSettingsChanged}
                onAgentsChanged={onAgentsChanged}
              />
            )}
            {tab === 'video' && <VideoSettings />}
            {tab === 'memory' && <MemorySettings settings={settings} />}
            {tab === 'mcp' && <McpSettings />}
            {tab === 'plugins' && <PluginSettings />}
            {tab === 'skills' && <SkillSettings />}
            {tab === 'about' && <AboutSettings boot={boot} />}
          </div>
        </main>
      </div>
    </div>
  )
}
