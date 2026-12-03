import type { ToolAttachment } from '@shared/contracts'

export class ToolExecutionError extends Error {
  constructor(
    message: string,
    readonly attachments?: ToolAttachment[]
  ) {
    super(message)
    this.name = 'ToolExecutionError'
  }
}
