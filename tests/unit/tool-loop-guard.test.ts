import { describe, expect, it } from 'vitest'
import {
  REPEATED_TOOL_CALL_LIMIT,
  REPEATED_TOOL_RESULT_LIMIT,
  ToolLoopGuard,
  isRepeatGuardedTool
} from '../../src/main/agent/tool-loop-guard'

describe('ToolLoopGuard', () => {
  it('stops after the configured number of identical calls with unchanged results', () => {
    const guard = new ToolLoopGuard()
    const outcome = {
      toolName: 'read_file',
      input: { path: 'README.md' },
      status: 'completed' as const,
      risk: 'read' as const,
      output: 'same content'
    }

    for (let index = 0; index < REPEATED_TOOL_CALL_LIMIT - 1; index += 1) {
      expect(guard.record({ ...outcome })).toBeNull()
    }
    expect(guard.record({ ...outcome })).toEqual({
      kind: 'identical-call',
      repeats: REPEATED_TOOL_CALL_LIMIT,
      toolName: 'read_file'
    })
  })

  it('treats object key order as the same input', () => {
    const guard = new ToolLoopGuard()
    for (let index = 0; index < REPEATED_TOOL_CALL_LIMIT - 1; index += 1) {
      expect(
        guard.record({
          toolName: 'run_command',
          input: { command: 'npm test', cwd: 'D:\\Project' },
          status: 'completed',
          risk: 'execute',
          output: 'passed'
        })
      ).toBeNull()
    }
    expect(
      guard.record({
        toolName: 'run_command',
        input: { cwd: 'D:\\Project', command: 'npm test' },
        status: 'completed',
        risk: 'execute',
        output: 'passed'
      })
    ).toEqual({
      kind: 'identical-call',
      repeats: REPEATED_TOOL_CALL_LIMIT,
      toolName: 'run_command'
    })
  })

  it('resets when arguments, results, or tools change', () => {
    const guard = new ToolLoopGuard()
    const base = {
      toolName: 'read_file',
      input: { path: 'README.md' },
      status: 'completed' as const,
      risk: 'read' as const,
      output: 'content'
    }

    expect(guard.record(base)).toBeNull()
    expect(guard.record({ ...base, input: { path: 'package.json' } })).toBeNull()
    expect(guard.record({ ...base, output: 'updated' })).toBeNull()
    expect(guard.record({ ...base, toolName: 'list_directory' })).toBeNull()
  })

  it('stops a crop-read cycle when the returned image bytes never change', () => {
    const guard = new ToolLoopGuard()
    const image = {
      type: 'image' as const,
      mimeType: 'image/jpeg' as const,
      data: 'identical-black-frame',
      width: 1024,
      height: 36
    }
    const crop = (index: number) =>
      guard.record({
        toolName: 'run_command',
        input: { command: `crop table${index}.png at y=${index}` },
        status: 'completed',
        risk: 'execute',
        output: `ok table${index}.png`
      })
    const read = (index: number) =>
      guard.record({
        toolName: 'read_image',
        input: { path: `table${index}.png` },
        status: 'completed',
        risk: 'read',
        output: `已读取图片：table${index}.png`,
        attachments: [image]
      })

    for (let index = 0; index < REPEATED_TOOL_RESULT_LIMIT - 1; index += 1) {
      expect(crop(index + 1)).toBeNull()
      expect(read(index + 1)).toBeNull()
    }
    expect(crop(REPEATED_TOOL_RESULT_LIMIT)).toBeNull()
    expect(read(REPEATED_TOOL_RESULT_LIMIT)).toEqual({
      kind: 'unchanged-result',
      repeats: REPEATED_TOOL_RESULT_LIMIT,
      toolName: 'read_image'
    })
  })

  it('does not treat identical text from different files as an image-result cycle', () => {
    const guard = new ToolLoopGuard()
    for (const path of ['a.txt', 'b.txt', 'c.txt']) {
      expect(
        guard.record({
          toolName: 'read_file',
          input: { path },
          status: 'completed',
          risk: 'read',
          output: ''
        })
      ).toBeNull()
    }
  })

  it('does not stop legitimate polling and observation tools', () => {
    const guard = new ToolLoopGuard()
    const outcome = {
      toolName: 'job_output',
      input: { id: 'job-1' },
      status: 'completed' as const,
      risk: 'read' as const,
      output: 'still running'
    }

    expect(isRepeatGuardedTool('job_output')).toBe(false)
    expect(guard.record(outcome)).toBeNull()
    expect(guard.record(outcome)).toBeNull()
    expect(guard.record(outcome)).toBeNull()
  })
})
