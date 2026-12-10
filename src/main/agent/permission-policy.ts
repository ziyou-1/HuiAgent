import type { PermissionMode } from '@shared/contracts'
import type { ToolSpec } from '../tools/types'
import { isDestructiveCommand } from './command-guard'

export type ComputerApprovalRisk = 'safe' | 'submit' | 'unknown' | null

export async function toolNeedsApproval(
  spec: ToolSpec,
  mode: PermissionMode,
  input: unknown,
  computerRisk: ComputerApprovalRisk = null
): Promise<boolean> {
  if (spec.name === 'run_command') {
    const args = input as Record<string, unknown> | null
    const command =
      args && typeof args.command === 'string' ? args.command : ''
    if (isDestructiveCommand(command)) return true
  }

  if (mode === 'full') return false

  if (spec.name === 'computer_act') {
    return mode === 'ask' || computerRisk !== 'safe'
  }

  const dynamic =
    spec.approval === 'dynamic'
      ? await (spec.requiresApproval?.(input) ?? true)
      : false
  if (dynamic) return true
  if (spec.approval === 'never') return false
  if (spec.approval === 'always') return true
  return mode === 'ask' && spec.risk !== 'read'
}
