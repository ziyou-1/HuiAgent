import { createHash } from 'node:crypto'
import type { ToolAttachment, ToolStatus } from '@shared/contracts'

export const REPEATED_TOOL_CALL_LIMIT = 50
export const REPEATED_TOOL_RESULT_LIMIT = 50

const REPEAT_EXEMPT_TOOLS = new Set([
  'browser_console',
  'browser_network',
  'browser_screenshot',
  'browser_snapshot',
  'browser_tabs',
  'computer_observe',
  'cut_list_assets',
  'cut_list_jobs',
  'cut_list_voices',
  'cut_list_workflows',
  'cut_query_job',
  'cut_service_status',
  'job_list',
  'job_output',
  'terminal_list',
  'terminal_read',
  'trendlume_get_job',
  'trendlume_get_task',
  'trendlume_list_projects',
  'trendlume_status'
])

interface ToolOutcome {
  toolName: string
  input: unknown
  status: ToolStatus
  risk?: 'read' | 'write' | 'execute' | 'network'
  output?: string
  error?: string
  attachments?: ToolAttachment[]
}

export interface ToolLoopDetection {
  kind: 'identical-call' | 'unchanged-result'
  repeats: number
  toolName: string
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableValue(item)])
  )
}

function digest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stableValue(value)) ?? String(value))
    .digest('hex')
}

export function toolCallSignature(toolName: string, input: unknown): string {
  return digest({ toolName, input })
}

export function toolResultSignature(outcome: ToolOutcome): string {
  const attachmentSignatures = (outcome.attachments ?? []).map((attachment) => ({
    type: attachment.type,
    mimeType: attachment.mimeType,
    width: attachment.width,
    height: attachment.height,
    data: digest(attachment.data)
  }))
  return digest({
    status: outcome.status,
    // A changing output path does not mean the tool produced new information.
    // For image-like results, use the returned payload as the primary identity.
    output: attachmentSignatures.length > 0 ? '' : outcome.output ?? '',
    error: attachmentSignatures.length > 0 ? '' : outcome.error ?? '',
    attachments: attachmentSignatures
  })
}

export function isRepeatGuardedTool(toolName: string): boolean {
  return !REPEAT_EXEMPT_TOOLS.has(toolName)
}

export class ToolLoopGuard {
  private lastCallSignature = ''
  private lastResultSignature = ''
  private repeats = 0
  private readonly unchangedResults = new Map<
    string,
    { signature: string; repeats: number }
  >()

  record(outcome: ToolOutcome): ToolLoopDetection | null {
    if (!isRepeatGuardedTool(outcome.toolName)) {
      this.reset()
      return null
    }
    const callSignature = toolCallSignature(outcome.toolName, outcome.input)
    const resultSignature = toolResultSignature(outcome)
    if (
      callSignature === this.lastCallSignature &&
      resultSignature === this.lastResultSignature
    ) {
      this.repeats += 1
    } else {
      this.lastCallSignature = callSignature
      this.lastResultSignature = resultSignature
      this.repeats = 1
    }
    if (this.repeats >= REPEATED_TOOL_CALL_LIMIT) {
      return {
        kind: 'identical-call',
        repeats: this.repeats,
        toolName: outcome.toolName
      }
    }

    if ((outcome.attachments?.length ?? 0) === 0) {
      this.unchangedResults.delete(outcome.toolName)
      return null
    }

    const previous = this.unchangedResults.get(outcome.toolName)
    const resultRepeats =
      previous?.signature === resultSignature ? previous.repeats + 1 : 1
    this.unchangedResults.set(outcome.toolName, {
      signature: resultSignature,
      repeats: resultRepeats
    })
    if (resultRepeats >= REPEATED_TOOL_RESULT_LIMIT) {
      return {
        kind: 'unchanged-result',
        repeats: resultRepeats,
        toolName: outcome.toolName
      }
    }
    return null
  }

  private reset(): void {
    this.lastCallSignature = ''
    this.lastResultSignature = ''
    this.repeats = 0
  }
}
