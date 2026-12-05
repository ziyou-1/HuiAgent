import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders
} from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import type { Readable } from 'node:stream'
import {
  createBrotliDecompress,
  createGunzip,
  createInflate
} from 'node:zlib'
import {
  parseNetworkUrl,
  resolvePublicAddresses,
  type ResolvedAddress
} from './url-policy'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export interface FetchNetworkOptions {
  allowPrivateNetwork: boolean
  maxBytes: number
  timeoutMs?: number
  maxRedirects?: number
  headers?: OutgoingHttpHeaders
  signal?: AbortSignal
  tooLargeMessage?: string
}

export interface NetworkResponse {
  url: string
  status: number
  headers: IncomingHttpHeaders
  body: Buffer
  contentType: string
}

function pinnedLookup(addresses: ResolvedAddress[]): LookupFunction {
  const first = addresses[0]
  if (!first) throw new Error('没有可用的目标地址')
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, addresses)
      return
    }
    callback(null, first.address, first.family)
  }
}

function headerText(
  headers: IncomingHttpHeaders,
  name: string
): string {
  const value = headers[name]
  return Array.isArray(value) ? value.join(', ') : value ?? ''
}

async function requestOnce(
  url: URL,
  options: FetchNetworkOptions,
  addresses: ResolvedAddress[]
): Promise<NetworkResponse> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 25_000)
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest

  return new Promise<NetworkResponse>((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, response?: NetworkResponse): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else if (response) resolve(response)
    }
    const onAbort = (): void => {
      const reason = signal.reason
      requestObject.destroy(
        reason instanceof Error ? reason : new DOMException('Aborted', 'AbortError')
      )
    }

    const requestObject = request(
      {
        protocol: url.protocol,
        hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          'accept-encoding': 'identity',
          ...options.headers
        },
        lookup: pinnedLookup(addresses),
        servername: isIP(hostname) ? undefined : hostname,
        agent: false
      },
      (response) => {
        const status = response.statusCode ?? 0
        const headers = response.headers
        if (REDIRECT_STATUSES.has(status)) {
          response.resume()
          finish(undefined, {
            url: url.toString(),
            status,
            headers,
            body: Buffer.alloc(0),
            contentType: headerText(headers, 'content-type')
          })
          return
        }

        const declaredLength = Number(headerText(headers, 'content-length') ?? 0)
        if (declaredLength > options.maxBytes) {
          response.destroy()
          finish(
            new Error(
              options.tooLargeMessage ??
                `响应超过 ${Math.floor(options.maxBytes / 1024)} KiB 上限`
            )
          )
          return
        }
        const encoding = headerText(headers, 'content-encoding')
          .split(',')[0]
          ?.trim()
          .toLowerCase()
        let source: Readable = response
        if (encoding === 'gzip' || encoding === 'x-gzip') {
          source = response.pipe(createGunzip())
        } else if (encoding === 'deflate') {
          source = response.pipe(createInflate())
        } else if (encoding === 'br') {
          source = response.pipe(createBrotliDecompress())
        } else if (encoding && encoding !== 'identity') {
          response.destroy()
          finish(new Error(`不支持的响应压缩格式：${encoding}`))
          return
        }

        const chunks: Buffer[] = []
        let total = 0
        source.on('data', (chunk: Buffer) => {
          total += chunk.length
          if (total > options.maxBytes) {
            source.destroy()
            response.destroy()
            finish(
              new Error(
                options.tooLargeMessage ??
                  `响应超过 ${Math.floor(options.maxBytes / 1024)} KiB 上限`
              )
            )
            return
          }
          chunks.push(chunk)
        })
        source.on('end', () => {
          finish(undefined, {
            url: url.toString(),
            status,
            headers,
            body: Buffer.concat(chunks, total),
            contentType: headerText(headers, 'content-type')
          })
        })
        source.on('error', (error) => finish(error))
        response.on('error', (error) => finish(error))
      }
    )

    signal.addEventListener('abort', onAbort, { once: true })
    requestObject.on('error', (error) => {
      if (options.signal?.aborted) {
        finish(new DOMException('Aborted', 'AbortError'))
      } else if (timeout.aborted) {
        finish(new Error('网络请求超时'))
      } else {
        finish(error)
      }
    })
    requestObject.end()
  })
}

export async function fetchNetworkResource(
  rawUrl: string,
  options: FetchNetworkOptions
): Promise<NetworkResponse> {
  const maxRedirects = options.maxRedirects ?? 5
  let current = parseNetworkUrl(rawUrl)
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const addresses = await resolvePublicAddresses(
      current,
      options.allowPrivateNetwork
    )
    const response = await requestOnce(current, options, addresses)
    if (!REDIRECT_STATUSES.has(response.status)) return response
    const location = headerText(response.headers, 'location')
    if (!location) throw new Error('服务器返回重定向但没有 Location')
    current = parseNetworkUrl(new URL(location, current).toString())
  }
  throw new Error(`网页重定向次数超过 ${maxRedirects} 次`)
}

export async function readFetchBodyLimited(
  response: Response,
  maxBytes: number,
  tooLargeMessage: string
): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(tooLargeMessage)
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // Reader was already cancelled.
    }
  }
  return Buffer.concat(chunks, total)
}
