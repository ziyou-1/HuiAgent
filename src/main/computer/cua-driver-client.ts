import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  getDefaultEnvironment,
  StdioClientTransport
} from '@modelcontextprotocol/sdk/client/stdio.js'
import type {
  ComputerActInput,
  ComputerAction,
  ComputerCaptureQuality,
  ComputerElement,
  ComputerFrame,
  ComputerObservation,
  ComputerObserveInput,
  ComputerRegion,
  ComputerVerification,
  ComputerWindow,
  ComputerZoom
} from '@shared/contracts'
import {
  evaluateExpectations,
  overallVerificationState
} from './computer-actions'

const CUA_PIPE = '\\\\.\\pipe\\huiagent-cua-driver-v1'
const CUA_SESSION = 'huiagent'
const MAX_ELEMENTS = 700
const SNAPSHOT_LIMIT = 12

type JsonRecord = Record<string, unknown>

interface CuaSnapshot {
  id: string
  captureId: string
  scope: 'window' | 'screen'
  pid: number | null
  windowId: string | null
  title: string
  zIndex: number | null
  screenshotWidth: number
  screenshotHeight: number
  signature: string
}

export interface CuaZoomTransform {
  id: string
  snapshotId: string
  pid: number
  windowId: string
  region: {
    x: number
    y: number
    width: number
    height: number
  }
  zoomWidth: number
  zoomHeight: number
  snapshotWidth: number
  snapshotHeight: number
}

export function mapZoomCoordinate(
  transform: CuaZoomTransform,
  x: number,
  y: number
): { x: number; y: number } {
  const zoomX = Math.min(1, Math.max(0, x)) * Math.max(0, transform.zoomWidth - 1)
  const zoomY = Math.min(1, Math.max(0, y)) * Math.max(0, transform.zoomHeight - 1)
  const scaleX = transform.region.width / Math.max(1, transform.zoomWidth - 1)
  const scaleY = transform.region.height / Math.max(1, transform.zoomHeight - 1)
  return {
    x: Math.round(transform.region.x + zoomX * scaleX),
    y: Math.round(transform.region.y + zoomY * scaleY)
  }
}

interface CuaActionStepResult {
  message: string
  postWindowId?: string
}

export interface CuaActionOutcome {
  observation: ComputerObservation
  error?: string
}

export class CuaDriverError extends Error {
  constructor(
    message: string,
    readonly tool: string,
    readonly detail?: unknown
  ) {
    super(message)
    this.name = 'CuaDriverError'
  }
}

function record(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : {}
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function booleanValue(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function extractJson(raw: string): unknown {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

function errorText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  const data = value as JsonRecord
  const refusal = record(data.refusal)
  return (
    stringValue(refusal.message) ||
    stringValue(data.error) ||
    stringValue(data.message) ||
    stringValue(data.hint)
  )
}

function isBackgroundUnavailable(error: unknown): boolean {
  return /background_unavailable|background input|background delivery|no background route|background route|delivery_mode[:=]\s*"?foreground/i.test(
    error instanceof Error ? error.message : String(error)
  )
}

export function findCuaDriver(explicit?: string | null): string | null {
  const candidates = [
    process.env.HUIAGENT_CUA_DRIVER,
    explicit,
    process.env.LOCALAPPDATA
      ? join(
          process.env.LOCALAPPDATA,
          'Programs',
          'openmausbot',
          'resources',
          'cua-driver.exe'
        )
      : null,
    'C:\\Program Files\\OpenMausBot\\resources\\cua-driver.exe',
    'C:\\Program Files\\MausBot\\resources\\cua-driver.exe',
    'D:\\HuiAgent\\App\\cua-driver.exe'
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return null
}

function mapWindow(value: unknown, foregroundZ: number | null): ComputerWindow | null {
  const data = record(value)
  const pid = numberValue(data.pid)
  const windowId = numberValue(data.window_id)
  const title = stringValue(data.title)
  const bounds = record(data.bounds)
  const width = numberValue(bounds.width)
  const height = numberValue(bounds.height)
  if (pid <= 0 || windowId <= 0 || !title || width <= 0 || height <= 0) return null
  const zIndex =
    typeof data.z_index === 'number' && Number.isFinite(data.z_index)
      ? data.z_index
      : null
  return {
    windowId: String(windowId),
    title,
    className: stringValue(data.class_name),
    processId: pid,
    processName: stringValue(data.app_name),
    isForeground: zIndex !== null && zIndex === foregroundZ,
    isVisible: booleanValue(data.is_on_screen) && !booleanValue(data.minimized),
    bounds: {
      x: numberValue(bounds.x),
      y: numberValue(bounds.y),
      width,
      height
    }
  }
}

function mapElement(
  value: unknown,
  screenshotWidth: number,
  screenshotHeight: number,
  windowX: number,
  windowY: number
): ComputerElement | null {
  const data = record(value)
  const token = stringValue(data.element_token)
  if (!token) return null
  const hasScreenshotFrame = Boolean(data.screenshot_frame)
  const frame = record(data.screenshot_frame ?? data.frame)
  const x = numberValue(frame.x) - (hasScreenshotFrame ? 0 : windowX)
  const y = numberValue(frame.y) - (hasScreenshotFrame ? 0 : windowY)
  const width = numberValue(frame.w, numberValue(frame.width))
  const height = numberValue(frame.h, numberValue(frame.height))
  const normalize = (value: number, size: number): number =>
    size > 0 ? Math.min(1, Math.max(0, value / size)) : 0
  return {
    elementId: token,
    role: stringValue(data.role),
    name: stringValue(data.label ?? data.name),
    value: stringValue(data.value),
    automationId: stringValue(data.automation_id),
    className: stringValue(data.class_name),
    patterns: array(data.actions)
      .map((item) => stringValue(item))
      .filter(Boolean),
    enabled: booleanValue(data.enabled, true),
    offscreen: booleanValue(data.offscreen),
    focused: booleanValue(data.focused),
    bounds: {
      x: normalize(x, screenshotWidth),
      y: normalize(y, screenshotHeight),
      width: normalize(width, screenshotWidth),
      height: normalize(height, screenshotHeight)
    }
  }
}

export class CuaDriverClient {
  private readonly driverPath: string | null
  private daemon: ChildProcess | null = null
  private starting: Promise<void> | null = null
  private mcpClient: Client | null = null
  private mcpConnecting: Promise<Client> | null = null
  private mcpStderr = ''
  private mcpReadyOnce = false
  private cliMode = false
  private lastHealthyAt = 0
  private stopped = false
  private snapshotOrder: string[] = []
  private readonly snapshots = new Map<string, CuaSnapshot>()
  private readonly zoomTransforms = new Map<string, CuaZoomTransform>()
  private readonly zIndexes = new Map<string, number | null>()
  private frameCache: ComputerFrame | null = null
  private frameCachedAt = 0
  private frameWindows: ComputerWindow[] = []
  private frameWindowsCheckedAt = 0

  constructor(
    private readonly tempDir: string,
    explicitPath?: string | null
  ) {
    this.driverPath = findCuaDriver(explicitPath)
  }

  get path(): string | null {
    return this.driverPath
  }

  get available(): boolean {
    return Boolean(this.driverPath)
  }

  async close(): Promise<void> {
    this.stopped = true
    await this.closeMcp()
    if (!this.driverPath) return
    await this.runProcess(['stop', '--socket', CUA_PIPE], 5_000).catch(
      () => undefined
    )
    const daemon = this.daemon
    if (daemon && !daemon.killed) {
      daemon.kill()
      await Promise.race([
        new Promise<void>((resolve) => daemon.once('exit', () => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 2_000))
      ])
    }
    this.daemon = null
    this.lastHealthyAt = 0
  }

  async health(): Promise<boolean> {
    try {
      await this.ensureAvailable()
      if (Date.now() - this.lastHealthyAt < 5_000) return true
      await this.call('list_windows', { on_screen_only: true, session: CUA_SESSION }, 5_000)
      return true
    } catch {
      return false
    }
  }

  async frame(
    guard?: (windows: ComputerWindow[]) => void
  ): Promise<ComputerFrame | null> {
    try {
      if (Date.now() - this.frameCachedAt < 200 && this.frameCache) {
        guard?.(this.frameWindows)
        return this.frameCache
      }
      await this.ensureAvailable()
      let windows = this.frameWindows
      if (Date.now() - this.frameWindowsCheckedAt >= 500) {
        windows = await this.listWindows()
        this.frameWindows = windows
        this.frameWindowsCheckedAt = Date.now()
      }
      guard?.(windows)
      const result = await this.call(
        'get_desktop_state',
        { max_image_dimension: 1280, session: CUA_SESSION },
        15_000
      )
      const data = stringValue(result.screenshot_png_b64)
      if (!data) return null
      const frame: ComputerFrame = {
        target: 'host',
        capturedAt: new Date().toISOString(),
        width: numberValue(result.screenshot_width),
        height: numberValue(result.screenshot_height),
        mimeType: 'image/png',
        data
      }
      this.frameCache = frame
      this.frameCachedAt = Date.now()
      return frame
    } catch {
      return null
    }
  }

  async observe(
    input: ComputerObserveInput = {},
    options: {
      guard?: (window: ComputerWindow | null, activeWindow: string) => void
    } = {}
  ): Promise<ComputerObservation> {
    await this.ensureAvailable()
    const windows = await this.listWindows()
    const capturedAt = new Date().toISOString()
    if (input.scope === 'screen') {
      const activeWindow =
        windows.find((window) => window.isForeground)?.title ??
        windows[0]?.title ??
        ''
      if (windows.length === 0) options.guard?.(null, activeWindow)
      for (const window of windows) {
        options.guard?.(window, activeWindow)
      }
      const captureDesktop = (): Promise<JsonRecord> =>
        this.call(
          'get_desktop_state',
          { max_image_dimension: 1600, session: CUA_SESSION },
          15_000
        )
      let desktop = await captureDesktop()
      let capturedWidth = numberValue(desktop.screenshot_width)
      let capturedHeight = numberValue(desktop.screenshot_height)
      let capturedData = stringValue(desktop.screenshot_png_b64)
      let captureQuality = this.captureQuality(
        capturedData,
        capturedWidth,
        capturedHeight,
        false
      )
      if (!captureQuality.ok) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        desktop = await captureDesktop()
        capturedWidth = numberValue(desktop.screenshot_width)
        capturedHeight = numberValue(desktop.screenshot_height)
        capturedData = stringValue(desktop.screenshot_png_b64)
        captureQuality = this.captureQuality(
          capturedData,
          capturedWidth,
          capturedHeight,
          true
        )
      }
      const width = capturedWidth
      const height = capturedHeight
      const data = capturedData
      if (!width || !height || !data) throw new Error('CUA Driver 未返回桌面截图')
      const snapshotId =
        stringValue(desktop.capture_id) || `desktop-${Date.now().toString(36)}`
      if (!captureQuality.ok) throw new Error(`桌面捕获失败：${captureQuality.detail}`)
      this.remember({
        id: snapshotId,
        captureId: stringValue(desktop.capture_id) || snapshotId,
        scope: 'screen',
        pid: null,
        windowId: null,
        title: windows[0]?.title ?? '',
        zIndex: null,
        screenshotWidth: width,
        screenshotHeight: height,
        signature: `desktop:${width}x${height}`
      })
      return {
        target: 'host',
        snapshotId,
        captureId: stringValue(desktop.capture_id) || snapshotId,
        scope: 'screen',
        capturedAt,
        coordinateSpace: 'desktopPhysical',
        width,
        height,
        captureQuality,
        notes: '',
        activeWindow: windows[0]?.title ?? '',
        window: windows[0] ?? null,
        windows,
        elementCount: 0,
        elementsTruncated: false,
        elements: [],
        screenshot: {
          type: 'screenshot',
          mimeType: 'image/png',
          data,
          width,
          height
        }
      }
    }

    const target = this.selectWindow(windows, input.windowId, input.windowTitle)
    options.guard?.(
      target,
      windows.find((window) => window.isForeground)?.title ?? target.title
    )
    const readWindow = (captureOnly: boolean): Promise<JsonRecord> =>
      this.call(
        'get_window_state',
        {
          pid: target.processId,
          window_id: Number(target.windowId),
          tree_format: 'elements',
          max_elements: MAX_ELEMENTS,
          max_image_dimension: captureOnly
            ? 0
            : input.nativeResolution
              ? 0
              : 1920,
          include_accessibility_tree: !captureOnly,
          timeout_ms: 8_000,
          session: CUA_SESSION
        },
        20_000
      )
    let state = await readWindow(false)
    const quality = this.captureQuality(
      stringValue(state.screenshot_png_b64),
      numberValue(state.screenshot_width),
      numberValue(state.screenshot_height),
      false
    )
    let retried = false
    if (!quality.ok) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      const retryState = await readWindow(true)
      retried = true
      retryState.elements = array(state.elements)
      retryState.total_element_count = numberValue(
        state.total_element_count,
        array(state.elements).length
      )
      retryState.elements_complete = state.elements_complete
      retryState.truncated = state.truncated
      state = retryState
    }
    return this.observationFromState(
      state,
      target,
      windows,
      capturedAt,
      retried
    )
  }

  async zoom(input: {
    snapshotId: string
    x1: number
    y1: number
    x2: number
    y2: number
    tile?: boolean
  }): Promise<ComputerZoom[]> {
    const snapshot = this.snapshots.get(input.snapshotId)
    if (!snapshot || snapshot.scope !== 'window' || !snapshot.pid || !snapshot.windowId) {
      throw new Error('放大需要有效的窗口快照，请先重新观察目标窗口')
    }
    const toPixel = (value: number, size: number): number =>
      Math.round(Math.min(1, Math.max(0, value)) * Math.max(0, size - 1))
    const x1 = toPixel(input.x1, snapshot.screenshotWidth)
    const y1 = toPixel(input.y1, snapshot.screenshotHeight)
    const x2 = toPixel(input.x2, snapshot.screenshotWidth)
    const y2 = toPixel(input.y2, snapshot.screenshotHeight)
    if (x2 <= x1 || y2 <= y1) throw new Error('放大区域无效：右下角必须大于左上角')
    const width = x2 - x1
    const maxWidth = 500
    let tiles: Array<{ x1: number; x2: number }>
    if (width <= maxWidth) {
      tiles = [{ x1, x2 }]
    } else if (input.tile) {
      const count = Math.min(4, Math.ceil(width / maxWidth))
      const step = Math.ceil(width / count)
      tiles = Array.from({ length: count }, (_, index) => ({
        x1: x1 + index * step,
        x2: Math.min(x2, x1 + (index + 1) * step)
      })).filter((tile) => tile.x2 > tile.x1)
    } else {
      throw new Error(`放大区域宽度 ${width}px 超过 500px，请分块或设置 tile=true`)
    }
    const result: ComputerZoom[] = []
    for (const tile of tiles) {
      const raw = await this.call(
        'zoom',
        {
          pid: snapshot.pid,
          window_id: Number(snapshot.windowId),
          x1: tile.x1,
          y1,
          x2: tile.x2,
          y2,
          session: CUA_SESSION
        },
        20_000
      )
      const data =
        stringValue(raw.screenshot_png_b64) ||
        stringValue(raw.zoom_png_b64) ||
        stringValue(raw.image_png_b64)
      if (!data) throw new Error('CUA Driver 未返回放大截图')
      const zoomWidth = numberValue(
        raw.zoom_width,
        numberValue(raw.width, tile.x2 - tile.x1)
      )
      const zoomHeight = numberValue(
        raw.zoom_height,
        numberValue(raw.height, y2 - y1)
      )
      const zoomId =
        stringValue(raw.zoom_id) ||
        stringValue(raw.capture_id) ||
        randomUUID()
      const transform: CuaZoomTransform = {
        id: zoomId,
        snapshotId: snapshot.id,
        pid: snapshot.pid,
        windowId: snapshot.windowId,
        region: {
          x: tile.x1,
          y: y1,
          width: tile.x2 - tile.x1,
          height: y2 - y1
        },
        zoomWidth,
        zoomHeight,
        snapshotWidth: snapshot.screenshotWidth,
        snapshotHeight: snapshot.screenshotHeight
      }
      this.zoomTransforms.set(zoomId, transform)
      result.push({
        zoomId,
        snapshotId: snapshot.id,
        windowId: snapshot.windowId,
        region: transform.region,
        width: zoomWidth,
        height: zoomHeight,
        screenshot: {
          type: 'screenshot',
          mimeType: 'image/png',
          data,
          width: zoomWidth,
          height: zoomHeight
        }
      })
    }
    return result
  }

  async regions(snapshotId: string): Promise<ComputerRegion[]> {
    const snapshot = this.snapshots.get(snapshotId)
    if (!snapshot) throw new Error('快照已过期，请重新观察目标窗口')
    const raw = await this.call(
      'parse_visual_regions',
      { capture_id: snapshot.captureId || snapshot.id, session: CUA_SESSION },
      20_000
    )
    const list = Array.isArray(raw.regions)
      ? raw.regions
      : Array.isArray(raw._regions)
        ? raw._regions
        : []
    return list
      .map((item) => {
        const region = record(item)
        const bounds = record(region.bounds ?? region.frame ?? region.bbox)
        const x = numberValue(bounds.x)
        const y = numberValue(bounds.y)
        const width = numberValue(bounds.width ?? bounds.w)
        const height = numberValue(bounds.height ?? bounds.h)
        if (width <= 0 || height <= 0) return null
        const normalize = (value: number, size: number): number =>
          size > 0 ? Math.min(1, Math.max(0, value / size)) : 0
        return {
          kind: stringValue(region.kind) === 'icon' ? 'icon' : 'text',
          text: stringValue(region.text ?? region.label ?? region.value),
          confidence: numberValue(region.confidence, 0.5),
          bounds: {
            x: normalize(x, snapshot.screenshotWidth),
            y: normalize(y, snapshot.screenshotHeight),
            width: normalize(width, snapshot.screenshotWidth),
            height: normalize(height, snapshot.screenshotHeight)
          }
        } satisfies ComputerRegion
      })
      .filter((item): item is ComputerRegion => Boolean(item))
  }

  async act(input: ComputerActInput): Promise<CuaActionOutcome> {
    await this.ensureAvailable()
    let snapshot = input.snapshotId
      ? this.snapshots.get(input.snapshotId)
      : undefined
    if (input.snapshotId && !snapshot) {
      throw new Error('快照已过期或不属于 CUA Driver，请重新观察当前窗口')
    }
    const zoom = input.zoomId ? this.zoomTransforms.get(input.zoomId) : undefined
    if (input.zoomId && !zoom) {
      throw new Error('放大区域已过期，请重新调用 computer_zoom')
    }
    if (zoom && snapshot && zoom.snapshotId !== snapshot.id) {
      throw new Error('放大区域与当前快照不匹配，请重新观察并放大')
    }

    const needsWindow = input.actions.some((action) =>
      ['click', 'move', 'type', 'key', 'scroll', 'drag', 'focus', 'bring_to_front'].includes(
        action.type
      )
    )
    if (!snapshot && needsWindow && !input.actions.some((action) => action.type === 'click' && action.elementId)) {
      const fresh = await this.observe({ scope: 'window' })
      snapshot = this.snapshots.get(fresh.snapshotId)
    }
    if (snapshot?.scope === 'window') {
      await this.ensureWindowReady(snapshot)
    }

    const results: string[] = []
    let failure = ''
    let launched = false
    let postWindowId: string | undefined
    let index = 0
    try {
      for (const action of input.actions) {
        index += 1
        const result = await this.executeAction(action, snapshot, zoom)
        results.push(result.message)
        if (result.postWindowId) {
          postWindowId = result.postWindowId
          try {
            const fresh = await this.observe({
              scope: 'window',
              windowId: result.postWindowId
            })
            snapshot = this.snapshots.get(fresh.snapshotId)
          } catch {
            snapshot = undefined
          }
        }
        if (action.type === 'launch' || action.type === 'open_url' || action.type === 'wait_for_window') {
          launched = true
        }
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
    } catch (error) {
      failure = `第 ${index} 步失败：${error instanceof Error ? error.message : String(error)}`
    }

    const after = await this.observeAfter(snapshot, launched, postWindowId)
    const expectationResults = evaluateExpectations(after, input.expect)
    const expectationState = overallVerificationState(expectationResults)
    if (expectationState === 'fail') {
      const failed = expectationResults.filter((item) => item.state === 'fail')
      failure =
        failure ||
        `验证失败：${failed.map((item) => item.detail).join('；')}`
    }
    const observation = this.withVerification(
      after,
      snapshot,
      results,
      failure,
      expectationResults,
      expectationState
    )
    return { observation, error: failure || undefined }
  }

  private async observationFromState(
    state: JsonRecord,
    target: ComputerWindow,
    windows: ComputerWindow[],
    capturedAt: string,
    captureRetried = false
  ): Promise<ComputerObservation> {
    const width = numberValue(state.screenshot_width)
    const height = numberValue(state.screenshot_height)
    const data = stringValue(state.screenshot_png_b64)
    if (!width || !height || !data) throw new Error('CUA Driver 未返回窗口截图')
    const captureId = stringValue(state.capture_id) || stringValue(state.snapshot_id)
    const captureQuality = this.captureQuality(data, width, height, captureRetried)
    if (!captureQuality.ok) throw new Error(`窗口捕获失败：${captureQuality.detail}`)
    const snapshotId = stringValue(state.snapshot_id)
    if (!snapshotId) throw new Error('CUA Driver 未返回窗口快照 ID')
    const windowBounds = record(state.window_bounds)
    const originX = numberValue(windowBounds.x, target.bounds.x)
    const originY = numberValue(windowBounds.y, target.bounds.y)
    const elements = array(state.elements)
      .map((item) => mapElement(item, width, height, originX, originY))
      .filter((item): item is ComputerElement => Boolean(item))
    const signature = this.elementSignature(elements)
    const updatedWindow: ComputerWindow = {
      ...target,
      title: stringValue(state.window_title) || target.title,
      bounds: {
        x: originX,
        y: originY,
        width: numberValue(windowBounds.width, target.bounds.width),
        height: numberValue(windowBounds.height, target.bounds.height)
      }
    }
    this.remember({
      id: snapshotId,
      captureId,
      scope: 'window',
      pid: updatedWindow.processId,
      windowId: updatedWindow.windowId,
      title: updatedWindow.title,
      zIndex: this.windowZIndex(updatedWindow),
      screenshotWidth: width,
      screenshotHeight: height,
      signature
    })
    return {
      target: 'host',
      snapshotId,
      captureId,
      scope: 'window',
      capturedAt,
      coordinateSpace: 'windowScreenshot',
      width,
      height,
      captureQuality,
      notes: '',
      activeWindow: updatedWindow.title,
      window: updatedWindow,
      windows: windows.map((window) =>
        window.windowId === updatedWindow.windowId ? updatedWindow : window
      ),
      elementCount: numberValue(state.total_element_count, elements.length),
      elementsTruncated:
        booleanValue(state.truncated) || !booleanValue(state.elements_complete, true),
      elements,
      screenshot: {
        type: 'screenshot',
        mimeType: 'image/png',
        data,
        width,
        height
      }
    }
  }

  private async observeAfter(
    snapshot: CuaSnapshot | undefined,
    launched: boolean,
    postWindowId?: string
  ): Promise<ComputerObservation> {
    if (postWindowId) {
      try {
        return await this.observe({ scope: 'window', windowId: postWindowId })
      } catch {
        // The target may have closed immediately; fall through to the foreground.
      }
    }
    if (snapshot && !launched && snapshot.scope === 'window' && snapshot.pid && snapshot.windowId) {
      try {
        const windows = await this.listWindows()
        const samePid = windows.filter((window) => window.processId === snapshot.pid)
        const newer = samePid.find(
          (window) =>
            window.windowId !== snapshot.windowId &&
            snapshot.zIndex !== null &&
            this.windowZIndex(window) !== null &&
            (this.windowZIndex(window) ?? -1) > snapshot.zIndex
        )
        return await this.observe({
          scope: 'window',
          windowId: newer?.windowId ?? snapshot.windowId
        })
      } catch {
        // The window may have closed; fall back to the new foreground window.
      }
    }
    return this.observe({ scope: 'window' })
  }

  private withVerification(
    observation: ComputerObservation,
    before: CuaSnapshot | undefined,
    results: string[],
    failure: string,
    expectations: ComputerVerification['expectations'],
    state: ComputerVerification['state']
  ): ComputerObservation {
    const afterSnapshot = this.snapshots.get(observation.snapshotId)
    const windowChanged = Boolean(
      before && before.title && before.title !== observation.activeWindow
    )
    const uiChanged = Boolean(
      before &&
        afterSnapshot &&
        before.signature &&
        before.signature !== afterSnapshot.signature
    )
    let detail = `CUA Driver 已执行 ${results.length} 个动作，并返回动作后的原生窗口状态。`
    if (results.length > 0) detail += ` 步骤：${results.join('；')}`
    if (windowChanged) detail += ' 活动窗口已切换。'
    if (!uiChanged) detail += ' 未检测到 UI 元素变化，请核对截图。'
    if (expectations && expectations.length > 0) {
      detail += ` 验证：${expectations.map((item) => `${item.state}:${item.detail}`).join('；')}`
    }
    if (state === 'unknown') {
      detail += ' 验证结果无法确认（UI 树为空或被截断），不要宣称成功。'
    }
    const verification: ComputerVerification = {
      beforeWindow: before?.title ?? '',
      afterWindow: observation.activeWindow,
      windowChanged,
      uiChanged,
      needsObservation: Boolean(failure) || state === 'unknown',
      detail,
      state,
      expectations
    }
    return {
      ...observation,
      actionResults: results,
      verification
    }
  }

  private async executeAction(
    action: ComputerAction,
    snapshot: CuaSnapshot | undefined,
    zoom?: CuaZoomTransform
  ): Promise<CuaActionStepResult> {
    switch (action.type) {
      case 'launch': {
        const before = await this.listWindows()
        const args: JsonRecord = { session: CUA_SESSION }
        if (/^(https?:\/\/|shell:)/i.test(action.path)) {
          args.urls = [action.path]
        } else if (/[\\/]/.test(action.path) || /\.exe$/i.test(action.path)) {
          args.path = action.path
          if (action.args?.length) args.additional_arguments = action.args
        } else {
          args.name = action.path
          if (action.args?.length) args.additional_arguments = action.args
        }
        const launched = await this.call('launch_app', args, 20_000)
        const window = await this.findLaunchedWindow(
          launched,
          action.path,
          before,
          action.waitForWindow,
          action.waitForWindow ? (action.timeoutMs ?? 10_000) : 3_000
        )
        const postWindowId = window?.windowId
        return { message: `启动 ${action.path}`, postWindowId }
      }
      case 'focus': {
        const target = await this.resolveActionWindow(action, snapshot)
        await this.call(
          'bring_to_front',
          {
            pid: target.processId,
            window_id: Number(target.windowId),
            session: CUA_SESSION
          },
          15_000
        )
        await this.ensureForeground(target)
        return { message: `聚焦 ${target.title}`, postWindowId: target.windowId }
      }
      case 'bring_to_front': {
        const target = await this.resolveActionWindow(action, snapshot)
        await this.call(
          'bring_to_front',
          {
            pid: target.processId,
            window_id: Number(target.windowId),
            session: CUA_SESSION
          },
          15_000
        )
        await this.ensureForeground(target)
        return { message: `置顶 ${target.title}`, postWindowId: target.windowId }
      }
      case 'click': {
        const args: JsonRecord = {
          button: action.button ?? 'left',
          count: action.clickCount ?? 1,
          delivery_mode: 'background',
          session: CUA_SESSION
        }
        if (action.elementId) {
          args.element_token = action.elementId
        } else {
          const target = await this.requireSnapshotWindow(snapshot)
          Object.assign(args, this.windowTargetArgs(target))
          const point = this.actionPoint(
            snapshot!,
            action.x ?? 0,
            action.y ?? 0,
            zoom
          )
          args.x = point.x
          args.y = point.y
        }
        await this.callWithForegroundFallback('click', args)
        return {
          message: action.elementId
            ? `点击元素 ${action.elementId}`
            : `点击 (${action.x?.toFixed(3)}, ${action.y?.toFixed(3)})`
        }
      }
      case 'move': {
        const target = await this.requireSnapshotWindow(snapshot)
        const point = this.actionPoint(snapshot!, action.x, action.y, zoom)
        await this.call(
          'move_cursor',
          {
            x: target.bounds.x + point.x,
            y: target.bounds.y + point.y,
            session: CUA_SESSION
          },
          10_000
        )
        return {
          message: `移动鼠标 (${action.x.toFixed(3)}, ${action.y.toFixed(3)})`
        }
      }
      case 'type': {
        return this.typeText(action, snapshot)
      }
      case 'key': {
        const target = await this.requireSnapshotWindow(snapshot)
        await this.callWithForegroundFallback('press_key', {
          ...this.windowTargetArgs(target),
          key: this.normalizeCuaKey(action.key),
          modifiers: action.modifiers ?? [],
          delivery_mode: 'background',
          session: CUA_SESSION
        })
        return { message: `按键 ${action.key}` }
      }
      case 'scroll': {
        const target = await this.requireSnapshotWindow(snapshot)
        const amount = Math.max(1, Math.min(50, Math.abs(Math.round(action.amount))))
        const direction =
          action.direction === 'horizontal'
            ? action.amount < 0
              ? 'left'
              : 'right'
            : action.amount < 0
              ? 'up'
              : 'down'
        const args: JsonRecord = {
          ...this.windowTargetArgs(target),
          amount,
          direction,
          by: 'line',
          delivery_mode: 'background',
          session: CUA_SESSION
        }
        if (action.x !== undefined && action.y !== undefined) {
          const point = this.actionPoint(snapshot!, action.x, action.y, zoom)
          args.x = point.x
          args.y = point.y
        }
        await this.callWithForegroundFallback('scroll', args)
        return { message: `滚动 ${direction} ${amount}` }
      }
      case 'drag': {
        const target = await this.requireSnapshotWindow(snapshot)
        const from = this.actionPoint(snapshot!, action.fromX, action.fromY, zoom)
        const to = this.actionPoint(snapshot!, action.toX, action.toY, zoom)
        await this.callWithForegroundFallback('drag', {
          ...this.windowTargetArgs(target),
          from_x: from.x,
          from_y: from.y,
          to_x: to.x,
          to_y: to.y,
          button: action.button ?? 'left',
          delivery_mode: 'background',
          session: CUA_SESSION
        })
        return { message: '拖拽' }
      }
      case 'wait':
        await new Promise((resolve) => setTimeout(resolve, action.ms))
        return { message: `等待 ${action.ms} 毫秒` }
      case 'wait_for_window': {
        const window = await this.waitForWindow(
          action.title,
          action.timeoutMs ?? 10_000
        )
        return {
          message: `等待窗口 ${action.title}`,
          postWindowId: window.windowId
        }
      }
      case 'open_url': {
        const launched = await this.call(
          'launch_app',
          { urls: [action.url], session: CUA_SESSION },
          20_000
        )
        await new Promise((resolve) => setTimeout(resolve, 500))
        const window = record(array(launched.windows)[0])
        return {
          message: `打开 ${action.url}`,
          postWindowId:
            numberValue(window.window_id) > 0
              ? String(numberValue(window.window_id))
              : undefined
        }
      }
      case 'read_clipboard': {
        const result = await this.call(
          'clipboard_read',
          { include_text: true, session: CUA_SESSION },
          10_000
        )
        return { message: `剪贴板：${JSON.stringify(result).slice(0, 4_000)}` }
      }
      case 'write_clipboard':
        await this.call(
          'clipboard_write',
          { text: action.text, session: CUA_SESSION },
          10_000
        )
        return { message: `写入剪贴板 ${action.text.length} 个字符` }
      case 'window':
        return this.windowAction(action.action, snapshot)
    }
  }

  private async typeText(
    action: Extract<ComputerAction, { type: 'type' }>,
    snapshot: CuaSnapshot | undefined
  ): Promise<CuaActionStepResult> {
    const target = await this.requireSnapshotWindow(snapshot)
    const method = action.method ?? 'auto'
    if (action.elementId && (method === 'uia' || method === 'auto')) {
      try {
        await this.call(
          'type_text',
          {
            element_token: action.elementId,
            text: action.text,
            session: CUA_SESSION
          },
          25_000
        )
        return { message: `通过 UIA 输入 ${action.text.length} 个字符` }
      } catch (error) {
        if (method === 'uia') throw error
      }
    }
    const needsClipboard =
      method === 'clipboard' ||
      (method === 'auto' &&
        [...action.text].some((character) => {
          const code = character.codePointAt(0) ?? 0
          return code > 0x7f
        }))
    if (needsClipboard) {
      await this.pasteText(action.text, target)
      return { message: `通过剪贴板粘贴 ${action.text.length} 个字符` }
    }
    await this.callWithForegroundFallback('type_text', {
      ...this.windowTargetArgs(target),
      text: action.text,
      delay_ms: 3,
      delivery_mode: 'background',
      session: CUA_SESSION
    })
    return { message: `输入 ${action.text.length} 个字符` }
  }

  private async pasteText(text: string, target: ComputerWindow): Promise<void> {
    const previous = await this.readClipboardText()
    await this.call(
      'clipboard_write',
      { text, session: CUA_SESSION },
      10_000
    )
    try {
      await this.ensureForeground(target)
      await this.call(
        'press_key',
        {
          ...this.windowTargetArgs(target),
          key: 'v',
          modifiers: ['ctrl'],
          delivery_mode: 'foreground',
          session: CUA_SESSION
        },
        20_000
      )
      await new Promise((resolve) => setTimeout(resolve, 120))
    } finally {
      if (previous) {
        await this.call(
          'clipboard_write',
          { text: previous, session: CUA_SESSION },
          10_000
        ).catch(() => undefined)
      }
    }
  }

  private async readClipboardText(): Promise<string | null> {
    try {
      const raw = await this.call(
        'clipboard_read',
        { include_text: true, session: CUA_SESSION },
        10_000
      )
      const text =
        stringValue(raw.text) ||
        stringValue(raw.plain_text) ||
        stringValue(raw.dev_text)
      return text || null
    } catch {
      return null
    }
  }

  private async windowAction(
    action: 'close' | 'minimize' | 'maximize' | 'restore',
    snapshot: CuaSnapshot | undefined
  ): Promise<CuaActionStepResult> {
    const target = await this.requireSnapshotWindow(snapshot)
    await this.ensureForeground(target)
    const key = (value: string, modifiers?: string[]): Promise<JsonRecord> =>
      this.call(
        'press_key',
        {
          ...this.windowTargetArgs(target),
          key: value,
          modifiers: modifiers ?? [],
          delivery_mode: 'foreground',
          session: CUA_SESSION
        },
        15_000
      )
    if (action === 'close') {
      await key('f4', ['alt'])
      return { message: '关闭窗口' }
    }
    await key('space', ['alt'])
    await new Promise((resolve) => setTimeout(resolve, 150))
    await key(action === 'minimize' ? 'n' : action === 'maximize' ? 'x' : 'r')
    return { message: `窗口${action}` }
  }

  private actionPoint(
    snapshot: CuaSnapshot,
    x: number,
    y: number,
    zoom?: CuaZoomTransform
  ): { x: number; y: number } {
    if (!zoom) return this.normalizedPoint(snapshot, x, y)
    if (zoom.snapshotId !== snapshot.id) {
      throw new Error('放大区域与当前快照不匹配')
    }
    return mapZoomCoordinate(zoom, x, y)
  }

  private async ensureWindowReady(snapshot: CuaSnapshot): Promise<void> {
    if (snapshot.scope !== 'window' || !snapshot.windowId) return
    const windows = await this.listWindows()
    const target = windows.find((window) => window.windowId === snapshot.windowId)
    if (!target) throw new Error('目标窗口已关闭，请重新观察')
    if (target.isVisible) return
    await this.call(
      'bring_to_front',
      {
        pid: target.processId,
        window_id: Number(target.windowId),
        session: CUA_SESSION
      },
      15_000
    )
    await new Promise((resolve) => setTimeout(resolve, 500))
    const refreshed = (await this.listWindows()).find(
      (window) => window.windowId === snapshot.windowId
    )
    if (!refreshed?.isVisible) {
      throw new Error('目标窗口最小化或不可见，请先恢复窗口')
    }
  }

  private async ensureForeground(window: ComputerWindow): Promise<void> {
    const bring = async (): Promise<void> => {
      await this.call(
        'bring_to_front',
        {
          pid: window.processId,
          window_id: Number(window.windowId),
          session: CUA_SESSION
        },
        15_000
      )
    }
    await bring()
    const deadline = Date.now() + 2_000
    while (Date.now() < deadline) {
      const current = (await this.listWindows()).find(
        (item) => item.windowId === window.windowId
      )
      if (current?.isForeground && current.isVisible) return
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await bring()
    await new Promise((resolve) => setTimeout(resolve, 250))
    const current = (await this.listWindows()).find(
      (item) => item.windowId === window.windowId
    )
    if (!current?.isForeground || !current.isVisible) {
      throw new Error(
        `foreground_unavailable：无法将 ${window.title || window.windowId} 切到前台`
      )
    }
  }

  private async callWithForegroundFallback(
    tool: string,
    args: JsonRecord
  ): Promise<JsonRecord> {
    try {
      return await this.call(tool, args, 25_000)
    } catch (error) {
      if (!isBackgroundUnavailable(error)) throw error
      const pid = numberValue(args.pid)
      const windowId = numberValue(args.window_id)
      if (pid > 0 && windowId > 0) {
        const windows = await this.listWindows()
        const target = windows.find((item) => item.windowId === String(windowId))
        if (!target) {
          throw new Error('目标窗口已关闭，无法切换到前台', { cause: error })
        }
        await this.ensureForeground(target)
      }
      return this.call(tool, { ...args, delivery_mode: 'foreground' }, 30_000)
    }
  }

  private normalizedPoint(
    snapshot: CuaSnapshot,
    x: number,
    y: number
  ): { x: number; y: number } {
    return {
      x: Math.round(Math.min(1, Math.max(0, x)) * Math.max(0, snapshot.screenshotWidth - 1)),
      y: Math.round(Math.min(1, Math.max(0, y)) * Math.max(0, snapshot.screenshotHeight - 1))
    }
  }

  private windowTargetArgs(window: ComputerWindow): JsonRecord {
    return {
      pid: window.processId,
      window_id: Number(window.windowId)
    }
  }

  private async requireSnapshotWindow(
    snapshot: CuaSnapshot | undefined
  ): Promise<ComputerWindow> {
    if (!snapshot || snapshot.scope !== 'window' || !snapshot.pid || !snapshot.windowId) {
      throw new Error('需要窗口快照。请先调用 computer_observe 观察目标窗口')
    }
    const windows = await this.listWindows()
    const target = windows.find((window) => window.windowId === snapshot.windowId)
    if (!target) throw new Error('快照对应的窗口已关闭，请重新观察')
    return target
  }

  private async resolveActionWindow(
    action: { title?: string; windowId?: string },
    snapshot: CuaSnapshot | undefined
  ): Promise<ComputerWindow> {
    const windows = await this.listWindows()
    let target: ComputerWindow | undefined
    if (action.windowId) {
      target = windows.find((window) => window.windowId === action.windowId)
    } else if (action.title) {
      target = windows.find((window) => window.title === action.title)
      if (!target) target = windows.find((window) => window.title.includes(action.title!))
    } else if (snapshot?.windowId) {
      target = windows.find((window) => window.windowId === snapshot.windowId)
    } else {
      target =
        windows.find((window) => window.isForeground && window.isVisible) ??
        windows.find((window) => window.isVisible) ??
        windows[0]
    }
    if (!target) throw new Error(`未找到窗口：${action.title ?? action.windowId ?? ''}`)
    return target
  }

  private selectWindow(
    windows: ComputerWindow[],
    windowId?: string,
    windowTitle?: string
  ): ComputerWindow {
    if (windowId) {
      const target = windows.find((window) => window.windowId === windowId)
      if (target) return target
      throw new Error(`未找到 windowId=${windowId} 的窗口`)
    }
    if (windowTitle) {
      const exact = windows.find((window) => window.title === windowTitle)
      if (exact) return exact
      const partial = windows.find((window) => window.title.includes(windowTitle))
      if (partial) return partial
      throw new Error(`未找到标题包含“${windowTitle}”的窗口`)
    }
    const target =
      windows.find((window) => window.isForeground && window.isVisible) ??
      windows.find((window) => window.isVisible) ??
      windows[0]
    if (!target) throw new Error('CUA Driver 没有找到可观察的窗口')
    return target
  }

  private async listWindows(): Promise<ComputerWindow[]> {
    const result = await this.call(
      'list_windows',
      { on_screen_only: false, session: CUA_SESSION },
      10_000
    )
    const raw = Array.isArray(result.windows)
      ? result.windows
      : Array.isArray(result._legacy_windows)
        ? result._legacy_windows
        : []
    const parsed = raw
      .map((item) => {
        const data = record(item)
        return {
          data,
          zIndex:
            typeof data.z_index === 'number' && Number.isFinite(data.z_index)
              ? data.z_index
              : null
        }
      })
      .sort((left, right) => (right.zIndex ?? -1) - (left.zIndex ?? -1))
    const foregroundZ = parsed[0]?.zIndex ?? null
    this.zIndexes.clear()
    for (const item of parsed) {
      const windowId = numberValue(item.data.window_id)
      if (windowId > 0) this.zIndexes.set(String(windowId), item.zIndex)
    }
    return parsed
      .map((item) => mapWindow(item.data, foregroundZ))
      .filter((item): item is ComputerWindow => Boolean(item))
      .slice(0, 40)
  }

  private windowZIndex(target: ComputerWindow): number | null {
    return this.zIndexes.get(target.windowId) ?? null
  }

  private async waitForWindow(title: string, timeoutMs: number): Promise<ComputerWindow> {
    const deadline = Date.now() + Math.max(0, timeoutMs)
    while (Date.now() < deadline) {
      const windows = await this.listWindows()
      const target =
        windows.find((window) => window.title === title) ??
        windows.find((window) => window.title.includes(title))
      if (target) return target
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error(`等待窗口超时：${title}`)
  }

  private async findLaunchedWindow(
    launched: JsonRecord,
    requestedPath: string,
    before: ComputerWindow[],
    title: string | undefined,
    timeoutMs: number
  ): Promise<ComputerWindow | undefined> {
    if (title) {
      return this.waitForWindow(title, timeoutMs).catch(() => undefined)
    }

    const launchedPid = numberValue(launched.pid)
    const launchedName = stringValue(launched.name)
    const requestedName = requestedPath.split(/[\\/]/).pop() ?? requestedPath
    const basename = (value: string): string =>
      value.trim().toLowerCase().replace(/\.exe$/i, '')
    const expectedNames = new Set(
      [launchedName, requestedName].filter(Boolean).map((name) => basename(name))
    )
    const beforeIds = new Set(before.map((window) => window.windowId))
    const beforeForeground = before.find((window) => window.isForeground)?.windowId
    const deadline = Date.now() + Math.max(0, timeoutMs)

    while (Date.now() < deadline) {
      const windows = await this.listWindows()
      const responseWindow = array(launched.windows)
        .map((value) => {
          const data = record(value)
          const windowId = numberValue(data.window_id)
          return windowId > 0
            ? windows.find((window) => window.windowId === String(windowId))
            : undefined
        })
        .find((window): window is ComputerWindow => Boolean(window?.isVisible))
      if (responseWindow) return responseWindow

      const visible = windows.filter((window) => window.isVisible)
      const newVisible = visible.find((window) => !beforeIds.has(window.windowId))
      if (newVisible) return newVisible

      const samePid = visible.find(
        (window) => launchedPid > 0 && window.processId === launchedPid
      )
      if (samePid) return samePid

      const sameApp = visible.find((window) => {
        const processName = basename(window.processName)
        return [...expectedNames].some(
          (name) =>
            name.length > 0 &&
            (processName === name ||
              processName.includes(name) ||
              name.includes(processName))
        )
      })
      if (sameApp) return sameApp

      const foreground = visible.find(
        (window) =>
          window.isForeground &&
          window.windowId !== beforeForeground &&
          !beforeIds.has(window.windowId)
      )
      if (foreground) return foreground

      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return undefined
  }

  private elementSignature(elements: ComputerElement[]): string {
    return elements
      .slice(0, MAX_ELEMENTS)
      .map(
        (element) =>
          `${element.role}|${element.name}|${element.value}|${element.enabled}`
      )
      .join('\n')
  }

  private captureQuality(
    data: string,
    width: number,
    height: number,
    retry: boolean
  ): ComputerCaptureQuality {
    const pixels = Math.max(1, width * height)
    const bytesPerPixel = data.length / pixels
    const blackFrame = width * height > 200_000 && bytesPerPixel < 0.012
    const uniform = width * height > 200_000 && bytesPerPixel < 0.025
    const ok =
      data.length > 256 &&
      width > 0 &&
      height > 0 &&
      !blackFrame
    return {
      ok,
      method: 'wgc',
      width,
      height,
      blackFrame,
      uniform,
      retry,
      detail: ok
        ? `捕获正常（${width}×${height}）`
        : blackFrame
          ? '捕获结果疑似黑帧，已停止，请检查窗口是否最小化或被安全桌面遮挡'
          : uniform
            ? '捕获结果近似纯色，可能未渲染完成'
            : '捕获结果为空或尺寸异常'
    }
  }

  private normalizeCuaKey(key: string): string {
    const normalized = key.trim().toLowerCase()
    const aliases: Record<string, string> = {
      esc: 'escape',
      escape: 'escape',
      return: 'return',
      enter: 'return',
      backspace: 'backspace',
      delete: 'delete',
      up: 'up',
      down: 'down',
      left: 'left',
      right: 'right',
      pageup: 'pageup',
      pagedown: 'pagedown',
      home: 'home',
      end: 'end',
      tab: 'tab',
      space: 'space'
    }
    return aliases[normalized] ?? normalized
  }

  private remember(snapshot: CuaSnapshot): void {
    this.snapshots.set(snapshot.id, snapshot)
    this.snapshotOrder.push(snapshot.id)
    while (this.snapshotOrder.length > SNAPSHOT_LIMIT) {
      const expired = this.snapshotOrder.shift()
      if (expired) this.snapshots.delete(expired)
    }
  }

  private async ensureAvailable(): Promise<void> {
    if (this.stopped) throw new Error('CUA Driver 已停止')
    if (!this.driverPath) {
      throw new Error(
        '未找到 CUA 原生驱动。请安装 OpenMausBot，或设置 HUIAGENT_CUA_DRIVER 指向 cua-driver.exe'
      )
    }
    if (!this.cliMode) return
    if (Date.now() - this.lastHealthyAt < 4_000) return
    if (this.starting) return this.starting
    this.starting = this.startDaemon()
    try {
      await this.starting
    } finally {
      this.starting = null
    }
  }

  private async startDaemon(): Promise<void> {
    try {
      await this.invokeCli(
        'list_windows',
        { on_screen_only: true, session: CUA_SESSION },
        5_000
      )
      return
    } catch {
      // The named pipe is not serving yet; start our private daemon below.
    }
    if (this.daemon && !this.daemon.killed) {
      await this.waitForDaemon(8_000)
      return
    }
    const child = spawn(
      this.driverPath!,
      ['serve', '--socket', CUA_PIPE, '--permission-mode', 'standard'],
      {
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          TEMP: this.tempDir,
          TMP: this.tempDir
        }
      }
    )
    this.daemon = child
    child.on('exit', () => {
      if (this.daemon === child) this.daemon = null
    })
    await this.waitForDaemon(12_000)
  }

  private async waitForDaemon(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs
    let lastError = ''
    while (Date.now() < deadline) {
      try {
        await this.invokeCli(
          'list_windows',
          { on_screen_only: true, session: CUA_SESSION },
          3_000
        )
        return
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
    }
    throw new Error(`CUA Driver 启动失败：${lastError}`)
  }

  private async call(
    tool: string,
    args: JsonRecord,
    timeoutMs: number
  ): Promise<JsonRecord> {
    if (!this.driverPath) {
      throw new CuaDriverError('CUA 原生驱动不可用', tool)
    }
    if (this.cliMode) return this.callCli(tool, args, timeoutMs)

    try {
      return await this.callMcp(tool, args, timeoutMs)
    } catch (error) {
      if (error instanceof CuaDriverError) throw error
      if (this.mcpReadyOnce) throw error
      this.cliMode = true
      await this.closeMcp()
      return this.callCli(tool, args, timeoutMs)
    }
  }

  private async ensureMcp(): Promise<Client> {
    if (this.stopped) throw new Error('CUA Driver 已停止')
    if (this.mcpClient) return this.mcpClient
    if (this.mcpConnecting) return this.mcpConnecting

    this.mcpConnecting = (async () => {
      const transport = new StdioClientTransport({
        command: this.driverPath!,
        args: ['mcp', '--direct'],
        env: {
          ...getDefaultEnvironment(),
          TEMP: this.tempDir,
          TMP: this.tempDir
        },
        stderr: 'pipe'
      })
      transport.stderr?.on('data', (chunk: Buffer) => {
        this.mcpStderr = `${this.mcpStderr}${chunk.toString('utf8')}`.slice(-8_000)
      })
      const client = new Client({
        name: 'HuiAgent',
        version: '0.1.0'
      })
      let timer: NodeJS.Timeout | undefined
      try {
        await Promise.race([
          client.connect(transport),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('CUA MCP 连接超时')),
              12_000
            )
          })
        ])
        this.mcpClient = client
        return client
      } catch (error) {
        await client.close().catch(() => undefined)
        const detail = this.mcpStderr.trim()
        throw new Error(
          `CUA MCP 连接失败：${
            detail || (error instanceof Error ? error.message : String(error))
          }`,
          { cause: error }
        )
      } finally {
        if (timer) clearTimeout(timer)
      }
    })()

    try {
      return await this.mcpConnecting
    } finally {
      this.mcpConnecting = null
    }
  }

  private async callMcp(
    tool: string,
    args: JsonRecord,
    timeoutMs: number
  ): Promise<JsonRecord> {
    const client = await this.ensureMcp()
    this.mcpReadyOnce = true
    const { session: _session, ...mcpArgs } = args
    let result: Record<string, unknown>
    try {
      result = (await client.callTool(
        { name: tool, arguments: mcpArgs },
        undefined,
        { timeout: timeoutMs }
      )) as unknown as Record<string, unknown>
    } catch (error) {
      await this.closeMcp()
      throw error
    }
    const content = array(result.content).map(record)
    const text = content
      .filter((item) => item.type === 'text')
      .map((item) => stringValue(item.text))
      .filter(Boolean)
      .join('\n')
    const image = content.find((item) => item.type === 'image')
    const structured = record(result.structuredContent)

    if (booleanValue(result.isError)) {
      throw new CuaDriverError(
        text || errorText(structured) || `CUA ${tool} 拒绝了请求`,
        tool,
        result
      )
    }

    if (image && typeof image.data === 'string' && image.data) {
      structured.screenshot_png_b64 = image.data
      if (typeof image.mimeType === 'string') {
        structured.screenshot_mime_type = image.mimeType
      }
    }
    if (Object.keys(structured).length === 0 && text) {
      const parsed = extractJson(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return record(parsed)
      }
      structured.message = text
    }
    this.lastHealthyAt = Date.now()
    return structured
  }

  private async closeMcp(): Promise<void> {
    const client = this.mcpClient
    this.mcpClient = null
    if (client) await client.close().catch(() => undefined)
  }

  private async callCli(
    tool: string,
    args: JsonRecord,
    timeoutMs: number
  ): Promise<JsonRecord> {
    if (Date.now() - this.lastHealthyAt >= 4_000) {
      await this.startDaemon()
    }
    return this.invokeCli(tool, args, timeoutMs)
  }

  private async invokeCli(
    tool: string,
    args: JsonRecord,
    timeoutMs: number
  ): Promise<JsonRecord> {
    const process = await this.runProcess(
      ['call', tool, JSON.stringify(args), '--socket', CUA_PIPE],
      timeoutMs
    )
    const payload = extractJson(process.stdout)
    if (process.code !== 0) {
      const message =
        errorText(payload) ||
        process.stderr.trim() ||
        process.stdout.trim() ||
        `CUA ${tool} 失败（退出代码 ${process.code}）`
      throw new CuaDriverError(message, tool, payload)
    }
    const result = record(payload)
    if (
      booleanValue(result.isError) ||
      stringValue(result.status) === 'refused' ||
      result.ok === false
    ) {
      throw new CuaDriverError(
        errorText(result) || `CUA ${tool} 拒绝了请求`,
        tool,
        result
      )
    }
    this.lastHealthyAt = Date.now()
    return result
  }

  private runProcess(
    args: string[],
    timeoutMs: number
  ): Promise<{ stdout: string; stderr: string; code: number }> {
    return new Promise((resolve, reject) => {
      if (!this.driverPath) {
        reject(new CuaDriverError('CUA 原生驱动不可用', args[1] ?? args[0] ?? ''))
        return
      }
      const child = spawn(this.driverPath, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          TEMP: this.tempDir,
          TMP: this.tempDir
        }
      })
      let stdout = ''
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        child.kill()
        reject(new Error(`CUA Driver 调用超时（${timeoutMs}ms）`))
      }, timeoutMs)
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
        if (stdout.length > 64 * 1024 * 1024) child.kill()
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      })
      child.on('exit', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ stdout, stderr, code: code ?? 1 })
      })
    })
  }
}
