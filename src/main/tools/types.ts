import type {
  ComputerTarget,
  DelegationRef,
  PermissionMode,
  ToolAttachment,
  ToolSource,
  VideoJobView
} from '@shared/contracts'

export type ToolRisk = 'read' | 'write' | 'execute' | 'network'

export interface ToolExecutionResult {
  output: string
  attachments?: ToolAttachment[]
  summary?: string
  target?: ComputerTarget
  videoJob?: VideoJobView
}

export interface ToolExecutionContext {
  signal?: AbortSignal
  toolCallId?: string
  permissionMode?: PermissionMode
  approved?: boolean
  onDelegation?: (delegation: DelegationRef) => void
}

export interface ToolSpec {
  name: string
  accessKey?: string
  displayName: string
  description: string
  source: ToolSource
  risk: ToolRisk
  approval: 'never' | 'always' | 'dynamic'
  target?: ComputerTarget
  inputSchema: Record<string, unknown>
  describeInput?: (input: unknown) => string
  requiresApproval?: (input: unknown) => boolean | Promise<boolean>
  execute(input: unknown, context?: ToolExecutionContext): Promise<string | ToolExecutionResult>
}
