import { AlertCircle, Bot, LoaderCircle, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentProfile,
  AgentSettings,
  BootstrapData,
  ChatEvent,
  ChatMessage,
  ComputerStatus,
  ComputerTarget,
  CutOutputProfileSettings,
  MessagePart,
  PermissionMode,
  ProviderProfile,
  Session,
  TrendlumeGenerationProfile,
  ToolPart
} from '@shared/contracts'
import { ChatView } from './components/ChatView'
import { ComputerView } from './components/ComputerView'
import { Sidebar } from './components/Sidebar'
import {
  isActiveTrendlumeTask,
  TrendlumePreviewPanel
} from './components/TrendlumePreviewPanel'
import {
  SettingsDialog,
  type SettingsTab
} from './components/settings/SettingsDialog'
import { errorMessage } from './lib/format'

interface Toast {
  type: 'error' | 'info'
  text: string
}

interface DelegationState {
  messages: ChatMessage[]
  runId: string | null
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'error'
  error?: string
}

interface ComputerGrantView {
  runId: string
  target: ComputerTarget
  windowId: string
  expiresAt: string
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

function appendMessageOnce(
  messages: ChatMessage[],
  message: ChatMessage
): ChatMessage[] {
  if (messages.some((item) => item.id === message.id)) return messages
  return [...messages, message]
}

function applySessionRunEvent(
  sessions: Session[],
  event: ChatEvent
): Session[] {
  const now = new Date().toISOString()
  return sessions.map((session) => {
    if (session.id !== event.sessionId) return session
    if (event.type === 'run-start') {
      return {
        ...session,
        runStatus: 'running',
        runError: null,
        runStep: 0,
        runStartedAt: now,
        runFinishedAt: null
      }
    }
    if (event.type === 'run-progress') {
      return {
        ...session,
        runStatus: 'running',
        runStep: event.step
      }
    }
    if (event.type === 'run-complete') {
      return {
        ...session,
        runStatus: 'completed',
        runError: null,
        runFinishedAt: now
      }
    }
    if (event.type === 'run-cancelled') {
      return {
        ...session,
        runStatus: 'cancelled',
        runError: null,
        runFinishedAt: now
      }
    }
    if (event.type === 'run-error') {
      return {
        ...session,
        runStatus: 'error',
        runError: event.error,
        runFinishedAt: now
      }
    }
    return session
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
  const [agentProfiles, setAgentProfiles] = useState<AgentProfile[]>([])
  const [settings, setSettings] = useState<AgentSettings | null>(null)
  const [sessions, setSessions] = useState<Session[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [delegations, setDelegations] = useState<
    Record<string, DelegationState>
  >({})
  const [activeRuns, setActiveRuns] = useState<Record<string, string>>({})
  const [syncingModels, setSyncingModels] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('providers')
  const [toast, setToast] = useState<Toast | null>(null)
  const [view, setView] = useState<'chat' | 'computer'>('chat')
  const [trendlumePreviewOpen, setTrendlumePreviewOpen] = useState(false)
  const [trendlumeRefreshKey, setTrendlumeRefreshKey] = useState(0)
  const [computerStatus, setComputerStatus] = useState<ComputerStatus | null>(null)
  const [computerGrant, setComputerGrant] = useState<ComputerGrantView | null>(null)
  const [branching, setBranching] = useState(false)
  const currentIdRef = useRef<string | null>(null)
  const bootStarted = useRef(false)
  const agentSelectionBusyRef = useRef(false)
  const endedRunIdsRef = useRef(new Set<string>())
  const branchBusyRef = useRef(false)

  const currentSession = useMemo(
    () => sessions.find((session) => session.id === currentId) ?? null,
    [sessions, currentId]
  )
  const activeRunId = currentId ? (activeRuns[currentId] ?? null) : null
  const currentAgent = useMemo(
    () =>
      currentSession?.agentProfileId
        ? (agentProfiles.find(
            (agent) => agent.id === currentSession.agentProfileId
          ) ?? null)
        : null,
    [agentProfiles, currentSession?.agentProfileId]
  )
  const isVideoCreatorAgent = currentAgent?.name === 'VideoCreatorAgent'
  const runningSessionIds = useMemo(
    () => new Set(Object.keys(activeRuns)),
    [activeRuns]
  )

  const showToast = useCallback((type: Toast['type'], text: string) => {
    setToast({ type, text })
  }, [])

  useEffect(() => {
    setTrendlumePreviewOpen(false)
  }, [currentId, isVideoCreatorAgent])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 5_000)
    return () => window.clearTimeout(timer)
  }, [toast])

  const loadDelegations = useCallback((loaded: ChatMessage[]): void => {
    const refs = loaded.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === 'tool' && part.delegation
          ? [{ delegation: part.delegation, status: part.status }]
          : []
      )
    )
    if (refs.length === 0) {
      setDelegations({})
      return
    }
    void Promise.all(
      refs.map(
        async (ref) =>
          [
            ref.delegation.childSessionId,
            await window.hui.sessions
              .messages(ref.delegation.childSessionId)
              .catch(() => [] as ChatMessage[]),
            ref.status
          ] as const
      )
    ).then((entries) => {
      setDelegations(
        Object.fromEntries(
          entries.map(([childSessionId, childMessages, status]) => [
            childSessionId,
            {
              messages: childMessages,
              runId: null,
              status:
                status === 'completed'
                  ? 'completed'
                  : status === 'error'
                    ? 'error'
                    : 'idle'
            }
          ])
        )
      )
    })
  }, [])

  const selectSession = useCallback(
    async (id: string, agentProfileId?: string | null): Promise<void> => {
      currentIdRef.current = id
      setCurrentId(id)
      if (agentProfileId !== undefined) setSelectedAgentId(agentProfileId)
      setView('chat')
      setComputerStatus(null)
      setComputerGrant(null)
      try {
        const loaded = await window.hui.sessions.messages(id)
        setMessages(loaded)
        loadDelegations(loaded)
      const updated = await window.hui.sessions.setUnread(id, false)
      setSessions((current) =>
        current.map((session) => (session.id === id ? updated : session))
      )
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [loadDelegations, showToast]
  )

  useEffect(() => {
    return window.hui.video.onOpenSession((sessionId) => {
      void selectSession(sessionId)
    })
  }, [selectSession])

  useEffect(() => {
    if (bootStarted.current) return
    bootStarted.current = true
    void (async () => {
      try {
        const data = await window.hui.bootstrap()
        setBoot(data)
        setProviders(data.providers)
        setAgentProfiles(data.agentProfiles)
        setSettings(data.settings)
        setSessions(data.sessions)
        void window.hui.providers
          .syncMagpie()
          .then((synced) => {
            if (!synced) return
            setProviders((previous) =>
              previous.some((provider) => provider.id === synced.id)
                ? previous.map((provider) => (provider.id === synced.id ? synced : provider))
                : [synced, ...previous]
            )
          })
          .catch(() => {
            // Magpie may be stopped; the imported provider remains usable.
          })
        let first = data.sessions.find((session) => !session.archivedAt)
        if (!first) {
          first = await window.hui.sessions.create(null)
          setSessions([first])
        }
        await selectSession(first.id, first.agentProfileId)
      } catch (error) {
        setBootError(errorMessage(error))
      }
    })()
  }, [selectSession])

  useEffect(() => {
    const unsubscribe = window.hui.chat.onEvent((event) => {
      if (event.runId === event.rootRunId) {
        setSessions((previous) => applySessionRunEvent(previous, event))
        if (event.type === 'run-start') {
          endedRunIdsRef.current.delete(event.runId)
          setActiveRuns((previous) => ({
            ...previous,
            [event.rootSessionId]: event.runId
          }))
        } else if (
          event.type === 'run-complete' ||
          event.type === 'run-cancelled' ||
          event.type === 'run-error'
        ) {
          endedRunIdsRef.current.add(event.runId)
          setActiveRuns((previous) => {
            if (previous[event.rootSessionId] !== event.runId) return previous
            const next = { ...previous }
            delete next[event.rootSessionId]
            return next
          })
        }
      }
      if (event.rootSessionId !== currentIdRef.current) return
      if (event.type === 'message-appended') {
        if (event.sessionId === currentIdRef.current) {
          setMessages((previous) => appendMessageOnce(previous, event.message))
          return
        }
        setDelegations((previous) => {
          const current = previous[event.sessionId] ?? {
            messages: [],
            runId: event.runId,
            status: 'completed' as const
          }
          return {
            ...previous,
            [event.sessionId]: {
              ...current,
              messages: appendMessageOnce(current.messages, event.message)
            }
          }
        })
        return
      }
      if (event.runId !== event.rootRunId) {
        const childSessionId = event.sessionId
        const updateChild = (
          update: (current: DelegationState) => DelegationState
        ): void => {
          setDelegations((previous) => {
            const current = previous[childSessionId] ?? {
              messages: [],
              runId: event.runId,
              status: 'running'
            }
            return {
              ...previous,
              [childSessionId]: update(current)
            }
          })
        }
        if (event.type === 'run-start') {
          updateChild((current) => ({
            ...current,
            runId: event.runId,
            status: 'running',
            error: undefined,
            messages: [...current.messages, event.userMessage]
          }))
          return
        }
        if (event.type === 'assistant-start') {
          updateChild((current) => ({
            ...current,
            runId: event.runId,
            status: 'running',
            messages: [...current.messages, event.message]
          }))
          return
        }
        if (event.type === 'text-delta') {
          updateChild((current) => ({
            ...current,
            messages: appendTextDelta(current.messages, event)
          }))
          return
        }
        if (event.type === 'message-update') {
          updateChild((current) => ({
            ...current,
            messages: current.messages.map((message) =>
              message.id === event.message.id ? event.message : message
            )
          }))
          return
        }
        if (event.type === 'run-complete') {
          updateChild((current) => ({ ...current, status: 'completed' }))
          return
        }
        if (event.type === 'run-cancelled') {
          updateChild((current) => ({
            ...current,
            status: 'cancelled',
            error: '子任务已取消'
          }))
          return
        }
        if (event.type === 'run-error') {
          updateChild((current) => ({
            ...current,
            status: 'error',
            error: event.error
          }))
        }
        return
      }
      if (event.type === 'run-start') {
        setComputerGrant(null)
        setMessages((previous) => [...previous, event.userMessage])
        return
      }
      if (event.type === 'assistant-start') {
        setMessages((previous) => [...previous, event.message])
        return
      }
      if (event.type === 'text-delta') {
        setMessages((previous) => appendTextDelta(previous, event))
        return
      }
      if (event.type === 'message-update') {
        setMessages((previous) =>
          previous.map((message) =>
            message.id === event.message.id ? event.message : message
          )
        )
        return
      }
      if (event.type === 'run-complete') {
        setComputerGrant(null)
        void window.hui.sessions.list().then(setSessions)
        return
      }
      if (event.type === 'run-cancelled') {
        setComputerGrant(null)
        showToast('info', '已停止生成')
        return
      }
      if (event.type === 'run-error') {
        setComputerGrant(null)
        showToast('error', event.error)
        void window.hui.sessions.list().then(setSessions)
        return
      }
      if (event.type === 'computer-grant') {
        setComputerGrant({
          runId: event.runId,
          target: event.target,
          windowId: event.windowId,
          expiresAt: event.expiresAt
        })
        return
      }
      if (event.type === 'computer-grant-revoked') {
        setComputerGrant((previous) =>
          previous?.runId === event.runId ? null : previous
        )
      }
    })
    return unsubscribe
  }, [showToast])

  const refreshProviders = useCallback(async (): Promise<void> => {
    const [nextProviders, nextAgentProfiles] = await Promise.all([
      window.hui.providers.list(),
      window.hui.agents.list()
    ])
    setProviders(nextProviders)
    setAgentProfiles(nextAgentProfiles)
  }, [])

  const refreshAgentProfiles = useCallback(async (): Promise<void> => {
    setAgentProfiles(await window.hui.agents.list())
  }, [])

  const saveSessionVideoProfile = useCallback(
    async (
      sessionId: string,
      videoProfile: CutOutputProfileSettings
    ): Promise<void> => {
      const saved = await window.hui.sessions.setVideoProfile(
        sessionId,
        videoProfile
      )
      setSessions((current) =>
        current.map((item) => (item.id === saved.id ? saved : item))
      )
    },
    []
  )

  const saveSessionTrendlumeProfile = useCallback(
    async (
      sessionId: string,
      profile: TrendlumeGenerationProfile
    ): Promise<void> => {
      const saved = await window.hui.sessions.setTrendlumeProfile(
        sessionId,
        profile
      )
      setSessions((current) =>
        current.map((item) => (item.id === saved.id ? saved : item))
      )
    },
    []
  )

  const syncMagpieModels = useCallback(async (): Promise<void> => {
    setSyncingModels(true)
    try {
      const synced = await window.hui.providers.syncMagpie()
      if (!synced) {
        showToast('info', '尚未导入 Magpie 配置，请先在设置中导入全部模型')
        return
      }
      setProviders((previous) =>
        previous.some((provider) => provider.id === synced.id)
          ? previous.map((provider) => (provider.id === synced.id ? synced : provider))
          : [synced, ...previous]
      )
      showToast('info', `已从 Magpie 同步 ${synced.models.length} 个模型`)
    } catch (error) {
      showToast('error', errorMessage(error))
    } finally {
      setSyncingModels(false)
    }
  }, [showToast])

  const changeSessionModel = useCallback(
    async (model: string): Promise<void> => {
      const sessionId = currentIdRef.current
      if (!sessionId) return
      if (activeRunId) {
        showToast('error', '请先停止当前任务，再修改模型')
        return
      }
      try {
        const updated = await window.hui.sessions.setModel(sessionId, model)
        setSessions((previous) =>
          previous.map((session) => (session.id === updated.id ? updated : session))
        )
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [activeRunId, showToast]
  )

  const changeSessionReasoningEffort = useCallback(
    async (effort: import('@shared/contracts').ReasoningEffort | null): Promise<void> => {
      const sessionId = currentIdRef.current
      if (!sessionId) return
      if (activeRunId) {
        showToast('error', '请先停止当前任务，再修改思考档位')
        return
      }
      try {
        const updated = await window.hui.sessions.setReasoningEffort(sessionId, effort)
        setSessions((previous) =>
          previous.map((session) => (session.id === updated.id ? updated : session))
        )
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [activeRunId, showToast]
  )

  const changeSessionPermission = useCallback(
    async (mode: PermissionMode): Promise<void> => {
      const sessionId = currentIdRef.current
      if (!sessionId) return
      if (activeRunId) {
        showToast('error', '请先停止当前任务，再修改对话权限')
        return
      }
      try {
        const updated = await window.hui.sessions.setPermissionMode(
          sessionId,
          mode
        )
        setSessions((previous) =>
          previous.map((session) =>
            session.id === updated.id ? updated : session
          )
        )
        showToast(
          mode === 'full' ? 'error' : 'info',
          mode === 'full'
            ? '已启用完全访问权限，请谨慎执行任务'
            : `对话权限已切换为${mode === 'auto' ? '帮我批准' : '请求批准'}`
        )
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [activeRunId, showToast]
  )

  const changeSessionGoal = useCallback(
    async (goal: string | null): Promise<boolean> => {
      const sessionId = currentIdRef.current
      if (!sessionId) return false
      if (activeRunId) {
        showToast('error', '请先停止当前任务，再修改目标')
        return false
      }
      try {
        const updated = await window.hui.sessions.setGoal(sessionId, goal)
        setSessions((previous) =>
          previous.map((session) =>
            session.id === updated.id ? updated : session
          )
        )
        showToast('info', goal ? '会话目标已保存' : '会话目标已清除')
        return true
      } catch (error) {
        showToast('error', errorMessage(error))
        return false
      }
    },
    [activeRunId, showToast]
  )

  const changeSessionPlanMode = useCallback(
    async (enabled: boolean): Promise<void> => {
      const sessionId = currentIdRef.current
      if (!sessionId) return
      if (activeRunId) {
        showToast('error', '请先停止当前任务，再切换计划模式')
        return
      }
      try {
        const updated = await window.hui.sessions.setPlanMode(sessionId, enabled)
        setSessions((previous) =>
          previous.map((session) =>
            session.id === updated.id ? updated : session
          )
        )
        showToast(
          'info',
          enabled ? '已进入计划模式：仅允许只读分析' : '已退出计划模式'
        )
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [activeRunId, showToast]
  )

  const compactSession = useCallback(async (): Promise<void> => {
    const sessionId = currentIdRef.current
    if (!sessionId) return
    if (activeRunId) {
      showToast('error', '请先停止当前任务，再压缩上下文')
      return
    }
    if (
      !window.confirm(
        '将把较早的对话整理成摘要并加入后续上下文。原始消息仍会保留在会话记录和导出文件中。是否继续？'
      )
    ) {
      return
    }
    try {
      const updated = await window.hui.chat.compact(sessionId)
      setSessions((previous) =>
        previous.map((session) =>
          session.id === updated.id ? updated : session
        )
      )
      showToast('info', '上下文已压缩')
    } catch (error) {
      showToast('error', errorMessage(error))
    }
  }, [activeRunId, showToast])

  const exportSession = useCallback(async (): Promise<void> => {
    const sessionId = currentIdRef.current
    if (!sessionId) return
    if (activeRunId) {
      showToast('error', '请先停止当前任务，再导出会话')
      return
    }
    try {
      const path = await window.hui.sessions.exportZip(sessionId)
      if (path) showToast('info', `会话已导出到 ${path}`)
    } catch (error) {
      showToast('error', errorMessage(error))
    }
  }, [activeRunId, showToast])

  const saveFeedback = useCallback(
    async (text: string): Promise<boolean> => {
      try {
        await window.hui.feedback.save({
          sessionId: currentIdRef.current,
          text
        })
        showToast('info', '反馈已保存到本地')
        return true
      } catch (error) {
        showToast('error', errorMessage(error))
        return false
      }
    },
    [showToast]
  )

  const runSessionTool = useCallback(
    (toolKey: string, input: unknown): void => {
      const sessionId = currentIdRef.current
      if (!sessionId) {
        showToast('error', '请先创建或选择一个会话')
        return
      }
      if (activeRunId) {
        showToast('error', '当前会话正在运行，请先停止')
        return
      }
      void window.hui.chat
        .runTool({ sessionId, toolKey, input })
        .catch((error) => showToast('error', errorMessage(error)))
    },
    [activeRunId, showToast]
  )

  const openLogs = useCallback((): void => {
    void window.hui.app
      .openLogsDir()
      .catch((error) => showToast('error', errorMessage(error)))
  }, [showToast])

  const updateSettings = useCallback((next: AgentSettings) => {
    setSettings(next)
  }, [])

  const createSessionForAgent = useCallback(
    async (
      agentProfileId: string | null,
      workspacePath?: string | null
    ): Promise<Session | null> => {
      try {
        const folder =
          workspacePath === undefined
            ? agentProfileId
              ? (agentProfiles.find((agent) => agent.id === agentProfileId)
                  ?.workspacePath ?? null)
              : (sessions.find(
                  (session) => session.id === currentIdRef.current
                )?.workspacePath ??
                settings?.workspacePath ??
                null)
            : workspacePath
        const session = await window.hui.sessions.create(
          agentProfileId,
          folder
        )
        setSessions((previous) => [session, ...previous])
        setView('chat')
        await selectSession(session.id, session.agentProfileId)
        return session
      } catch (error) {
        showToast('error', errorMessage(error))
        return null
      }
    },
    [agentProfiles, selectSession, sessions, settings?.workspacePath, showToast]
  )

  const createSession = useCallback(
    (workspacePath?: string | null): Promise<Session | null> =>
      createSessionForAgent(selectedAgentId, workspacePath),
    [createSessionForAgent, selectedAgentId]
  )

  const selectAgent = useCallback(
    async (agentProfileId: string | null): Promise<void> => {
      if (agentSelectionBusyRef.current) return
      const profile = agentProfileId
        ? agentProfiles.find((agent) => agent.id === agentProfileId)
        : null
      if (agentProfileId && !profile?.enabled) {
        showToast('error', `子 Agent“${profile?.name ?? '未知'}”已停用`)
        return
      }
      const first = sessions.find(
        (session) =>
          session.agentProfileId === agentProfileId && !session.archivedAt
      )
      if (first) {
        await selectSession(first.id, agentProfileId)
        return
      }
      agentSelectionBusyRef.current = true
      setSelectedAgentId(agentProfileId)
      setView('chat')
      currentIdRef.current = null
      setCurrentId(null)
      setMessages([])
      setDelegations({})
      try {
        await createSessionForAgent(agentProfileId)
      } finally {
        agentSelectionBusyRef.current = false
      }
    },
    [
      agentProfiles,
      createSessionForAgent,
      selectSession,
      sessions,
      showToast
    ]
  )

  const createSessionInNewFolder = useCallback(async (): Promise<void> => {
    try {
      const path = await window.hui.workspace.choose()
      if (!path) return
      await createSession(path)
    } catch (error) {
      showToast('error', errorMessage(error))
    }
  }, [createSession, selectedAgentId, showToast])

  const deleteSession = useCallback(
    async (id: string): Promise<void> => {
      try {
        await window.hui.sessions.remove(id)
        const remaining = sessions.filter((session) => session.id !== id)
        setSessions(remaining)
        if (currentIdRef.current === id) {
          const next = remaining.find(
            (session) =>
              session.agentProfileId === selectedAgentId && !session.archivedAt
          )
          if (next) await selectSession(next.id, next.agentProfileId)
          else {
            currentIdRef.current = null
            setCurrentId(null)
            setMessages([])
            setDelegations({})
          }
        }
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [selectSession, selectedAgentId, sessions, showToast]
  )

  const renameSession = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      try {
        const updated = await window.hui.sessions.rename(id, title)
        setSessions((current) =>
          current.map((session) => (session.id === id ? updated : session))
        )
        return true
      } catch (error) {
        showToast('error', errorMessage(error))
        return false
      }
    },
    [showToast]
  )

  const toggleSessionPinned = useCallback(
    async (session: Session): Promise<void> => {
      try {
        const updated = await window.hui.sessions.setPinned(
          session.id,
          !session.pinnedAt
        )
        setSessions((current) =>
          current.map((item) => (item.id === updated.id ? updated : item))
        )
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [showToast]
  )

  const toggleSessionUnread = useCallback(
    async (session: Session): Promise<void> => {
      try {
        const updated = await window.hui.sessions.setUnread(
          session.id,
          !session.unread
        )
        setSessions((current) =>
          current.map((item) => (item.id === updated.id ? updated : item))
        )
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [showToast]
  )

  const archiveSession = useCallback(
    async (id: string): Promise<void> => {
      if (runningSessionIds.has(id)) {
        showToast('error', '当前会话正在运行，请先停止任务再归档')
        return
      }
      try {
        const archived = await window.hui.sessions.setArchived(id, true)
        const nextSessions = sessions.map((session) =>
          session.id === id ? archived : session
        )
        setSessions(nextSessions)
        if (currentIdRef.current === id) {
          const next = nextSessions.find(
            (session) =>
              session.agentProfileId === selectedAgentId && !session.archivedAt
          )
          if (next) await selectSession(next.id, next.agentProfileId)
          else {
            currentIdRef.current = null
            setCurrentId(null)
            setMessages([])
            setDelegations({})
          }
        }
        showToast('info', '会话已归档，可在“设置 → 归档”中恢复')
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [runningSessionIds, selectSession, selectedAgentId, sessions, showToast]
  )

  const restoreSession = useCallback(
    async (id: string): Promise<void> => {
      try {
        const restored = await window.hui.sessions.setArchived(id, false)
        setSessions((current) =>
          current.map((session) => (session.id === id ? restored : session))
        )
        showToast('info', '会话已恢复到侧栏')
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [showToast]
  )

  const branchSession = useCallback(
    async (
      sourceId: string,
      throughMessageId: string | null = null
    ): Promise<void> => {
      if (branchBusyRef.current) return
      branchBusyRef.current = true
      setBranching(true)
      try {
        const branched = await window.hui.sessions.branch(
          sourceId,
          throughMessageId
        )
        setSessions((current) => [branched, ...current])
        await selectSession(branched.id, branched.agentProfileId)
        showToast(
          'info',
          throughMessageId
            ? '已从所选回复创建新对话分支'
            : '已创建新对话分支'
        )
      } catch (error) {
        showToast('error', errorMessage(error))
      } finally {
        branchBusyRef.current = false
        setBranching(false)
      }
    },
    [selectSession, showToast]
  )

  const promoteDelegation = useCallback(
    async (childSessionId: string): Promise<void> => {
      try {
        const promoted = await window.hui.sessions.promoteDelegated(
          childSessionId
        )
        const nextSessions = await window.hui.sessions.list()
        setSessions(nextSessions)
        setSelectedAgentId(promoted.agentProfileId)
        await selectSession(promoted.id, promoted.agentProfileId)
        showToast('info', '子会话已转为独立会话')
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [selectSession, showToast]
  )

  const sendMessage = useCallback(
    async (text: string, attachmentIds: string[]): Promise<boolean> => {
      let sessionId = currentIdRef.current
      if (!sessionId) {
        const session = await createSession()
        if (!session) return false
        sessionId = session.id
      }
      try {
        const result = await window.hui.chat.send({
          sessionId,
          text,
          attachmentIds
        })
        setActiveRuns((previous) => {
          if (endedRunIdsRef.current.has(result.runId)) return previous
          return {
            ...previous,
            [sessionId]: result.runId
          }
        })
        return true
      } catch (error) {
        showToast('error', errorMessage(error))
        return false
      }
    },
    [createSession, showToast]
  )

  const approveTool = useCallback(
    async (
      part: ToolPart,
      decision: 'allow' | 'allow-task' | 'deny',
      runId: string | null
    ): Promise<void> => {
      if (!runId) return
      try {
        await window.hui.chat.approve({
          runId,
          toolCallId: part.toolCallId,
          decision
        })
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [showToast]
  )

  const answerQuestion = useCallback(
    async (
      part: ToolPart,
      answer: string,
      runId: string
    ): Promise<void> => {
      try {
        await window.hui.chat.answerQuestion({
          runId,
          toolCallId: part.toolCallId,
          answer
        })
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [showToast]
  )

  const changeComputerTarget = useCallback(
    async (target: ComputerTarget): Promise<void> => {
      const sessionId = currentIdRef.current
      if (!sessionId) return
      if (
        target === 'host' &&
        sessions.find((session) => session.id === sessionId)?.kind === 'delegated'
      ) {
        showToast('error', '请先把委派子会话转为独立会话')
        return
      }
      if (activeRunId) {
        showToast('error', '请先停止当前任务，再切换电脑目标')
        return
      }
      if (target === 'host') {
        const first = window.confirm(
          '危险：切换后 HuiAgent 将能够操作你的当前 Windows 桌面，而不是隔离虚拟机。\n\n是否继续？'
        )
        if (!first) return
        const second = window.confirm(
          '最终确认：你的鼠标、键盘、应用和文件都将暴露给 HuiAgent。\n\n切换到当前 Windows？'
        )
        if (!second) return
      }
      try {
        const updated = await window.hui.sessions.setComputerTarget(
          sessionId,
          target,
          'HOST'
        )
        setSessions((previous) =>
          previous.map((session) => (session.id === updated.id ? updated : session))
        )
        setComputerStatus(null)
        showToast(
          target === 'host' ? 'error' : 'info',
          target === 'host'
            ? '当前会话已切换到你的 Windows 桌面，请保持警惕'
            : '已切回隔离的 Agent 虚拟机'
        )
      } catch (error) {
        showToast('error', errorMessage(error))
      }
    },
    [activeRunId, sessions, showToast]
  )

  const revokeComputerGrant = useCallback(async (): Promise<void> => {
    if (!computerGrant) return
    try {
      await window.hui.chat.revokeComputerGrant(computerGrant.runId)
      setComputerGrant(null)
      showToast('info', '已撤销本任务的电脑操作授权')
    } catch (error) {
      showToast('error', errorMessage(error))
    }
  }, [computerGrant, showToast])

  const openSettings = useCallback((tab = 'providers') => {
    const allowed: SettingsTab[] = [
      'capabilities',
      'providers',
      'workspace',
      'archive',
      'memory',
      'mcp',
      'plugins',
      'skills',
      'agent',
      'video',
      'about'
    ]
    setSettingsTab(allowed.includes(tab as SettingsTab) ? (tab as SettingsTab) : 'providers')
    setSettingsOpen(true)
  }, [])

  const toggleTrendlumePreview = useCallback((): void => {
    if (trendlumePreviewOpen) {
      setTrendlumePreviewOpen(false)
      return
    }
    if (!currentId) return
    void window.hui.trendlume
      .listSessionTasks(currentId)
      .then((tasks) => {
        if (!tasks.some(isActiveTrendlumeTask)) {
          showToast('info', '当前会话没有进行中的视频任务')
          return
        }
        setTrendlumeRefreshKey((key) => key + 1)
        setTrendlumePreviewOpen(true)
      })
      .catch((caught) => showToast('error', errorMessage(caught)))
  }, [currentId, showToast, trendlumePreviewOpen])

  const closeTrendlumePreview = useCallback((): void => {
    setTrendlumePreviewOpen(false)
  }, [])

  if (!boot || !settings) return <BootScreen error={bootError} />

  const selectedAgent =
    agentProfiles.find((agent) => agent.id === selectedAgentId) ?? null
  const visibleSessions = sessions.filter(
    (session) =>
      session.agentProfileId === selectedAgentId && !session.archivedAt
  )
  const canCreateSession = selectedAgentId === null || Boolean(selectedAgent?.enabled)
  const auxPanelOpen =
    view === 'chat' &&
    trendlumePreviewOpen &&
    isVideoCreatorAgent &&
    Boolean(currentId)

  return (
    <div className={`app-shell ${auxPanelOpen ? 'has-aux-panel' : ''}`}>
      <Sidebar
        sessions={visibleSessions}
        agentProfiles={agentProfiles}
        selectedAgentId={selectedAgentId}
        defaultWorkspacePath={settings.workspacePath}
        currentId={currentId}
        runningSessionIds={runningSessionIds}
        canCreate={canCreateSession}
        canCreateFolder={
          selectedAgentId === null || Boolean(selectedAgent?.enabled)
        }
        computerActive={view === 'computer'}
        onSelectAgent={selectAgent}
        onSelect={(id) => {
          const session = sessions.find((item) => item.id === id)
          void selectSession(id, session?.agentProfileId)
        }}
        onNew={() => void createSession()}
        onNewInFolder={(workspacePath) => void createSession(workspacePath)}
        onNewFolder={() => void createSessionInNewFolder()}
        onComputer={() => setView('computer')}
        onSettings={() => openSettings()}
        onDelete={(id) => void deleteSession(id)}
        onRename={renameSession}
        onTogglePinned={(session) => void toggleSessionPinned(session)}
        onToggleUnread={(session) => void toggleSessionUnread(session)}
        onArchive={(id) => void archiveSession(id)}
        onBranch={(id) => void branchSession(id)}
      />
      {view === 'computer' ? (
        <ComputerView
          session={currentSession}
          status={computerStatus}
          onStatus={setComputerStatus}
          onTargetChange={(target) => void changeComputerTarget(target)}
          onToast={showToast}
        />
      ) : (
        <>
          <ChatView
            session={currentSession}
            messages={messages}
            providers={providers}
            agentProfiles={agentProfiles}
            selectedAgentId={selectedAgentId}
            delegations={delegations}
            workspacePath={
              currentSession?.workspacePath ??
              selectedAgent?.workspacePath ??
              settings.workspacePath
            }
            activeRunId={activeRunId}
            branching={branching}
            syncingModels={syncingModels}
            ready
            trendlumePreviewOpen={trendlumePreviewOpen}
            trendlumePreviewAvailable={isVideoCreatorAgent}
            onToggleTrendlumePreview={toggleTrendlumePreview}
            onOpenSettings={openSettings}
            onSend={sendMessage}
            onModelChange={(model) => void changeSessionModel(model)}
            onReasoningEffortChange={(effort) => void changeSessionReasoningEffort(effort)}
            onPermissionChange={(mode) =>
              void changeSessionPermission(mode)
            }
            onGoalChange={(goal) => changeSessionGoal(goal)}
            onPlanModeChange={(enabled) =>
              void changeSessionPlanMode(enabled)
            }
            onCompact={() => compactSession()}
            onExport={() => exportSession()}
            onFeedback={(text) => saveFeedback(text)}
            onSaveVideoProfile={saveSessionVideoProfile}
            onSaveTrendlumeProfile={saveSessionTrendlumeProfile}
            onRunTool={runSessionTool}
            onOpenLogs={openLogs}
            onToast={showToast}
            onSyncModels={() => void syncMagpieModels()}
            onComputerTargetChange={(target) => void changeComputerTarget(target)}
            computerGrant={computerGrant}
            onRevokeComputerGrant={() => void revokeComputerGrant()}
            onStop={() => {
              if (activeRunId) void window.hui.chat.stop(activeRunId)
            }}
            onApprove={(part, decision, runId) =>
              void approveTool(part, decision, runId)
            }
            onAnswerQuestion={answerQuestion}
            onBranch={(messageId) => {
              const sessionId = currentIdRef.current
              if (sessionId) void branchSession(sessionId, messageId)
            }}
            onPromote={(childSessionId) => void promoteDelegation(childSessionId)}
            onStopRun={(runId) => void window.hui.chat.stop(runId)}
          />
          {auxPanelOpen && (
            <TrendlumePreviewPanel
              sessionId={currentId!}
              refreshKey={trendlumeRefreshKey}
              onReload={() =>
                setTrendlumeRefreshKey((current) => current + 1)
              }
              onClose={closeTrendlumePreview}
            />
          )}
        </>
      )}
      <SettingsDialog
        open={settingsOpen}
        initialTab={settingsTab}
        boot={boot}
        providers={providers}
        agentProfiles={agentProfiles}
        settings={settings}
        sessions={sessions}
        onClose={() => setSettingsOpen(false)}
        onProvidersChanged={refreshProviders}
        onAgentsChanged={refreshAgentProfiles}
        onSettingsChanged={updateSettings}
        onRestoreSession={(id) => void restoreSession(id)}
        onDeleteSession={(id) => void deleteSession(id)}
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
