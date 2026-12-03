import type { ToolSource } from '@shared/contracts'

export type ToolRisk = 'read' | 'write' | 'execute' | 'network'

export interface ToolSpec {
  name: string
  displayName: string
  description: string
  source: ToolSource
  risk: ToolRisk
  inputSchema: Record<string, unknown>
  execute(input: unknown): Promise<string>
}
