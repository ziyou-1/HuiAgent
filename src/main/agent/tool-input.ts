/**
 * Some OpenAI-compatible models occasionally return tool arguments as a
 * JSON-encoded string instead of an object. Normalize that shape before the
 * tool layer validates or executes it.
 */
export function normalizeToolInput(input: unknown): unknown {
  if (typeof input !== 'string') return input
  const trimmed = input.trim()
  if (!trimmed) return input
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return input
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object') return parsed
  } catch {
    // Keep the original string so the tool returns its normal validation error.
  }
  return input
}
