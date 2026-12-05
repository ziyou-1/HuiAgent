import type { UserQuestion } from '@shared/contracts'

const QUESTION_TIMEOUT_MS = 10 * 60 * 1000

interface PendingQuestion {
  runId: string
  toolCallId: string
  question: UserQuestion
  resolve: (answer: string | null) => void
  timer: NodeJS.Timeout
  signal?: AbortSignal
  abortListener?: () => void
}

export class QuestionManager {
  private readonly pending = new Map<string, PendingQuestion>()

  request(
    runId: string,
    toolCallId: string,
    question: UserQuestion,
    signal?: AbortSignal
  ): Promise<string | null> {
    if (signal?.aborted) return Promise.resolve(null)
    const key = `${runId}:${toolCallId}`
    return new Promise((resolve) => {
      const finish = (answer: string | null): void => {
        const current = this.pending.get(key)
        if (!current) return
        clearTimeout(current.timer)
        if (current.signal && current.abortListener) {
          current.signal.removeEventListener('abort', current.abortListener)
        }
        this.pending.delete(key)
        resolve(answer)
      }

      const timer = setTimeout(() => finish(null), QUESTION_TIMEOUT_MS)
      const abortListener = (): void => finish(null)
      signal?.addEventListener('abort', abortListener, { once: true })
      this.pending.set(key, {
        runId,
        toolCallId,
        question,
        resolve: finish,
        timer,
        signal,
        abortListener
      })
    })
  }

  resolve(runId: string, toolCallId: string, answer: string): void {
    const key = `${runId}:${toolCallId}`
    const question = this.pending.get(key)
    if (!question) throw new Error('问题已失效，请重新发起对话')
    const text = answer.trim()
    if (!text) throw new Error('回答不能为空')
    if (text.length > 4_000) throw new Error('回答不能超过 4000 字符')
    question.resolve(text)
  }

  cancelRun(runId: string): void {
    for (const [key, question] of this.pending) {
      if (question.runId === runId) {
        question.resolve(null)
        this.pending.delete(key)
      }
    }
  }
}
