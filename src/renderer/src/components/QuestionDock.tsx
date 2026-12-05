import { MessageSquare, Send } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { PendingQuestion } from '@shared/activity'
import type { ToolPart } from '@shared/contracts'

export function QuestionDock({
  questions,
  onAnswer
}: {
  questions: PendingQuestion[]
  onAnswer: (
    part: ToolPart,
    answer: string,
    runId: string
  ) => Promise<void>
}): React.JSX.Element | null {
  const current = questions[0]
  const toolCallId = current?.part.toolCallId ?? ''
  const [answer, setAnswer] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    setAnswer('')
    setSubmitting(false)
  }, [toolCallId])

  if (!current) return null
  const { part, runId, origin } = current
  const question = part.awaitingQuestion
  if (!question) return null
  const allowOther = question.allowOther !== false

  const submit = async (value: string): Promise<void> => {
    const text = value.trim()
    if (!text || submitting) return
    setSubmitting(true)
    try {
      await onAnswer(part, text, runId)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section
      className="approval-dock question-dock"
      aria-label="等待用户回答"
      aria-live="polite"
    >
      <div className="approval-dock-head">
        <span className="approval-dock-icon">
          <MessageSquare size={16} />
        </span>
        <div className="approval-dock-copy">
          <span className="approval-dock-eyebrow">
            {origin === 'child' ? '子 Agent 需要你的回答' : '需要你的回答'}
          </span>
          <strong>{question.header || part.displayName}</strong>
          <span>{questions.length > 1 ? `另有 ${questions.length - 1} 个问题` : '回答后任务会继续执行'}</span>
        </div>
      </div>

      <p className="question-text">{question.question}</p>

      {question.options && question.options.length > 0 && (
        <div className="question-options">
          {question.options.map((option) => (
            <button
              key={option.label}
              type="button"
              className="question-option"
              disabled={submitting}
              onClick={() => void submit(option.label)}
            >
              <strong>{option.label}</strong>
              {option.description && <span>{option.description}</span>}
            </button>
          ))}
        </div>
      )}

      {allowOther && (
        <div className="question-input">
          <textarea
            value={answer}
            rows={2}
            disabled={submitting}
            placeholder="输入回答…（Ctrl+Enter 提交）"
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                void submit(answer)
              }
            }}
          />
          <button
            type="button"
            className="button primary small"
            disabled={!answer.trim() || submitting}
            onClick={() => void submit(answer)}
          >
            <Send size={13} />
            提交回答
          </button>
        </div>
      )}
    </section>
  )
}
