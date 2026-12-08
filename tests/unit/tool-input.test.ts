import { describe, expect, it } from 'vitest'
import {
  normalizeToolInput,
  toolInputProblem
} from '../../src/main/agent/tool-input'

describe('normalizeToolInput', () => {
  it('parses JSON objects emitted as strings', () => {
    expect(normalizeToolInput('{"kind":"video","pageSize":30}')).toEqual({
      kind: 'video',
      pageSize: 30
    })
    expect(
      normalizeToolInput('"{\\"kind\\":\\"video\\",\\"pageSize\\":30}"')
    ).toEqual({
      kind: 'video',
      pageSize: 30
    })
  })

  it('leaves real objects and invalid strings unchanged', () => {
    const input = { kind: 'video' }
    expect(normalizeToolInput(input)).toBe(input)
    expect(normalizeToolInput('{"kind"')).toBe('{"kind"')
    expect(normalizeToolInput('plain text')).toBe('plain text')
  })

  it('reports truncated tool JSON as a recoverable error', () => {
    expect(toolInputProblem({ kind: 'video' })).toBeNull()
    expect(toolInputProblem('{"kind"')).toContain('apply_patch')
    expect(toolInputProblem(['video'])).toBe('工具参数必须是对象。')
  })
})
