import { randomUUID } from 'node:crypto'

interface PendingApproval {
  runId: string
  toolCallId: string
  resolve: (allowed: boolean) => void
  timer: NodeJS.Timeout
  signal?: AbortSignal
  abortListener?: () => void
}

const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000

export class ApprovalManager {
  private readonly pending = new Map<string, PendingApproval>()

  request(
    runId: string,
    toolCallId: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false)
    const key = `${runId}:${toolCallId}`
    return new Promise((resolve) => {
      const finish = (allowed: boolean): void => {
        const current = this.pending.get(key)
        if (!current) return
        clearTimeout(current.timer)
        if (current.signal && current.abortListener) {
          current.signal.removeEventListener('abort', current.abortListener)
        }
        this.pending.delete(key)
        resolve(allowed)
      }

      const timer = setTimeout(() => finish(false), APPROVAL_TIMEOUT_MS)
      const abortListener = (): void => finish(false)
      signal?.addEventListener('abort', abortListener, { once: true })
      this.pending.set(key, {
        runId,
        toolCallId,
        resolve: finish,
        timer,
        signal,
        abortListener
      })
    })
  }

  resolve(runId: string, toolCallId: string, decision: 'allow' | 'deny'): void {
    const key = `${runId}:${toolCallId}`
    const approval = this.pending.get(key)
    if (!approval) throw new Error('审批请求已失效，请重新发起对话')
    approval.resolve(decision === 'allow')
  }

  cancelRun(runId: string): void {
    for (const [key, approval] of this.pending) {
      if (approval.runId === runId) {
        approval.resolve(false)
        this.pending.delete(key)
      }
    }
  }
}

export function createApprovalId(): string {
  return randomUUID()
}
