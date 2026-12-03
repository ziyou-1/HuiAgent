import { describe, expect, it } from 'vitest'
import {
  REPEATED_TOOL_CALL_LIMIT,
  ToolLoopGuard,
  isRepeatGuardedTool
} from '../../src/main/agent/tool-loop-guard'

describe('ToolLoopGuard', () => {
  it('stops after three identical calls with unchanged results', () => {
    const guard = new ToolLoopGuard()
    const outcome = {
      toolName: 'read_file',
      input: { path: 'README.md' },
      status: 'completed' as const,
      output: 'same content'
    }

    expect(guard.record(outcome)).toBe(1)
    expect(guard.record({ ...outcome })).toBe(2)
    expect(guard.record({ ...outcome })).toBe(REPEATED_TOOL_CALL_LIMIT)
  })

  it('treats object key order as the same input', () => {
    const guard = new ToolLoopGuard()
    expect(
      guard.record({
        toolName: 'run_command',
        input: { command: 'npm test', cwd: 'D:\\Project' },
        status: 'completed',
        output: 'passed'
      })
    ).toBe(1)
    expect(
      guard.record({
        toolName: 'run_command',
        input: { cwd: 'D:\\Project', command: 'npm test' },
        status: 'completed',
        output: 'passed'
      })
    ).toBe(2)
  })

  it('resets when arguments, results, or tools change', () => {
    const guard = new ToolLoopGuard()
    const base = {
      toolName: 'read_file',
      input: { path: 'README.md' },
      status: 'completed' as const,
      output: 'content'
    }

    expect(guard.record(base)).toBe(1)
    expect(guard.record({ ...base, input: { path: 'package.json' } })).toBe(1)
    expect(guard.record({ ...base, output: 'updated' })).toBe(1)
    expect(guard.record({ ...base, toolName: 'list_directory' })).toBe(1)
  })

  it('does not stop legitimate polling and observation tools', () => {
    const guard = new ToolLoopGuard()
    const outcome = {
      toolName: 'job_output',
      input: { id: 'job-1' },
      status: 'completed' as const,
      output: 'still running'
    }

    expect(isRepeatGuardedTool('job_output')).toBe(false)
    expect(guard.record(outcome)).toBe(0)
    expect(guard.record(outcome)).toBe(0)
    expect(guard.record(outcome)).toBe(0)
  })
})
