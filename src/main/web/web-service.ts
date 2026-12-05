import * as cheerio from 'cheerio'
import type {
  SearchSettings,
  SearchSettingsDraft,
  WebSearchProvider,
  WebSearchResult
} from '@shared/contracts'
import type { HuiDatabase } from '../db/database'
import type { SecretStore } from '../security/secret-store'
import type { ToolSpec } from '../tools/types'
import {
  fetchNetworkResource,
  readFetchBodyLimited,
  type NetworkResponse
} from './safe-fetch'

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 25_000

function objectInput(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function stringInput(
  input: Record<string, unknown>,
  key: string,
  fallback = ''
): string {
  return typeof input[key] === 'string' ? input[key] : fallback
}

function htmlToText(html: string): string {
  const $ = cheerio.load(html)
  $('script,style,noscript,svg,canvas,iframe').remove()
  const text = $('body').text() || $.root().text()
  return text.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function decodeResponseText(buffer: Buffer, contentType: string): string {
  const headerCharset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(
    contentType
  )?.[1]
  const metaCharset = headerCharset
    ? undefined
    : /<meta[^>]+charset\s*=\s*["']?([^"'\s/>;]+)/i.exec(
        buffer.subarray(0, 8_192).toString('latin1')
      )?.[1]
  const charset = headerCharset || metaCharset || 'utf-8'
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buffer)
  } catch {
    return buffer.toString('utf8')
  }
}

function decodeDuckDuckGoUrl(raw: string): string {
  try {
    const url = new URL(raw, 'https://duckduckgo.com')
    return url.searchParams.get('uddg') ?? url.toString()
  } catch {
    return raw
  }
}

export class WebService {
  constructor(
    private readonly db: HuiDatabase,
    private readonly secrets: SecretStore
  ) {}

  getSettings(): SearchSettings {
    const allowed: WebSearchProvider[] = [
      'duckduckgo',
      'searxng',
      'brave',
      'tavily'
    ]
    const configured = this.db.getSetting('web.searchProvider') as WebSearchProvider | null
    return {
      provider: configured && allowed.includes(configured) ? configured : 'duckduckgo',
      searxngUrl: this.db.getSetting('web.searxngUrl') ?? '',
      hasBraveKey: Boolean(this.db.getSetting('web.braveKeyEncrypted')),
      hasTavilyKey: Boolean(this.db.getSetting('web.tavilyKeyEncrypted')),
      allowPrivateNetwork: this.db.getSetting('web.allowPrivateNetwork') === 'true'
    }
  }

  saveSettings(draft: SearchSettingsDraft): SearchSettings {
    const providers: WebSearchProvider[] = [
      'duckduckgo',
      'searxng',
      'brave',
      'tavily'
    ]
    if (!providers.includes(draft.provider)) throw new Error('未知搜索供应商')
    const searxng = draft.searxngUrl.trim()
    if (draft.provider === 'searxng') {
      const url = new URL(searxng)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('SearXNG 地址只支持 http 或 https')
      }
    }
    this.db.setSetting('web.searchProvider', draft.provider)
    this.db.setSetting('web.searxngUrl', searxng)
    if (draft.braveApiKey?.trim()) {
      this.db.setSetting(
        'web.braveKeyEncrypted',
        this.secrets.encrypt(draft.braveApiKey.trim())
      )
    }
    if (draft.tavilyApiKey?.trim()) {
      this.db.setSetting(
        'web.tavilyKeyEncrypted',
        this.secrets.encrypt(draft.tavilyApiKey.trim())
      )
    }
    this.db.setSetting(
      'web.allowPrivateNetwork',
      draft.allowPrivateNetwork ? 'true' : 'false'
    )
    return this.getSettings()
  }

  async search(
    query: string,
    maxResults = 8,
    provider?: WebSearchProvider,
    signal?: AbortSignal
  ): Promise<WebSearchResult[]> {
    const selected = provider ?? this.getSettings().provider
    const count = Math.max(1, Math.min(10, maxResults))
    if (selected === 'duckduckgo') {
      return this.searchDuckDuckGo(query, count, signal)
    }
    if (selected === 'searxng') return this.searchSearxng(query, count, signal)
    if (selected === 'brave') return this.searchBrave(query, count, signal)
    return this.searchTavily(query, count, signal)
  }

  async fetchPage(
    rawUrl: string,
    maxChars = 20_000,
    signal?: AbortSignal
  ): Promise<{ url: string; title: string; text: string; contentType: string }> {
    const response = await this.safeFetch(rawUrl, signal)
    const contentType = response.contentType || 'application/octet-stream'
    const raw = decodeResponseText(response.body, contentType)
    const isHtml = contentType.includes('html') || /<html[\s>]/i.test(raw)
    const title = isHtml ? cheerio.load(raw)('title').text().trim() : ''
    const text = (isHtml ? htmlToText(raw) : raw).slice(
      0,
      Math.max(1_000, Math.min(50_000, maxChars))
    )
    const finalUrl = response.url || rawUrl
    return { url: finalUrl, title, text, contentType }
  }

  getTools(): ToolSpec[] {
    return [
      {
        name: 'web_search',
        accessKey: 'web:search',
        displayName: '搜索网页',
        description: '使用已配置的搜索供应商检索公开网页，返回标题、链接和摘要。',
        source: 'web',
        risk: 'network',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词' },
            maxResults: {
              type: 'integer',
              minimum: 1,
              maximum: 10,
              description: '结果数量，默认 8'
            }
          },
          required: ['query'],
          additionalProperties: false
        },
        describeInput: (input) =>
          `搜索：${stringInput(objectInput(input), 'query').slice(0, 240)}`,
        execute: async (input, context) => {
          const value = objectInput(input)
          const query = stringInput(value, 'query').trim()
          if (!query) throw new Error('缺少搜索关键词')
          const results = await this.search(
            query,
            Number(value.maxResults ?? 8),
            undefined,
            context?.signal
          )
          return JSON.stringify(
            {
              provider: this.getSettings().provider,
              query,
              results
            },
            null,
            2
          )
        }
      },
      {
        name: 'web_fetch',
        accessKey: 'web:fetch',
        displayName: '抓取网页',
        description:
          '抓取 http/https 页面并转换为可读文本。默认拦截本机与私有网络地址。',
        source: 'web',
        risk: 'network',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '完整网页 URL' },
            maxChars: {
              type: 'integer',
              minimum: 1000,
              maximum: 50000,
              description: '最多返回的字符数'
            }
          },
          required: ['url'],
          additionalProperties: false
        },
        describeInput: (input) =>
          `抓取：${stringInput(objectInput(input), 'url').slice(0, 300)}`,
        execute: async (input, context) => {
          const value = objectInput(input)
          const url = stringInput(value, 'url').trim()
          if (!url) throw new Error('缺少 URL')
          const page = await this.fetchPage(
            url,
            Number(value.maxChars ?? 20_000),
            context?.signal
          )
          return [
            `URL: ${page.url}`,
            page.title ? `标题: ${page.title}` : '',
            `类型: ${page.contentType}`,
            '',
            page.text
          ]
            .filter(Boolean)
            .join('\n')
        }
      }
    ]
  }

  private async safeFetch(
    rawUrl: string,
    signal?: AbortSignal
  ): Promise<NetworkResponse> {
    const response = await fetchNetworkResource(rawUrl, {
      allowPrivateNetwork: this.getSettings().allowPrivateNetwork,
      maxBytes: MAX_RESPONSE_BYTES,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxRedirects: 5,
      tooLargeMessage: '网页超过 2 MiB，已拒绝',
      headers: {
        'user-agent': 'HuiAgent/0.1.0 (+https://github.com/ziyou-1/HuiAgent)'
      },
      signal
    })
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`网页请求失败：HTTP ${response.status}`)
    }
    return response
  }

  private async searchDuckDuckGo(
    query: string,
    count: number,
    signal?: AbortSignal
  ): Promise<WebSearchResult[]> {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
    const response = await this.safeFetch(url, signal)
    const html = decodeResponseText(response.body, response.contentType)
    const $ = cheerio.load(html)
    const results: WebSearchResult[] = []
    $('.result').each((_index, element) => {
      if (results.length >= count) return false
      const link = $(element).find('.result__a').first()
      const title = link.text().trim()
      const href = decodeDuckDuckGoUrl(link.attr('href') ?? '')
      const snippet = $(element).find('.result__snippet').text().trim()
      if (title && href) results.push({ title, url: href, snippet })
      return undefined
    })
    if (results.length === 0) {
      throw new Error('DuckDuckGo 没有返回可解析的搜索结果，可改用 SearXNG 或 API 供应商')
    }
    return results
  }

  private async searchSearxng(
    query: string,
    count: number,
    signal?: AbortSignal
  ): Promise<WebSearchResult[]> {
    const base = this.getSettings().searxngUrl.replace(/\/+$/, '')
    if (!base) throw new Error('请先配置 SearXNG 地址')
    const response = await this.safeFetch(
      `${base}/search?format=json&q=${encodeURIComponent(query)}`,
      signal
    )
    const payload = JSON.parse(
      decodeResponseText(response.body, response.contentType)
    ) as {
      results?: Array<Record<string, unknown>>
    }
    return (payload.results ?? []).slice(0, count).map((item) => ({
      title: String(item.title ?? ''),
      url: String(item.url ?? ''),
      snippet: String(item.content ?? '')
    }))
  }

  private async searchBrave(
    query: string,
    count: number,
    signal?: AbortSignal
  ): Promise<WebSearchResult[]> {
    const key = this.getSecret('web.braveKeyEncrypted')
    if (!key) throw new Error('请先配置 Brave Search API Key')
    const response = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`,
      {
        headers: {
          accept: 'application/json',
          'x-subscription-token': key,
          'user-agent': 'HuiAgent/0.1.0'
        },
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
          : AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      }
    )
    if (!response.ok) throw new Error(`Brave 搜索失败：HTTP ${response.status}`)
    const payload = JSON.parse(
      (await readFetchBodyLimited(response, MAX_RESPONSE_BYTES, '搜索响应超过 2 MiB')).toString(
        'utf8'
      )
    ) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> }
    }
    return (payload.web?.results ?? []).slice(0, count).map((item) => ({
      title: item.title ?? '',
      url: item.url ?? '',
      snippet: item.description ?? ''
    }))
  }

  private async searchTavily(
    query: string,
    count: number,
    signal?: AbortSignal
  ): Promise<WebSearchResult[]> {
    const key = this.getSecret('web.tavilyKeyEncrypted')
    if (!key) throw new Error('请先配置 Tavily API Key')
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: key,
        query,
        max_results: count,
        search_depth: 'basic'
      }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        : AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(`Tavily 搜索失败：HTTP ${response.status}`)
    const payload = JSON.parse(
      (await readFetchBodyLimited(response, MAX_RESPONSE_BYTES, '搜索响应超过 2 MiB')).toString(
        'utf8'
      )
    ) as {
      results?: Array<{ title?: string; url?: string; content?: string }>
    }
    return (payload.results ?? []).slice(0, count).map((item) => ({
      title: item.title ?? '',
      url: item.url ?? '',
      snippet: item.content ?? ''
    }))
  }

  private getSecret(key: string): string {
    const encrypted = this.db.getSetting(key)
    return encrypted ? this.secrets.decrypt(encrypted) : ''
  }
}
