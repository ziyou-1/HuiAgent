/**
 * Some OpenAI-compatible models occasionally return tool arguments as a
 * JSON-encoded string instead of an object. Normalize that shape before the
 * tool layer validates or executes it.
 */
export function normalizeToolInput(input: unknown): unknown {
  let value = input
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (typeof value !== 'string') return value
    const trimmed = value.trim()
    if (!trimmed) return value
    if (
      !trimmed.startsWith('{') &&
      !trimmed.startsWith('[') &&
      !trimmed.startsWith('"')
    ) {
      return value
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (parsed && typeof parsed === 'object') return parsed
      if (typeof parsed === 'string') {
        const nested = parsed.trim()
        if (nested.startsWith('{') || nested.startsWith('[')) {
          value = parsed
          continue
        }
      }
      return value
    } catch {
      // Keep the original string so the caller can report an actionable error.
      return value
    }
  }
  return value
}

export function toolInputProblem(input: unknown): string | null {
  if (input && typeof input === 'object' && !Array.isArray(input)) return null
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      return '工具参数 JSON 不完整或无法解析。通常表示单次输出过长被截断；请改用 apply_patch 分成多个小补丁完成。'
    }
  }
  return '工具参数必须是对象。'
}
