import type { ToolSpec } from '../tools/types'

const PLAN_MODE_NETWORK_READS = new Set(['web_search', 'web_fetch'])

export function isToolAllowedInPlanMode(spec: ToolSpec): boolean {
  if (spec.source === 'agent') return false
  if (spec.risk === 'read') return true
  return PLAN_MODE_NETWORK_READS.has(spec.name)
}
