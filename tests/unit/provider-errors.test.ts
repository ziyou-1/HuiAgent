import { APICallError, RetryError } from 'ai'
import { describe, expect, it } from 'vitest'
import { describeProviderError } from '../../src/main/providers/provider-service'

function rateLimitError(responseBody?: string): APICallError {
  return new APICallError({
    message: 'Free usage limit reached',
    url: 'http://127.0.0.1:3425/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 429,
    responseBody,
    isRetryable: true
  })
}

describe('describeProviderError', () => {
  it('keeps the upstream rate-limit reason after retries', () => {
    const error = rateLimitError(
      JSON.stringify({ error: { message: 'Free usage limit reached' } })
    )
    const wrapped = new RetryError({
      message: 'Failed after 2 attempts',
      reason: 'maxRetriesExceeded',
      errors: [error, error]
    })

    const message = describeProviderError(wrapped)

    expect(message).toContain('HTTP 429')
    expect(message).toContain('已尝试 2 次')
    expect(message).toContain('Free usage limit reached')
    expect(message).toContain('切换到其他模型')
  })

  it('falls back to a plain-text upstream error body', () => {
    const message = describeProviderError(rateLimitError('quota exhausted'))

    expect(message).toContain('quota exhausted')
    expect(message).toContain('HTTP 429')
  })
})
