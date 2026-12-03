import { describe, expect, it } from 'vitest'
import { normalizeExternalUrl } from '../../src/main/security/external-link'

describe('external links', () => {
  it('accepts HTTP and HTTPS links', () => {
    expect(normalizeExternalUrl('https://example.com/docs?q=1')).toBe(
      'https://example.com/docs?q=1'
    )
    expect(normalizeExternalUrl(' http://example.com ')).toBe(
      'http://example.com/'
    )
  })

  it('rejects non-web and malformed links', () => {
    expect(() => normalizeExternalUrl('')).toThrow('链接不能为空')
    expect(() => normalizeExternalUrl('not a link')).toThrow('链接格式无效')
    expect(() => normalizeExternalUrl('javascript:alert(1)')).toThrow(
      '仅支持在浏览器中打开'
    )
    expect(() => normalizeExternalUrl('file:///C:/secret.txt')).toThrow(
      '仅支持在浏览器中打开'
    )
  })
})
