import { describe, expect, it } from 'vitest'
import { formatDuration } from '../../src/shared/activity'

describe('formatDuration', () => {
  it('formats sub-minute durations', () => {
    expect(formatDuration(0)).toBe('不到 1 秒')
    expect(formatDuration(42_000)).toBe('42 秒')
  })

  it('formats minute and hour durations', () => {
    expect(formatDuration(5 * 60_000 + 10_000)).toBe('5 分钟 10 秒')
    expect(formatDuration(2 * 3_600_000 + 5 * 60_000)).toBe('2 小时 5 分钟')
  })
})
