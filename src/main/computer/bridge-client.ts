import type {
  ComputerActInput,
  ComputerElement,
  ComputerFrame,
  ComputerSnapshotScope,
  ComputerTarget,
  ComputerVerification,
  ComputerWindow
} from '@shared/contracts'
import { readFetchBodyLimited } from '../web/safe-fetch'

export const MAX_BRIDGE_ELEMENTS = 700
export const MAX_BRIDGE_RESPONSE_BYTES = 32 * 1024 * 1024

export interface BridgeEndpoint {
  target: ComputerTarget
  baseUrl: string
  token: string
}

export interface BridgeObserveOptions {
  scope?: ComputerSnapshotScope
  windowTitle?: string
  windowId?: string
  includeElements?: boolean
}

interface BridgeFrameResponse {
  ok: boolean
  data: string
  mimeType: string
  width: number
  height: number
  capturedAt: string
  activeWindow?: string
  windows?: ComputerWindow[]
}

interface BridgeObservationResponse extends BridgeFrameResponse {
  snapshotId?: string
  scope?: ComputerSnapshotScope
  activeWindow: string
  window?: ComputerWindow | null
  windows?: ComputerWindow[]
  elementCount?: number
  elementsTruncated?: boolean
  elements: ComputerElement[]
  verification?: ComputerVerification
  error?: string
}

export interface BridgeObservation {
  frame: ComputerFrame
  snapshotId: string
  scope: ComputerSnapshotScope
  activeWindow: string
  window: ComputerWindow | null
  windows: ComputerWindow[]
  elementCount: number
  elementsTruncated: boolean
  elements: ComputerElement[]
  verification?: ComputerVerification
  error?: string
}

function jsonHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  }
}

async function requestJson<T>(
  endpoint: BridgeEndpoint,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const response = await fetch(new URL(path, endpoint.baseUrl), {
    ...init,
    headers: {
      ...jsonHeaders(endpoint.token),
      ...(init.headers ?? {})
    },
    signal: init.signal ?? AbortSignal.timeout(20_000)
  })
  const declaredLength = Number(response.headers.get('content-length') ?? 0)
  if (declaredLength > MAX_BRIDGE_RESPONSE_BYTES) {
    throw new Error('桌面桥响应超过 32 MiB，已拒绝')
  }
  const raw = (
    await readFetchBodyLimited(
      response,
      MAX_BRIDGE_RESPONSE_BYTES,
      '桌面桥响应超过 32 MiB，已拒绝'
    )
  ).toString('utf8')
  let payload: unknown
  try {
    payload = raw ? JSON.parse(raw) : null
  } catch {
    throw new Error(`桌面桥返回了无效响应（HTTP ${response.status}）`)
  }
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as Record<string, unknown>).error === 'string'
        ? String((payload as Record<string, unknown>).error)
        : `桌面桥请求失败（HTTP ${response.status}）`
    throw new Error(message)
  }
  return payload as T
}

function frameFrom(payload: BridgeFrameResponse, target: ComputerTarget): ComputerFrame {
  return {
    target,
    capturedAt: payload.capturedAt || new Date().toISOString(),
    width: payload.width,
    height: payload.height,
    mimeType: 'image/jpeg',
    data: payload.data
  }
}

function observationFrom(
  payload: BridgeObservationResponse,
  endpoint: BridgeEndpoint
): BridgeObservation {
  if (!payload.data) {
    throw new Error(payload.error || '桌面桥没有返回观察结果')
  }
  return {
    frame: frameFrom(payload, endpoint.target),
    snapshotId:
      typeof payload.snapshotId === 'string' && payload.snapshotId
        ? payload.snapshotId
        : 'unknown',
    scope: payload.scope === 'screen' ? 'screen' : 'window',
    activeWindow:
      typeof payload.activeWindow === 'string' ? payload.activeWindow : '',
    window:
      payload.window && typeof payload.window === 'object'
        ? payload.window
        : null,
    windows: Array.isArray(payload.windows) ? payload.windows.slice(0, 40) : [],
    elementCount:
      typeof payload.elementCount === 'number'
        ? payload.elementCount
        : Array.isArray(payload.elements)
          ? payload.elements.length
          : 0,
    elementsTruncated: payload.elementsTruncated === true,
    elements: Array.isArray(payload.elements)
      ? payload.elements.slice(0, MAX_BRIDGE_ELEMENTS)
      : [],
    verification:
      payload.verification && typeof payload.verification === 'object'
        ? payload.verification
        : undefined,
    error: typeof payload.error === 'string' ? payload.error : undefined
  }
}

export class BridgeClient {
  async health(endpoint: BridgeEndpoint): Promise<boolean> {
    try {
      const result = await requestJson<{ ok?: boolean }>(endpoint, '/health', {
        method: 'GET',
        signal: AbortSignal.timeout(2_500)
      })
      return result.ok !== false
    } catch {
      return false
    }
  }

  async frame(
    endpoint: BridgeEndpoint,
    guard?: (activeWindow: string, windows: ComputerWindow[]) => void
  ): Promise<ComputerFrame> {
    const payload = await requestJson<BridgeFrameResponse>(endpoint, '/frame', {
      method: 'GET'
    })
    if (!payload.ok || !payload.data) throw new Error('桌面桥没有返回截图')
    guard?.(
      typeof payload.activeWindow === 'string' ? payload.activeWindow : '',
      Array.isArray(payload.windows) ? payload.windows.slice(0, 40) : []
    )
    return frameFrom(payload, endpoint.target)
  }

  async observe(
    endpoint: BridgeEndpoint,
    input: BridgeObserveOptions = {}
  ): Promise<BridgeObservation> {
    const query = new URLSearchParams()
    query.set('scope', input.scope ?? 'window')
    if (input.windowTitle) query.set('windowTitle', input.windowTitle)
    if (input.windowId) query.set('windowId', input.windowId)
    if (input.includeElements === false) query.set('includeElements', 'false')
    const payload = await requestJson<BridgeObservationResponse>(
      endpoint,
      `/observe?${query.toString()}`,
      { method: 'GET' }
    )
    return observationFrom(payload, endpoint)
  }

  async act(
    endpoint: BridgeEndpoint,
    input: ComputerActInput
  ): Promise<BridgeObservation> {
    const payload = await requestJson<BridgeObservationResponse>(endpoint, '/act', {
      method: 'POST',
      body: JSON.stringify(input)
    })
    return observationFrom(payload, endpoint)
  }
}
