import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true
  }
  const [a = 0, b = 0, c = 0] = parts
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  )
}

function parseIpv6(address: string): number[] | null {
  let input = address.toLowerCase().split('%')[0] ?? ''
  if (!input) return null

  if (input.includes('.')) {
    const lastColon = input.lastIndexOf(':')
    if (lastColon < 0) return null
    const ipv4 = input.slice(lastColon + 1).split('.').map(Number)
    if (
      ipv4.length !== 4 ||
      ipv4.some(
        (part) => !Number.isInteger(part) || part < 0 || part > 255
      )
    ) {
      return null
    }
    const [a = 0, b = 0, c = 0, d = 0] = ipv4
    const high = ((a << 8) | b).toString(16)
    const low = ((c << 8) | d).toString(16)
    input = `${input.slice(0, lastColon + 1)}${high}:${low}`
  }

  const halves = input.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail =
    halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if (halves.length === 1 && head.length !== 8) return null
  const missing = 8 - head.length - tail.length
  if (halves.length === 2 && missing < 1) return null
  const groups = [
    ...head,
    ...Array.from({ length: missing }, () => '0'),
    ...tail
  ]
  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))
  ) {
    return null
  }
  return groups.map((group) => Number.parseInt(group, 16))
}

function ipv4FromGroups(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
}

function isPrivateIpv6(address: string): boolean {
  const groups = parseIpv6(address)
  if (!groups) return true
  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0, w7 = 0] =
    groups

  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0) {
    if (w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) return true
    if (w5 === 0xffff || w5 === 0) {
      return isPrivateIpv4(ipv4FromGroups(w6, w7))
    }
  }

  if ((w0 & 0xfe00) === 0xfc00) return true
  if ((w0 & 0xffc0) === 0xfe80) return true
  if ((w0 & 0xff00) === 0xff00) return true
  if ((w0 & 0xe000) !== 0x2000) return true
  if (w0 === 0x2001 && (w1 === 0 || w1 === 0x0db8 || w1 === 2)) return true
  if (w0 === 0x2002) return isPrivateIpv4(ipv4FromGroups(w1, w2))
  if (
    w0 === 0x0064 &&
    w1 === 0xff9b &&
    w2 === 0 &&
    w3 === 0 &&
    w4 === 0 &&
    w5 === 0
  ) {
    return isPrivateIpv4(ipv4FromGroups(w6, w7))
  }
  return false
}

export function isPrivateNetworkAddress(
  address: string,
  family?: number
): boolean {
  const detected = family ?? isIP(address)
  if (detected === 4) return isPrivateIpv4(address)
  if (detected === 6) return isPrivateIpv6(address)
  return true
}

export function parseNetworkUrl(rawUrl: string): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('URL 格式无效')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只允许 http 或 https URL')
  }
  if (url.username || url.password) throw new Error('URL 不能包含用户名或密码')
  return url
}

export async function resolvePublicAddresses(
  url: URL,
  allowPrivateNetwork = false
): Promise<ResolvedAddress[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const normalized = hostname.toLowerCase()
  if (
    !allowPrivateNetwork &&
    (normalized === 'localhost' || normalized.endsWith('.localhost'))
  ) {
    throw new Error('默认禁止访问本机地址，可在联网设置中显式允许内网')
  }

  const literalFamily = isIP(hostname)
  const addresses: ResolvedAddress[] = literalFamily
    ? [{ address: hostname, family: literalFamily as 4 | 6 }]
    : (await lookup(hostname, { all: true, verbatim: true }).catch(() => [])).map(
        (item) => ({
          address: item.address,
          family: (item.family === 6 ? 6 : 4) as 4 | 6
        })
      )
  if (addresses.length === 0) throw new Error(`无法解析主机：${hostname}`)
  if (!allowPrivateNetwork) {
    for (const item of addresses) {
      if (isPrivateNetworkAddress(item.address, item.family)) {
        throw new Error('默认禁止访问回环、私有或链路本地地址')
      }
    }
  }

  return addresses
    .map((item) => ({
      address: item.address,
      family: (item.family === 6 ? 6 : 4) as 4 | 6
    }))
    .sort((left, right) => left.family - right.family)
}

export async function assertNetworkUrl(
  rawUrl: string,
  allowPrivateNetwork: boolean
): Promise<URL> {
  const url = parseNetworkUrl(rawUrl)
  if (!allowPrivateNetwork) await resolvePublicAddresses(url)
  return url
}
