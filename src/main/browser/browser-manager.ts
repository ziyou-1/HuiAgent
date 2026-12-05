import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  chromium,
  type BrowserContext,
  type Page
} from 'playwright'
import sharp from 'sharp'
import type { ToolAttachment } from '@shared/contracts'
import type { ToolSpec } from '../tools/types'
import type { WebService } from '../web/web-service'
import { assertNetworkUrl } from '../web/url-policy'

interface ConsoleEntry {
  type: string
  text: string
  at: string
}

interface NetworkEntry {
  method: string
  url: string
  status?: number
  failure?: string
  resourceType: string
}

interface TabState {
  id: string
  page: Page
  console: ConsoleEntry[]
  network: NetworkEntry[]
}

interface ProfileState {
  context: BrowserContext
  tabs: Map<string, TabState>
  activeTabId: string | null
}

interface SnapshotElement {
  ref: string
  tag: string
  role: string
  name: string
  type: string
  value: string
  href: string
  disabled: boolean
}

interface SnapshotResult {
  title: string
  url: string
  elements: SnapshotElement[]
}

const MAX_SCREENSHOT_EDGE = 1600

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

export async function assertBrowserNetworkUrl(
  rawUrl: string,
  allowPrivateNetwork: boolean
): Promise<void> {
  const url = new URL(rawUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    if (url.protocol === 'ws:') url.protocol = 'http:'
    else if (url.protocol === 'wss:') url.protocol = 'https:'
    else throw new Error(`浏览器不允许访问 ${url.protocol} 地址`)
  }
  await assertNetworkUrl(url.toString(), allowPrivateNetwork)
}

const SNAPSHOT_SCRIPT = `(() => {
  const selector = 'a,button,input,textarea,select,summary,[role],[contenteditable="true"]';
  document.querySelectorAll('[data-huiagent-ref]').forEach((node) => node.removeAttribute('data-huiagent-ref'));
  const all = Array.from(document.querySelectorAll(selector));
  const visible = all.filter((node) => {
    const style = window.getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 1 && rect.height > 1;
  }).slice(0, 250);
  const elements = visible.map((node, index) => {
    const ref = 'e' + (index + 1);
    node.setAttribute('data-huiagent-ref', ref);
    const tag = node.tagName.toLowerCase();
    const explicitRole = node.getAttribute('role') || '';
    const inferredRole = tag === 'a' ? 'link'
      : tag === 'button' || tag === 'summary' ? 'button'
      : tag === 'input' ? ((node.getAttribute('type') || 'text') === 'checkbox' ? 'checkbox' : 'textbox')
      : tag === 'select' ? 'combobox'
      : tag === 'textarea' ? 'textbox' : '';
    const label = node.getAttribute('aria-label') || node.getAttribute('title') || '';
    const text = (node.innerText || node.textContent || '').replace(/\\s+/g, ' ').trim();
    const placeholder = node.getAttribute('placeholder') || '';
    const value = 'value' in node ? String(node.value || '') : '';
    return {
      ref,
      tag,
      role: explicitRole || inferredRole,
      name: (label || node.getAttribute('name') || text || placeholder).slice(0, 220),
      type: node.getAttribute('type') || '',
      value: value.slice(0, 220),
      href: node.getAttribute('href') || '',
      disabled: Boolean(node.disabled || node.getAttribute('aria-disabled') === 'true')
    };
  });
  return { title: document.title, url: location.href, elements };
})()`

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export class BrowserManager {
  private readonly profiles = new Map<string, ProfileState>()

  constructor(
    private readonly web: WebService,
    private readonly browserRoot: string
  ) {}

  getTools(
    workspacePath: string | null,
    ownerSessionId = '__global__'
  ): ToolSpec[] {
    const profileKey =
      ownerSessionId || workspacePath || '__global__'
    const snapshot = async (
      tabId?: string,
      signal?: AbortSignal
    ): Promise<string> => {
      const tab = await this.getTab(profileKey, workspacePath, tabId)
      const value = (await this.cancellable(
        signal,
        tab.page.evaluate(SNAPSHOT_SCRIPT),
        () => tab.page.close().catch(() => undefined)
      )) as SnapshotResult
      return JSON.stringify(
        {
          tabId: tab.id,
          title: value.title,
          url: value.url,
          count: value.elements.length,
          elements: value.elements
        },
        null,
        2
      )
    }

    return [
      {
        name: 'browser_navigate',
        accessKey: 'browser:navigate',
        displayName: '浏览器导航',
        description: '在隔离 Edge 中打开 http/https 页面，支持新建标签页。',
        source: 'browser',
        risk: 'network',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '完整 URL' },
            newTab: { type: 'boolean', description: '是否在新标签页打开' }
          },
          required: ['url'],
          additionalProperties: false
        },
        describeInput: (input) =>
          `打开网页：${str(inputObject(input).url).slice(0, 300)}`,
        execute: async (input, context) => {
          const value = inputObject(input)
          const url = str(value.url).trim()
          if (!url) throw new Error('缺少 URL')
          await assertNetworkUrl(url, this.web.getSettings().allowPrivateNetwork)
          const tab = await this.getTab(
            profileKey,
            workspacePath,
            undefined,
            value.newTab === true
          )
          await this.cancellable(
            context?.signal,
            tab.page.goto(url, {
              waitUntil: 'domcontentloaded',
              timeout: 45_000
            }),
            () => tab.page.close().catch(() => undefined)
          )
          return snapshot(tab.id, context?.signal)
        }
      },
      {
        name: 'browser_snapshot',
        accessKey: 'browser:snapshot',
        displayName: '读取浏览器页面',
        description:
          '返回当前页面标题、URL 和可见交互元素；用返回的 ref 执行 browser_act。',
        source: 'browser',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            tabId: { type: 'string', description: '可选标签页 ID' }
          },
          additionalProperties: false
        },
        execute: async (input, context) =>
          snapshot(
            str(inputObject(input).tabId) || undefined,
            context?.signal
          )
      },
      {
        name: 'browser_act',
        accessKey: 'browser:act',
        displayName: '操作浏览器',
        description:
          '通过快照 ref 执行点击、填写、选择、按键、滚动、后退、前进或刷新。每次仅执行一个动作。',
        source: 'browser',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            tabId: { type: 'string' },
            action: {
              type: 'string',
              enum: [
                'click',
                'fill',
                'select',
                'press',
                'scroll',
                'back',
                'forward',
                'reload'
              ]
            },
            ref: { type: 'string', description: '快照元素 ref' },
            text: { type: 'string', description: '填写文本、按键或选择值' },
            amount: { type: 'integer', description: '滚动像素，默认 700' }
          },
          required: ['action'],
          additionalProperties: false
        },
        describeInput: (input) => {
          const value = inputObject(input)
          return `浏览器动作：${str(value.action)} ${str(value.ref)} ${str(value.text).slice(0, 120)}`.trim()
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const action = str(value.action)
          const tab = await this.getTab(
            profileKey,
            workspacePath,
            str(value.tabId) || undefined
          )
          const ref = str(value.ref)
          const locator = ref
            ? tab.page.locator(`[data-huiagent-ref="${ref.replace(/"/g, '')}"]`).first()
            : null
          const actionTask = (async () => {
            if (action === 'click') {
              if (!locator) throw new Error('click 需要快照 ref')
              await locator.click({ timeout: 20_000 })
              await tab.page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined)
            } else if (action === 'fill') {
              if (!locator) throw new Error('fill 需要快照 ref')
              await locator.fill(str(value.text), { timeout: 20_000 })
            } else if (action === 'select') {
              if (!locator) throw new Error('select 需要快照 ref')
              await locator.selectOption(str(value.text), { timeout: 20_000 })
            } else if (action === 'press') {
              await tab.page.keyboard.press(str(value.text) || 'Enter')
            } else if (action === 'scroll') {
              await tab.page.mouse.wheel(0, Number(value.amount ?? 700))
            } else if (action === 'back') {
              await tab.page.goBack({ waitUntil: 'domcontentloaded', timeout: 30_000 })
            } else if (action === 'forward') {
              await tab.page.goForward({ waitUntil: 'domcontentloaded', timeout: 30_000 })
            } else if (action === 'reload') {
              await tab.page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 })
            } else {
              throw new Error(`不支持的浏览器动作：${action}`)
            }
          })()
          await this.cancellable(context?.signal, actionTask, () =>
            tab.page.close().catch(() => undefined)
          )
          return snapshot(tab.id, context?.signal)
        }
      },
      {
        name: 'browser_screenshot',
        accessKey: 'browser:screenshot',
        displayName: '截取浏览器页面',
        description: '截取当前标签页可见区域并作为图片返回。',
        source: 'browser',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            tabId: { type: 'string' },
            fullPage: { type: 'boolean' }
          },
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const tab = await this.getTab(
            profileKey,
            workspacePath,
            str(value.tabId) || undefined
          )
          const bytes = await this.cancellable(
            context?.signal,
            tab.page.screenshot({
              fullPage: value.fullPage === true,
              type: 'png'
            }),
            () => tab.page.close().catch(() => undefined)
          )
          const image = await sharp(bytes)
            .resize({
              width: MAX_SCREENSHOT_EDGE,
              height: MAX_SCREENSHOT_EDGE,
              fit: 'inside',
              withoutEnlargement: true
            })
            .png()
            .toBuffer({ resolveWithObject: true })
          const attachment: ToolAttachment = {
            type: 'image',
            mimeType: 'image/png',
            data: image.data.toString('base64'),
            width: image.info.width,
            height: image.info.height
          }
          return {
            output: `已截取浏览器页面：${tab.page.url()}`,
            attachments: [attachment]
          }
        }
      },
      {
        name: 'browser_tabs',
        accessKey: 'browser:tabs',
        displayName: '管理浏览器标签页',
        description: '列出、新建、切换或关闭隔离 Edge 标签页。',
        source: 'browser',
        risk: 'network',
        approval: 'dynamic',
        requiresApproval: (input) => {
          const value = inputObject(input)
          return str(value.action) === 'new' && Boolean(str(value.url))
        },
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'new', 'select', 'close']
            },
            tabId: { type: 'string' },
            url: { type: 'string' }
          },
          required: ['action'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const action = str(value.action)
          if (action === 'new') {
            const tab = await this.getTab(
              profileKey,
              workspacePath,
              undefined,
              true
            )
            if (str(value.url)) {
              await assertNetworkUrl(
                str(value.url),
                this.web.getSettings().allowPrivateNetwork
              )
              await this.cancellable(
                context?.signal,
                tab.page.goto(str(value.url), {
                  waitUntil: 'domcontentloaded'
                }),
                () => tab.page.close().catch(() => undefined)
              )
            }
          } else if (action === 'select') {
            await this.getTab(
              profileKey,
              workspacePath,
              str(value.tabId) || undefined
            )
          } else if (action === 'close') {
            const state = await this.getProfile(profileKey, workspacePath)
            const id = str(value.tabId) || state.activeTabId
            if (!id) throw new Error('没有可关闭的标签页')
            const tab = state.tabs.get(id)
            if (!tab) throw new Error('标签页不存在')
            await tab.page.close()
            state.tabs.delete(id)
            state.activeTabId = state.tabs.keys().next().value ?? null
          }
          const state = await this.getProfile(profileKey, workspacePath)
          return JSON.stringify(
            {
              activeTabId: state.activeTabId,
              tabs: [...state.tabs.values()].map((tab) => ({
                id: tab.id,
                title: '',
                url: tab.page.url()
              }))
            },
            null,
            2
          )
        }
      },
      {
        name: 'browser_console',
        accessKey: 'browser:console',
        displayName: '读取浏览器控制台',
        description: '读取当前标签页最近的控制台消息。',
        source: 'browser',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: { tabId: { type: 'string' } },
          additionalProperties: false
        },
        execute: async (input) => {
          const tab = await this.getTab(
            profileKey,
            workspacePath,
            str(inputObject(input).tabId) || undefined
          )
          return tab.console.length > 0
            ? JSON.stringify(tab.console.slice(-100), null, 2)
            : '(无控制台消息)'
        }
      },
      {
        name: 'browser_network',
        accessKey: 'browser:network',
        displayName: '读取浏览器网络记录',
        description: '读取当前标签页最近的请求、状态码和失败原因，不返回响应正文。',
        source: 'browser',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: { tabId: { type: 'string' } },
          additionalProperties: false
        },
        execute: async (input) => {
          const tab = await this.getTab(
            profileKey,
            workspacePath,
            str(inputObject(input).tabId) || undefined
          )
          return tab.network.length > 0
            ? JSON.stringify(tab.network.slice(-150), null, 2)
            : '(无网络请求记录)'
        }
      }
    ]
  }

  async closeAll(): Promise<void> {
    const contexts = [...this.profiles.values()].map((item) => item.context)
    this.profiles.clear()
    await Promise.allSettled(contexts.map((context) => context.close()))
  }

  private async getProfile(
    profileKey: string,
    workspacePath: string | null
  ): Promise<ProfileState> {
    const existing = this.profiles.get(profileKey)
    if (existing) return existing
    const hash = createHash('sha1').update(profileKey).digest('hex').slice(0, 16)
    const profileDir = join(this.browserRoot, 'Profiles', hash)
    await mkdir(profileDir, { recursive: true })
    const launchOptions = {
      headless: process.env.HUIAGENT_BROWSER_HEADLESS !== 'false',
      viewport: { width: 1280, height: 800 },
      acceptDownloads: false,
      args: ['--disable-features=Translate', '--no-first-run']
    }
    let context: BrowserContext
    try {
      context = await chromium.launchPersistentContext(profileDir, {
        ...launchOptions,
        channel: 'msedge'
      })
    } catch (channelError) {
      const executablePath = this.findEdge()
      if (!executablePath) {
        throw new Error(
          `无法启动 Edge。请确认已安装 Microsoft Edge。${channelError instanceof Error ? `\n${channelError.message}` : ''}`,
          { cause: channelError }
        )
      }
      context = await chromium.launchPersistentContext(profileDir, {
        ...launchOptions,
        executablePath
      })
    }
    const state: ProfileState = {
      context,
      tabs: new Map(),
      activeTabId: null
    }
    await this.installNetworkGuard(context)
    this.profiles.set(profileKey, state)
    context.on('page', (page) => this.bindPage(state, page))
    const pages = context.pages()
    if (pages.length === 0) await context.newPage()
    else for (const page of pages) this.bindPage(state, page)
    if (!state.activeTabId) {
      const page = context.pages()[0] ?? (await context.newPage())
      this.bindPage(state, page)
    }
    void workspacePath
    return state
  }

  private bindPage(state: ProfileState, page: Page): TabState {
    for (const tab of state.tabs.values()) {
      if (tab.page === page) {
        state.activeTabId = tab.id
        return tab
      }
    }
    const tab: TabState = {
      id: randomUUID(),
      page,
      console: [],
      network: []
    }
    state.tabs.set(tab.id, tab)
    state.activeTabId = tab.id
    page.on('console', (message) => {
      tab.console.push({
        type: message.type(),
        text: message.text().slice(0, 4_000),
        at: new Date().toISOString()
      })
      if (tab.console.length > 200) tab.console.splice(0, tab.console.length - 200)
    })
    const requestIndex = new Map<import('playwright').Request, number>()
    page.on('request', (request) => {
      tab.network.push({
        method: request.method(),
        url: request.url().slice(0, 2_000),
        resourceType: request.resourceType()
      })
      requestIndex.set(request, tab.network.length - 1)
      if (tab.network.length > 300) tab.network.splice(0, tab.network.length - 300)
    })
    page.on('response', (response) => {
      const index = requestIndex.get(response.request())
      const item = index === undefined ? undefined : tab.network[index]
      if (item) item.status = response.status()
    })
    page.on('requestfailed', (request) => {
      const index = requestIndex.get(request)
      const item = index === undefined ? undefined : tab.network[index]
      if (item) item.failure = request.failure()?.errorText ?? '请求失败'
    })
    page.on('close', () => {
      state.tabs.delete(tab.id)
      if (state.activeTabId === tab.id) {
        state.activeTabId = state.tabs.keys().next().value ?? null
      }
    })
    return tab
  }

  private async getTab(
    profileKey: string,
    workspacePath: string | null,
    tabId?: string,
    forceNew = false
  ): Promise<TabState> {
    const state = await this.getProfile(profileKey, workspacePath)
    if (forceNew) {
      const page = await state.context.newPage()
      return this.bindPage(state, page)
    }
    if (tabId) {
      const tab = state.tabs.get(tabId)
      if (!tab) throw new Error('浏览器标签页不存在')
      state.activeTabId = tab.id
      await tab.page.bringToFront()
      return tab
    }
    if (state.activeTabId) {
      const active = state.tabs.get(state.activeTabId)
      if (active) return active
    }
    return this.bindPage(state, await state.context.newPage())
  }

  private findEdge(): string | null {
    const candidates = [
      process.env.HUIAGENT_EDGE_PATH,
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ].filter((item): item is string => Boolean(item))
    return candidates.find((item) => existsSync(item)) ?? null
  }

  private async installNetworkGuard(context: BrowserContext): Promise<void> {
    await context.route('**/*', async (route) => {
      const raw = route.request().url()
      let protocol: string
      try {
        protocol = new URL(raw).protocol
      } catch {
        await route.abort('blockedbyclient').catch(() => undefined)
        return
      }
      if (
        protocol === 'data:' ||
        protocol === 'blob:' ||
        protocol === 'about:'
      ) {
        await route.continue().catch(() => undefined)
        return
      }
      try {
        await assertBrowserNetworkUrl(
          raw,
          this.web.getSettings().allowPrivateNetwork
        )
        await route.continue()
      } catch {
        await route.abort('blockedbyclient').catch(() => undefined)
      }
    })
    try {
      await context.routeWebSocket('**/*', async (webSocket) => {
        try {
          await assertBrowserNetworkUrl(
            webSocket.url(),
            this.web.getSettings().allowPrivateNetwork
          )
          webSocket.connectToServer()
        } catch {
          await webSocket.close({
            code: 1008,
            reason: 'Blocked by HuiAgent network policy'
          }).catch(() => undefined)
        }
      })
    } catch {
      // Older Playwright/Edge builds may not support WebSocket routing.
    }
  }

  private async cancellable<T>(
    signal: AbortSignal | undefined,
    task: Promise<T>,
    onAbort: () => Promise<void>
  ): Promise<T> {
    if (!signal) return task
    if (signal.aborted) {
      await onAbort()
      throw abortError()
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const finish = (error?: unknown, value?: T): void => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbortSignal)
        if (error) reject(error)
        else resolve(value as T)
      }
      const onAbortSignal = (): void => {
        void onAbort().catch(() => undefined).finally(() => {
          finish(abortError())
        })
      }
      signal.addEventListener('abort', onAbortSignal, { once: true })
      task.then(
        (value) => finish(undefined, value),
        (error) => finish(error)
      )
    })
  }
}
