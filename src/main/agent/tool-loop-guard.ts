import { createHash } from 'node:crypto'
import type { ToolStatus } from '@shared/contracts'

export const REPEATED_TOOL_CALL_LIMIT = 3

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
  output?: string
  error?: string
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
  return digest({
    status: outcome.status,
    output: outcome.output ?? '',
    error: outcome.error ?? ''
  })
}

export function isRepeatGuardedTool(toolName: string): boolean {
  return !REPEAT_EXEMPT_TOOLS.has(toolName)
}

export class ToolLoopGuard {
  private lastCallSignature = ''
  private lastResultSignature = ''
  private repeats = 0

  record(outcome: ToolOutcome): number {
    if (!isRepeatGuardedTool(outcome.toolName)) {
      this.reset()
      return 0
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
    return this.repeats
  }

  private reset(): void {
    this.lastCallSignature = ''
    this.lastResultSignature = ''
    this.repeats = 0
  }
}
