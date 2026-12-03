export function normalizeExternalUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('链接不能为空')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('链接格式无效')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅支持在浏览器中打开 http 或 https 链接')
  }
  return url.toString()
}
