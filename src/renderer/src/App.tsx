import { AlertCircle, Bot, LoaderCircle, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentSettings,
  BootstrapData,
  ChatEvent,
  ChatMessage,
  MessagePart,
  ProviderProfile,
  Session,
  ToolPart
} from '@shared/contracts'
import { ChatView } from './components/ChatView'
import { Sidebar } from './components/Sidebar'
import {
  SettingsDialog,
  type SettingsTab
} from './components/settings/SettingsDialog'
import { errorMessage } from './lib/format'

interface Toast {
  type: 'error' | 'info'
  text: string
}

function appendTextDelta(
  messages: ChatMessage[],
  event: Extract<ChatEvent, { type: 'text-delta' }>
): ChatMessage[] {
  return messages.map((message) => {
    if (message.id !== event.messageId) return message
    const parts = [...message.parts]
    const index = parts.findIndex((part) => part.type === 'text')
    if (index >= 0) {
      const existing = parts[index] as Extract<MessagePart, { type: 'text' }>
      parts[index] = { type: 'text', text: existing.text + event.delta }
    } else {
      parts.push({ type: 'text', text: event.delta })
    }
    return {
      ...message,
      content: parts
        .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
        .join('\n\n'),
      parts
    }
  })
}

function BootScreen({ error }: { error: string }): React.JSX.Element {
  return (
    <main className="boot-screen">
      <div className="boot-mark">H</div>
      <h1>HuiAgent</h1>
      {error ? (
        <div className="boot-error">
          <AlertCircle size={18} />
          <span>{error}</span>
        </div>
      ) : (
        <p>
          <LoaderCircle size={15} className="spin" />
          正在加载你的个人智能体...
        </p>
      )}
    </main>
  )
}

export default function App(): React.JSX.Element {
  const [boot, setBoot] = useState<BootstrapData | null>(null)
  const [bootError, setBootError] = useState('')
  const [providers, setProviders] = useState<ProviderProfile[]>([])
  const [settings, setSettings] = useState<AgentSettings | null>(null)
  const [sessions, setSessions] = useState<Session[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('providers')
  const [toast, setToast] = useState<Toast | null>(null)
  const currentIdRef = useRef<string | null>(null)
  const bootStarted = useRef(false)

  const currentSession = useMemo(
    () => sessions.find((session) => session.id === currentId) ?? null,
    [sessions, currentId]
  )

  const showToast = useCallback((type: Toast['type'], text: string) => {
    setToast({ type, text })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 5_000)
    return () => window.clearTimeout(timer)
  }, [toast])

  const selectSession = useCallback(
    async (id: string): Promise<void> => {
      currentIdRef.current = id
      setCurrentId(id)
      try {
        setMessages(await window.hui.sessions.messages(id))
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [showToast]
  )

  useEffect(() => {
    if (bootStarted.current) return
    bootStarted.current = true
    void (async () => {
      try {
        const data = await window.hui.bootstrap()
        setBoot(data)
        setProviders(data.providers)
        setSettings(data.settings)
        setSessions(data.sessions)
        let first = data.sessions[0]
        if (!first) {
          first = await window.hui.sessions.create()
          setSessions([first])
        }
        await selectSession(first.id)
      } catch (error) {
        setBootError(errorMessage(error))
      }
    })()
  }, [selectSession])

  useEffect(() => {
    const unsubscribe = window.hui.chat.onEvent((event) => {
      if (event.type === 'run-start') {
        setActiveRunId(event.runId)
        if (event.sessionId === currentIdRef.current) {
          setMessages((previous) => [...previous, event.userMessage])
        }
        return
      }
      if (event.type === 'assistant-start') {
        if (event.sessionId === currentIdRef.current) {
          setMessages((previous) => [...previous, event.message])
        }
        return
      }
      if (event.type === 'text-delta') {
        if (event.sessionId === currentIdRef.current) {
          setMessages((previous) => appendTextDelta(previous, event))
        }
        return
      }
      if (event.type === 'message-update') {
        if (event.sessionId === currentIdRef.current) {
          setMessages((previous) =>
            previous.map((message) => (message.id === event.message.id ? event.message : message))
          )
        }
        return
      }
      if (event.type === 'run-complete') {
        setActiveRunId((previous) => (previous === event.runId ? null : previous))
        void window.hui.sessions.list().then(setSessions)
        return
      }
      if (event.type === 'run-cancelled') {
        setActiveRunId((previous) => (previous === event.runId ? null : previous))
        showToast('info', '已停止生成')
        return
      }
      if (event.type === 'run-error') {
        setActiveRunId((previous) => (previous === event.runId ? null : previous))
        showToast('error', event.error)
        void window.hui.sessions.list().then(setSessions)
      }
    })
    return unsubscribe
  }, [showToast])

  const refreshProviders = useCallback(async (): Promise<void> => {
    setProviders(await window.hui.providers.list())
  }, [])

  const updateSettings = useCallback((next: AgentSettings) => {
    setSettings(next)
  }, [])

  const createSession = useCallback(async (): Promise<Session | null> => {
    try {
      const session = await window.hui.sessions.create()
      setSessions((previous) => [session, ...previous])
      await selectSession(session.id)
      return session
    } catch (error) {
      showToast('error', errorMessage(error))
      return null
    }
  }, [selectSession, showToast])

  const deleteSession = useCallback(
    async (id: string): Promise<void> => {
      try {
        await window.hui.sessions.remove(id)
        const remaining = sessions.filter((session) => session.id !== id)
        setSessions(remaining)
        if (currentIdRef.current === id) {
          if (remaining[0]) await selectSession(remaining[0].id)
          else await createSession()
        }
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [createSession, selectSession, sessions, showToast]
  )

  const sendMessage = useCallback(
    async (text: string): Promise<void> => {
      let sessionId = currentIdRef.current
      if (!sessionId) {
        const session = await createSession()
        if (!session) return
        sessionId = session.id
      }
      try {
        const result = await window.hui.chat.send({ sessionId, text })
        setActiveRunId(result.runId)
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [createSession, showToast]
  )

  const approveTool = useCallback(
    async (part: ToolPart, decision: 'allow' | 'deny'): Promise<void> => {
      if (!activeRunId) return
      try {
        await window.hui.chat.approve({
          runId: activeRunId,
          toolCallId: part.toolCallId,
          decision
        })
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [activeRunId, showToast]
  )

  const openSettings = useCallback((tab = 'providers') => {
    const allowed: SettingsTab[] = ['providers', 'workspace', 'memory', 'mcp', 'agent', 'about']
    setSettingsTab(allowed.includes(tab as SettingsTab) ? (tab as SettingsTab) : 'providers')
    setSettingsOpen(true)
  }, [])

  if (!boot || !settings) return <BootScreen error={bootError} />

  return (
    <div className="app-shell">
      <Sidebar
        sessions={sessions}
        currentId={currentId}
        busy={Boolean(activeRunId)}
        onSelect={(id) => void selectSession(id)}
        onNew={() => void createSession()}
        onSettings={() => openSettings()}
        onDelete={(id) => void deleteSession(id)}
      />
      <ChatView
        session={currentSession}
        messages={messages}
        providers={providers}
        workspacePath={settings.workspacePath}
        activeRunId={activeRunId}
        ready
        onOpenSettings={openSettings}
        onSend={sendMessage}
        onStop={() => {
          if (activeRunId) void window.hui.chat.stop(activeRunId)
        }}
        onApprove={(part, decision) => void approveTool(part, decision)}
      />
      <SettingsDialog
        open={settingsOpen}
        initialTab={settingsTab}
        boot={boot}
        providers={providers}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onProvidersChanged={refreshProviders}
        onSettingsChanged={updateSettings}
      />
      {toast && (
        <div className={`toast ${toast.type}`}>
          {toast.type === 'error' ? <AlertCircle size={17} /> : <Bot size={17} />}
          <span>{toast.text}</span>
          <button type="button" className="icon-button" onClick={() => setToast(null)}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
