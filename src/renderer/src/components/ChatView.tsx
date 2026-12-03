import {
  ArrowUp,
  Bot,
  FolderOpen,
  RefreshCw,
  Square,
  UserRound,
  Wrench
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type {
  ChatMessage,
  ProviderProfile,
  Session,
  ToolPart
} from '@shared/contracts'
import { truncateMiddle } from '../lib/format'
import { Markdown } from './Markdown'
import { ToolCard } from './ToolCard'

function MessageBubble({
  message,
  activeRunId,
  onApprove
}: {
  message: ChatMessage
  activeRunId: string | null
  onApprove: (part: ToolPart, decision: 'allow' | 'deny') => void
}): React.JSX.Element {
  if (message.role === 'user') {
    return (
      <div className="message-row user-row">
        <div className="message-avatar user-avatar">
          <UserRound size={16} />
        </div>
        <div className="user-bubble">{message.content}</div>
      </div>
    )
  }

  return (
    <div className="message-row assistant-row">
      <div className="message-avatar assistant-avatar">
        <Bot size={17} />
      </div>
      <div className="assistant-body">
        {message.parts.map((part, index) =>
          part.type === 'text' ? (
            <div className="markdown-body" key={`text-${index}`}>
              <Markdown>{part.text}</Markdown>
            </div>
          ) : (
            <ToolCard
              key={part.toolCallId}
              part={part}
              canApprove={Boolean(activeRunId) && part.status === 'pending'}
              onApprove={(decision) => onApprove(part, decision)}
            />
          )
        )}
        {message.parts.length === 0 && (
          <div className="typing-dots" aria-label="正在生成">
            <span />
            <span />
            <span />
          </div>
        )}
      </div>
    </div>
  )
}

const suggestions = [
  '介绍一下你能做什么，以及如何安全使用工具。',
  '帮我梳理当前工作区的项目结构。',
  '请记住：我偏好简洁、直接、可执行的中文回答。'
]

export function ChatView({
  session,
  messages,
  providers,
  workspacePath,
  activeRunId,
  ready,
  onOpenSettings,
  onSend,
  onStop,
  onApprove
}: {
  session: Session | null
  messages: ChatMessage[]
  providers: ProviderProfile[]
  workspacePath: string | null
  activeRunId: string | null
  ready: boolean
  onOpenSettings: (tab?: string) => void
  onSend: (text: string) => Promise<void>
  onStop: () => void
  onApprove: (part: ToolPart, decision: 'allow' | 'deny') => void
}): React.JSX.Element {
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const feedRef = useRef<HTMLDivElement>(null)
  const provider = providers.find((item) => item.isDefault) ?? providers[0]
  const busy = Boolean(activeRunId) || sending

  useEffect(() => {
    const feed = feedRef.current
    if (!feed) return
    feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' })
  }, [messages, activeRunId])

  const submit = async (): Promise<void> => {
    const text = input.trim()
    if (!text || busy) return
    if (!provider) {
      onOpenSettings('providers')
      return
    }
    setInput('')
    setSending(true)
    try {
      await onSend(text)
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="chat-shell">
      <header className="chat-header">
        <div>
          <h1>{session?.title ?? 'HuiAgent'}</h1>
          <div className="header-meta">
            <span className={`meta-chip ${provider ? '' : 'danger'}`}>
              <RefreshCw size={12} />
              {provider?.model ?? '未配置模型'}
            </span>
            <button
              type="button"
              className="meta-chip workspace-chip"
              onClick={() => onOpenSettings('workspace')}
              title={workspacePath ?? '选择工作区'}
            >
              <FolderOpen size={12} />
              {workspacePath ? truncateMiddle(workspacePath, 42) : '选择工作区'}
            </button>
          </div>
        </div>
        <button
          type="button"
          className="header-settings"
          title="打开设置"
          onClick={() => onOpenSettings()}
        >
          <Wrench size={16} />
        </button>
      </header>

      <div className="message-feed" ref={feedRef}>
        {messages.length === 0 ? (
          <div className="welcome">
            <div className="welcome-orbit">
              <div className="welcome-mark">H</div>
            </div>
            <div className="eyebrow">LOCAL-FIRST AI AGENT</div>
            <h2>你好，我是 HuiAgent</h2>
            <p>
              我可以对话、记住重要信息，并在你逐次批准后读取文件、执行命令或调用 MCP 工具。
            </p>
            {!provider && (
              <button
                type="button"
                className="button primary"
                onClick={() => onOpenSettings('providers')}
              >
                先配置模型
              </button>
            )}
            {provider && (
              <div className="suggestion-grid">
                {suggestions.map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion}
                    onClick={() => setInput(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="message-stack">
            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                activeRunId={activeRunId}
                onApprove={onApprove}
              />
            ))}
          </div>
        )}
      </div>

      <div className="composer-wrap">
        {!provider && (
          <div className="inline-warning">
            还没有配置模型。请先添加 DeepSeek 或其他 OpenAI 兼容服务。
          </div>
        )}
        <div className={`composer ${busy ? 'busy' : ''}`}>
          <textarea
            value={input}
            placeholder={provider ? '给 HuiAgent 发消息…' : '请先配置模型'}
            rows={1}
            disabled={!ready}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void submit()
              }
            }}
          />
          {busy ? (
            <button type="button" className="send-button stop" onClick={onStop} title="停止生成">
              <Square size={15} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              className="send-button"
              disabled={!input.trim() || !provider}
              onClick={() => void submit()}
              title="发送"
            >
              <ArrowUp size={18} />
            </button>
          )}
        </div>
        <div className="composer-hint">
          <span>Enter 发送 · Shift + Enter 换行</span>
          <span>工具调用需要逐次批准</span>
        </div>
      </div>
    </section>
  )
}
