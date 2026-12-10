import { describe, expect, it } from 'vitest'
import type { PermissionMode } from '../../src/shared/contracts'
import {
  toolNeedsApproval,
  type ComputerApprovalRisk
} from '../../src/main/agent/permission-policy'
import {
  findDestructiveCommands,
  isDestructiveCommand
} from '../../src/main/agent/command-guard'
import type { ToolSpec } from '../../src/main/tools/types'

function tool(
  name: string,
  overrides: Partial<ToolSpec> = {}
): ToolSpec {
  return {
    name,
    displayName: name,
    description: name,
    source: 'local',
    risk: 'read',
    approval: 'never',
    inputSchema: {},
    execute: async () => '',
    ...overrides
  }
}

describe('toolNeedsApproval', () => {
  const modes: PermissionMode[] = ['ask', 'auto', 'full']

  it('applies the local workspace matrix', async () => {
    const insideRead = tool('read_file', {
      approval: 'dynamic',
      requiresApproval: () => false
    })
    const insideWrite = tool('write_file', {
      risk: 'write',
      approval: 'dynamic',
      requiresApproval: () => false
    })
    const externalRead = tool('read_file', {
      approval: 'dynamic',
      requiresApproval: () => true
    })
    const externalWrite = tool('write_file', {
      risk: 'write',
      approval: 'dynamic',
      requiresApproval: () => true
    })

    expect(
      await Promise.all(
        modes.map((mode) => toolNeedsApproval(insideRead, mode, { path: 'a.ts' }))
      )
    ).toEqual([false, false, false])
    expect(
      await Promise.all(
        modes.map((mode) => toolNeedsApproval(insideWrite, mode, { path: 'a.ts' }))
      )
    ).toEqual([true, false, false])
    expect(
      await Promise.all(
        modes.map((mode) => toolNeedsApproval(externalRead, mode, { path: 'C:\\a.ts' }))
      )
    ).toEqual([true, true, false])
    expect(
      await Promise.all(
        modes.map((mode) => toolNeedsApproval(externalWrite, mode, { path: 'C:\\a.ts' }))
      )
    ).toEqual([true, true, false])
  })

  it('keeps commands, memory writes, MCP and plugin tools approved in ask and auto', async () => {
    const command = tool('run_command', { risk: 'execute', approval: 'always' })
    const memorySave = tool('memory_save', {
      source: 'memory',
      risk: 'write',
      approval: 'always'
    })
    const mcp = tool('mcp_search', {
      source: 'mcp',
      risk: 'network',
      approval: 'always'
    })
    const plugin = tool('plugin_task', {
      source: 'plugin',
      risk: 'execute',
      approval: 'always'
    })
    const memorySearch = tool('memory_search', {
      source: 'memory',
      approval: 'never'
    })

    for (const spec of [command, memorySave, mcp, plugin]) {
      expect(await toolNeedsApproval(spec, 'ask', {})).toBe(true)
      expect(await toolNeedsApproval(spec, 'auto', {})).toBe(true)
      expect(await toolNeedsApproval(spec, 'full', {})).toBe(false)
    }
    expect(await toolNeedsApproval(memorySearch, 'ask', {})).toBe(false)
    expect(await toolNeedsApproval(memorySearch, 'auto', {})).toBe(false)
    expect(await toolNeedsApproval(memorySearch, 'full', {})).toBe(false)
  })

  it('applies computer action risk in auto while ask always confirms actions', async () => {
    const computer = tool('computer_act', {
      source: 'computer',
      risk: 'execute',
      approval: 'dynamic'
    })
    const risks: ComputerApprovalRisk[] = ['safe', 'submit', 'unknown', null]
    const results: Record<PermissionMode, boolean[]> = {
      ask: [],
      auto: [],
      full: []
    }

    for (const mode of modes) {
      for (const risk of risks) {
        results[mode].push(await toolNeedsApproval(computer, mode, {}, risk))
      }
    }

    expect(results.ask).toEqual([true, true, true, true])
    expect(results.auto).toEqual([false, true, true, true])
    expect(results.full).toEqual([false, false, false, false])
  })

  it('flags destructive commands for approval in every permission mode', async () => {
    const command = tool('run_command', { risk: 'execute', approval: 'always' })
    const destructive = [
      'Remove-Item -Recurse -Force C:\\important',
      'git reset --hard HEAD~1',
      'git push origin main --force',
      'format D:',
      'shutdown /s /t 0',
      'docker system prune -af',
      'npm publish'
    ]
    for (const text of destructive) {
      expect(isDestructiveCommand(text)).toBe(true)
      for (const mode of modes) {
        expect(await toolNeedsApproval(command, mode, { command: text })).toBe(true)
      }
    }
  })

  it('leaves benign commands subject to the normal approval matrix', async () => {
    const command = tool('run_command', { risk: 'execute', approval: 'always' })
    const benign = ['Get-ChildItem', 'npm test', 'git status', 'echo hello']
    for (const text of benign) {
      expect(isDestructiveCommand(text)).toBe(false)
      expect(await toolNeedsApproval(command, 'ask', { command: text })).toBe(true)
      expect(await toolNeedsApproval(command, 'auto', { command: text })).toBe(true)
      expect(await toolNeedsApproval(command, 'full', { command: text })).toBe(false)
    }
  })

  it('reports which destructive patterns matched', () => {
    const findings = findDestructiveCommands('Remove-Item -Recurse C:\\x; git reset --hard')
    const patterns = findings.map((finding) => finding.pattern)
    expect(patterns).toContain('remove-item')
    expect(patterns).toContain('git-reset-hard')
  })
})
