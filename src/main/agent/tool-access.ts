import type { AgentToolOption } from '@shared/contracts'
import type { ToolSpec } from '../tools/types'

export function toolAccessKey(spec: ToolSpec): string {
  return spec.accessKey ?? spec.name
}

export function isToolAllowed(spec: ToolSpec, allowedTools: string[]): boolean {
  if (allowedTools.length === 0) return false
  if (spec.source === 'mcp') {
    const key = toolAccessKey(spec)
    const parts = key.split(':')
    const serverId = parts[1]
    const wildcard = serverId ? `mcp:${serverId}:*` : null
    if (wildcard && allowedTools.includes(wildcard)) return true
  }
  const key = toolAccessKey(spec)
  return allowedTools.includes(key) || allowedTools.includes(spec.name)
}

export function toToolOption(spec: ToolSpec): AgentToolOption {
  return {
    key: toolAccessKey(spec),
    name: spec.name,
    displayName: spec.displayName,
    description: spec.description,
    source: spec.source,
    inputSchema: spec.inputSchema
  }
}
