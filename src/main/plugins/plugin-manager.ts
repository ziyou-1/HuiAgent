import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  PluginFormat,
  PluginInfo,
  PluginToolInfo
} from '@shared/contracts'
import {
  PLUGIN_INSTALL_TIMEOUT_MS,
  PLUGIN_TOOL_TIMEOUT_MS
} from '@shared/defaults'
import type { HuiDatabase, PluginRecord } from '../db/database'
import type { ToolSpec } from '../tools/types'
import { abortError } from '../runtime/process'
import {
  CORDIS_CJS_SHIM,
  CORDIS_SHIM,
  CORDIS_SHIM_PACKAGE,
  DSH_TOOLS_CJS_SHIM,
  DSH_TOOLS_SHIM,
  DSH_TOOLS_SHIM_PACKAGE
} from './dsh-shims'

interface PackageJson {
  name?: string
  version?: string
  description?: string
  main?: string
  module?: string
  type?: string
  exports?: unknown
  dsh?: unknown
  displayName?: unknown
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  engines?: {
    dsh?: string
    node?: string
  }
}

interface PluginPromptSection {
  kind: 'section' | 'context'
  name: string
  order: number
  text: string | ((context: { scope: unknown }) => unknown)
}

interface RegisteredToolDefinition {
  name: string
  description?: string
  parameters?: unknown
  inputSchema?: unknown
  schema?: unknown
  output?: {
    render?: (args: unknown, value: unknown) => unknown
  }
  execute: (args: unknown, execution: { signal: AbortSignal }) => unknown
  timeoutMs?: number
}

interface LoadedTool {
  rawName: string
  spec: ToolSpec
  info: PluginToolInfo
}

interface LoadedPlugin {
  record: PluginRecord
  status: 'loading' | 'ready' | 'error'
  lastError: string | null
  tools: LoadedTool[]
  sections: PluginPromptSection[]
  variables: Map<string, (context: { scope: unknown }) => unknown>
  disposers: Array<() => void | Promise<void>>
}

interface CommandResult {
  code: number
  output: string
}

const SAFE_SPEC = /^[@a-zA-Z0-9._/:~^#+-]+$/
const MAX_COMMAND_OUTPUT = 120_000

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function declaredServices(value: unknown): { required: string[]; optional: string[] } {
  if (typeof value === 'string') return { required: [value], optional: [] }
  if (Array.isArray(value)) return { required: stringList(value), optional: [] }
  const object = asObject(value)
  if (!object) return { required: [], optional: [] }
  if (object.required === undefined && object.optional === undefined) {
    return { required: Object.keys(object), optional: [] }
  }
  return {
    required: stringList(object.required),
    optional: stringList(object.optional)
  }
}

function interpolatePromptVariables(
  text: string,
  variables: Map<string, string>
): string {
  return text.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (match, name: string) => {
    return variables.get(name) ?? match
  })
}

function safeSlug(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return slug || 'plugin'
}

export function makePluginToolName(pluginId: string, toolName: string): string {
  const hash = createHash('sha1')
    .update(`${pluginId}:${toolName}`)
    .digest('hex')
    .slice(0, 8)
  const prefix = `plugin_${safeSlug(pluginId).slice(0, 20)}_${hash}_`
  const remaining = Math.max(1, 64 - prefix.length)
  return `${prefix}${safeSlug(toolName).slice(0, remaining)}`
}

function pluginId(packageName: string): string {
  const hash = createHash('sha1').update(packageName).digest('hex').slice(0, 12)
  return `plugin_${safeSlug(packageName).slice(0, 28)}_${hash}`
}

function packagePathFor(homePath: string, packageName: string): string {
  return join(homePath, 'node_modules', ...packageName.split('/'))
}

function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.includes(`..${sep}`)
}

function isJsonSchema(value: unknown): value is Record<string, unknown> {
  const object = asObject(value)
  return Boolean(
    object &&
      (typeof object.type === 'string' ||
        Array.isArray(object.oneOf) ||
        Array.isArray(object.anyOf) ||
        Array.isArray(object.enum) ||
        object.properties !== undefined ||
        object.items !== undefined)
  )
}

function dslNodeToJsonSchema(value: unknown): Record<string, unknown> {
  const node = asObject(value)
  if (!node) return {}
  if (Array.isArray(node.oneOf)) {
    return { oneOf: node.oneOf.map((item) => dslNodeToJsonSchema(item)) }
  }
  const type = asString(node.type, 'string')
  if (type === 'json') return {}
  if (type === 'array') {
    return {
      type: 'array',
      ...(node.items !== undefined ? { items: dslNodeToJsonSchema(node.items) } : {}),
      ...(typeof node.description === 'string' ? { description: node.description } : {})
    }
  }
  if (type === 'object') {
    const properties: Record<string, unknown> = {}
    const required: string[] = []
    const propertyNodes = asObject(node.properties)
    if (propertyNodes) {
      for (const [key, child] of Object.entries(propertyNodes)) {
        properties[key] = dslNodeToJsonSchema(child)
        if (asObject(child)?.required === true) required.push(key)
      }
    }
    if (Array.isArray(node.required)) {
      for (const key of node.required) {
        if (typeof key === 'string' && !required.includes(key)) required.push(key)
      }
    }
    return {
      type: 'object',
      properties,
      additionalProperties: node.additionalProperties === false ? false : true,
      ...(required.length > 0 ? { required } : {}),
      ...(typeof node.description === 'string' ? { description: node.description } : {})
    }
  }
  const out: Record<string, unknown> = {
    type: ['string', 'number', 'integer', 'boolean', 'null'].includes(type) ? type : 'string'
  }
  for (const key of [
    'description',
    'enum',
    'const',
    'default',
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
    'pattern',
    'format'
  ]) {
    if (node[key] !== undefined) out[key] = node[key]
  }
  return out
}

export function pluginInputSchema(value: unknown): Record<string, unknown> {
  if (isJsonSchema(value)) return value
  const spec = asObject(value)
  if (!spec) return { type: 'object', properties: {}, additionalProperties: true }
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [key, child] of Object.entries(spec)) {
    properties[key] = dslNodeToJsonSchema(child)
    if (asObject(child)?.required === true) required.push(key)
  }
  return {
    type: 'object',
    properties,
    additionalProperties: true,
    ...(required.length > 0 ? { required } : {})
  }
}

function renderContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return '(插件未返回内容)'
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      if (typeof item === 'string') {
        parts.push(item)
        continue
      }
      const block = asObject(item)
      if (!block) continue
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      } else if (block.type === 'image') {
        parts.push(`[图片输出: ${asString(block.mimeType, 'image')}]`)
      } else if (block.type === 'audio') {
        parts.push(`[音频输出: ${asString(block.mimeType, 'audio')}]`)
      } else {
        parts.push(JSON.stringify(block, null, 2))
      }
    }
    return parts.join('\n\n')
  }
  const object = asObject(value)
  if (object) {
    if (typeof object.text === 'string') return object.text
    if (object.content !== undefined) return renderContent(object.content)
  }
  return JSON.stringify(value, null, 2)
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  options: { signal?: AbortSignal; onTimeout?: () => void } = {}
): Promise<T> {
  if (options.signal?.aborted) throw abortError()
  let timer: NodeJS.Timeout | undefined
  let abortListener: (() => void) | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message))
      options.onTimeout?.()
    }, timeoutMs)
    abortListener = () => reject(abortError())
    options.signal?.addEventListener('abort', abortListener, { once: true })
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
    if (abortListener && options.signal) {
      options.signal.removeEventListener('abort', abortListener)
    }
  }
}

async function readJson<T>(path: string): Promise<T> {
  const text = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '')
  return JSON.parse(text) as T
}

function quoteCmdArg(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./\\~^#-]+$/.test(value)) return value
  return `"${value.replace(/"/g, '""')}"`
}

function commandForNpm(args: string[]): string {
  return ['npm', ...args].map(quoteCmdArg).join(' ')
}

function runCommand(
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<CommandResult> {
  return new Promise((resolvePromise, reject) => {
    const isWindows = process.platform === 'win32'
    const command = isWindows
      ? process.env.ComSpec || 'cmd.exe'
      : file
    const commandArgs = isWindows
      ? ['/d', '/s', '/c', commandForNpm(args)]
      : args
    const child = spawn(command, commandArgs, {
      cwd: options.cwd,
      windowsHide: true,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    let settled = false
    let timedOut = false
    const append = (chunk: Buffer): void => {
      output += chunk.toString('utf8')
      if (output.length > MAX_COMMAND_OUTPUT) output = output.slice(-MAX_COMMAND_OUTPUT)
    }
    const timer = setTimeout(() => {
      timedOut = true
      if (child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        })
      } else {
        child.kill()
      }
    }, options.timeoutMs)
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`命令超时（${Math.round(options.timeoutMs / 1000)} 秒）\n${output}`))
        return
      }
      resolvePromise({ code: code ?? -1, output })
    })
  })
}

function entryFromExports(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const item of value) {
      const entry = entryFromExports(item)
      if (entry) return entry
    }
    return null
  }
  const object = asObject(value)
  if (!object) return null
  for (const key of ['import', 'default', 'node', 'require']) {
    if (key in object) {
      const entry = entryFromExports(object[key])
      if (entry) return entry
    }
  }
  if ('.' in object) return entryFromExports(object['.'])
  return null
}

function resolveEntry(packagePath: string, pkg: PackageJson): string {
  const candidates = new Set<string>()
  const exported = entryFromExports(pkg.exports)
  if (exported) candidates.add(exported)
  if (pkg.module) candidates.add(pkg.module)
  if (pkg.main) candidates.add(pkg.main)
  candidates.add('index.js')
  candidates.add('index.mjs')
  candidates.add('index.cjs')
  for (const candidate of candidates) {
    const full = resolve(packagePath, candidate)
    if (isInside(packagePath, full) && existsSync(full)) return full
  }
  throw new Error(
    '插件没有可加载的 JavaScript 入口（package.json 的 main / exports 或 index.js）'
  )
}

function isEsmEntry(entry: string, pkg: PackageJson): boolean {
  return entry.endsWith('.mjs') || (entry.endsWith('.js') && pkg.type === 'module')
}

export class PluginManager {
  private readonly loaded = new Map<string, LoadedPlugin>()

  constructor(
    private readonly db: HuiDatabase,
    private readonly pluginsDir: string
  ) {}

  async loadEnabled(): Promise<void> {
    await this.ensurePluginsDir()
    const records = this.db.listPlugins().filter((record) => record.enabled)
    await Promise.allSettled(records.map((record) => this.load(record)))
  }

  list(): PluginInfo[] {
    return this.db.listPlugins().map((record) => this.toPublic(record))
  }

  getToolSpecs(): ToolSpec[] {
    const specs: ToolSpec[] = []
    for (const plugin of this.loaded.values()) {
      if (plugin.status !== 'ready') continue
      specs.push(...plugin.tools.map((tool) => tool.spec))
    }
    return specs
  }

  getPromptSectionTexts(sessionId: string): string[] {
    const sections: Array<{ order: number; text: string }> = []
    const variables = new Map<string, string>()
    for (const plugin of this.loaded.values()) {
      if (plugin.status !== 'ready') continue
      for (const [name, provider] of plugin.variables) {
        try {
          const value = provider({ scope: sessionId })
          if (typeof value === 'string') variables.set(name, value)
        } catch (error) {
          console.warn(
            `HuiAgent plugin prompt variable failed (${plugin.record.packageName}/${name}):`,
            error
          )
        }
      }
    }
    for (const plugin of this.loaded.values()) {
      if (plugin.status !== 'ready') continue
      for (const section of plugin.sections) {
        try {
          const raw =
            typeof section.text === 'function'
              ? section.text({ scope: sessionId })
              : section.text
          const text = interpolatePromptVariables(asString(raw).trim(), variables)
          if (!text) continue
          sections.push({
            order: section.order,
            text: `【${plugin.record.name} · ${
              section.kind === 'context' ? 'context:' : ''
            }${section.name}】\n${text}`
          })
        } catch (error) {
          console.warn(
            `HuiAgent plugin prompt section failed (${plugin.record.packageName}/${section.name}):`,
            error
          )
        }
      }
    }
    return sections
      .sort((a, b) => a.order - b.order)
      .map((section) => section.text)
  }

  async installFromDirectory(sourceDir: string): Promise<PluginInfo> {
    await this.ensurePluginsDir()
    const source = resolve(sourceDir)
    const info = await stat(source)
    if (!info.isDirectory()) throw new Error('请选择插件文件夹')
    const packageFile = join(source, 'package.json')
    if (!existsSync(packageFile)) throw new Error('插件文件夹缺少 package.json')
    const pkg = await readJson<PackageJson>(packageFile)
    const packageName = this.requirePackageName(pkg)
    const id = pluginId(packageName)
    const homePath = join(this.pluginsDir, id)
    const packagePath = join(homePath, 'package')

    if (
      isInside(this.pluginsDir, source) ||
      isInside(source, this.pluginsDir) ||
      resolve(source) === resolve(homePath)
    ) {
      throw new Error('不能从 HuiAgent 插件安装目录内再次安装插件')
    }

    await this.removeInstalledFiles(homePath)
    await mkdir(homePath, { recursive: true })
    try {
      await cp(source, packagePath, { recursive: true, force: true })
      await this.ensureDependencies(packagePath, pkg)
      await this.ensureShims(homePath, packagePath)
      const record = this.db.savePlugin({
        id,
        packageName,
        name: this.pluginDisplayName(pkg, packageName),
        version: asString(pkg.version, '0.0.0'),
        description: asString(pkg.description),
        source: 'directory',
        spec: source,
        format: this.detectFormat(pkg),
        homePath,
        packagePath,
        enabled: true
      })
      await this.load(record)
      return this.toPublic(record)
    } catch (error) {
      await this.unloadRuntime(id)
      await this.removeInstalledFiles(homePath)
      this.db.deletePlugin(id)
      throw error
    }
  }

  async installFromRegistry(spec: string): Promise<PluginInfo> {
    const clean = spec.trim()
    if (!clean) throw new Error('请填写 npm 包名或 Git 地址')
    if (!SAFE_SPEC.test(clean)) {
      throw new Error('插件包名包含不支持的字符，只允许 npm/Git 包规格')
    }
    await this.ensurePluginsDir()
    const tempHome = join(this.pluginsDir, `.install-${randomUUID()}`)
    let installedId: string | null = null
    let installedHome: string | null = null
    await mkdir(tempHome, { recursive: true })
    try {
      await writeFile(
        join(tempHome, 'package.json'),
        JSON.stringify({ name: 'huiagent-plugin-install', private: true }, null, 2)
      )
      await this.npmInstall(tempHome, clean)
      const installed = await this.findInstalledPackage(tempHome, clean)
      const packageName = this.requirePackageName(installed.pkg)
      const id = pluginId(packageName)
      installedId = id
      const homePath = join(this.pluginsDir, id)
      installedHome = homePath
      const finalPackagePath = join(homePath, 'node_modules', ...packageName.split('/'))
      await this.removeInstalledFiles(homePath)
      await mkdir(dirname(homePath), { recursive: true })
      await rename(tempHome, homePath)
      await this.ensureShims(homePath, finalPackagePath)
      const record = this.db.savePlugin({
        id,
        packageName,
        name: this.pluginDisplayName(installed.pkg, packageName),
        version: asString(installed.pkg.version, '0.0.0'),
        description: asString(installed.pkg.description),
        source: 'registry',
        spec: clean,
        format: this.detectFormat(installed.pkg),
        homePath,
        packagePath: finalPackagePath,
        enabled: true
      })
      await this.load(record)
      return this.toPublic(record)
    } catch (error) {
      if (installedId) await this.unloadRuntime(installedId)
      await rm(tempHome, { recursive: true, force: true }).catch(() => undefined)
      if (installedHome) {
        await this.removeInstalledFiles(installedHome).catch(() => undefined)
      }
      if (installedId) this.db.deletePlugin(installedId)
      throw error
    }
  }

  async setEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    const record = this.db.getPlugin(id)
    if (!record) throw new Error('插件不存在')
    if (!enabled) {
      await this.unloadRuntime(id)
      const updated = this.db.setPluginEnabled(id, false)
      return this.toPublic(updated)
    }
    const updated = this.db.setPluginEnabled(id, true)
    await this.load(updated)
    return this.toPublic(updated)
  }

  async reload(id: string): Promise<PluginInfo> {
    const record = this.db.getPlugin(id)
    if (!record) throw new Error('插件不存在')
    if (!record.enabled) throw new Error('插件已停用，请先启用')
    await this.load(record)
    return this.toPublic(record)
  }

  async remove(id: string): Promise<void> {
    const record = this.db.getPlugin(id)
    if (!record) throw new Error('插件不存在')
    await this.unloadRuntime(id)
    await this.removeInstalledFiles(record.homePath)
    this.db.deletePlugin(id)
  }

  async closeAll(): Promise<void> {
    const ids = [...this.loaded.keys()]
    await Promise.allSettled(ids.map((id) => this.unloadRuntime(id)))
  }

  private async load(record: PluginRecord): Promise<LoadedPlugin> {
    await this.unloadRuntime(record.id)
    const loaded: LoadedPlugin = {
      record,
      status: 'loading',
      lastError: null,
      tools: [],
      sections: [],
      variables: new Map(),
      disposers: []
    }
    this.loaded.set(record.id, loaded)
    if (!record.enabled) {
      loaded.status = 'error'
      loaded.lastError = '插件已停用'
      return loaded
    }
    try {
      if (!existsSync(record.packagePath)) {
        throw new Error(`插件文件不存在：${record.packagePath}`)
      }
      const pkg = await readJson<PackageJson>(join(record.packagePath, 'package.json'))
      const entry = resolveEntry(record.packagePath, pkg)
      await this.ensureShims(record.homePath, record.packagePath)
      const module = await this.importPlugin(entry, pkg)
      const context = this.createContext(record, loaded)
      const disposer = await this.applyPlugin(module, context)
      if (disposer) loaded.disposers.push(disposer)
      loaded.status = 'ready'
      loaded.lastError = null
    } catch (error) {
      loaded.status = 'error'
      loaded.lastError = this.describeError(error)
      await this.dispose(loaded)
      loaded.tools.length = 0
      loaded.sections.length = 0
    }
    return loaded
  }

  private async importPlugin(entry: string, pkg: PackageJson): Promise<Record<string, unknown>> {
    if (isEsmEntry(entry, pkg)) {
      const url = `${pathToFileURL(entry).href}?huiagent=${Date.now()}`
      return (await import(url)) as Record<string, unknown>
    }
    const require = createRequire(entry)
    delete require.cache[entry]
    return require(entry) as Record<string, unknown>
  }

  private async applyPlugin(
    module: Record<string, unknown>,
    context: Record<string, unknown>
  ): Promise<(() => void | Promise<void>) | null> {
    this.assertRequiredServices(module, context)
    const direct = module.apply
    if (typeof direct === 'function') {
      const result = await direct(context)
      return typeof result === 'function' ? (result as () => void | Promise<void>) : null
    }
    const fallback = module.default
    if (typeof fallback === 'function') {
      try {
        const result = await (fallback as (ctx: unknown) => unknown)(context)
        return typeof result === 'function' ? (result as () => void | Promise<void>) : null
      } catch (error) {
        if (!(error instanceof Error) || !/without 'new'/.test(error.message)) throw error
        const instance = new (fallback as new (ctx: unknown) => unknown)(context)
        const disposable = asObject(instance)
        if (disposable && typeof disposable.dispose === 'function') {
          return disposable.dispose as () => void | Promise<void>
        }
        return null
      }
    }
    const object = asObject(fallback)
    if (object && typeof object.apply === 'function') {
      const result = await (object.apply as (ctx: unknown) => unknown)(context)
      return typeof result === 'function' ? (result as () => void | Promise<void>) : null
    }
    throw new Error('插件没有导出 apply 函数，也不是可实例化的 Cordis 插件')
  }

  private assertRequiredServices(
    module: Record<string, unknown>,
    context: Record<string, unknown>
  ): void {
    const fallback = module.default
    const fallbackObject = asObject(fallback)
    const inject =
      module.inject ??
      (typeof fallback === 'function'
        ? (fallback as unknown as { inject?: unknown }).inject
        : fallbackObject?.inject)
    const { required } = declaredServices(inject)
    const get = context.get as (name: string) => unknown
    const missing = required.filter((name) => get(name) === undefined)
    if (missing.length > 0) {
      throw new Error(`插件声明需要 HuiAgent 尚未提供的 DSH 服务：${missing.join(', ')}`)
    }
  }

  private createContext(
    record: PluginRecord,
    loaded: LoadedPlugin
  ): Record<string, unknown> {
    const registerDisposer = (disposer: () => void | Promise<void>): (() => void) => {
      loaded.disposers.push(disposer)
      return disposer
    }

    const tools = {
      register: (definition: unknown): (() => void) => {
        const def = asObject(definition)
        if (!def || typeof def.name !== 'string' || typeof def.execute !== 'function') {
          throw new Error('ctx.tools.register 需要包含 name 和 execute 的工具定义')
        }
        const rawName = def.name.trim()
        if (loaded.tools.some((tool) => tool.rawName === rawName)) {
          throw new Error(`插件工具 "${rawName}" 重复注册`)
        }
        const tool = this.createTool(record, def as unknown as RegisteredToolDefinition)
        loaded.tools.push(tool)
        return registerDisposer(() => {
          const index = loaded.tools.indexOf(tool)
          if (index >= 0) loaded.tools.splice(index, 1)
        }) as () => void
      },
      presentAs: () => () => undefined,
      restrict: () => undefined,
      guard: () => () => undefined,
      get: (name: string) => {
        const found = loaded.tools.find((tool) => tool.rawName === name)
        return found?.spec
      },
      schemas: () =>
        loaded.tools.map((tool) => ({
          name: tool.spec.name,
          description: tool.spec.description,
          parameters: tool.spec.inputSchema
        })),
      execute: async () => {
        throw new Error('插件不能通过 ctx.tools.execute 递归调用 HuiAgent 工具')
      }
    }

    const addPromptSection = (
      kind: PluginPromptSection['kind'],
      input: unknown
    ): (() => void) => {
      const value = asObject(input)
      if (!value || typeof value.name !== 'string' || !value.name.trim()) {
        throw new Error(`systemPrompt.${kind} 需要 name`)
      }
      if (value.complete === true) {
        throw new Error('HuiAgent 暂不支持 systemPrompt complete 模式')
      }
      const text = value.text
      if (typeof text !== 'string' && typeof text !== 'function') {
        throw new Error(`systemPrompt.${kind} 需要 text 字符串或函数`)
      }
      const order = typeof value.order === 'number' ? value.order : 0
      if (!Number.isFinite(order)) {
        throw new Error(`systemPrompt.${kind} 的 order 必须是有限数字`)
      }
      const name = value.name.trim()
      if (loaded.sections.some((item) => item.kind === kind && item.name === name)) {
        throw new Error(`systemPrompt.${kind} 重复注册：${name}`)
      }
      const section: PluginPromptSection = {
        kind,
        name,
        order,
        text: text as PluginPromptSection['text']
      }
      loaded.sections.push(section)
      return registerDisposer(() => {
        const index = loaded.sections.indexOf(section)
        if (index >= 0) loaded.sections.splice(index, 1)
      }) as () => void
    }

    const systemPrompt = {
      section: (input: unknown) => addPromptSection('section', input),
      context: (input: unknown) => addPromptSection('context', input),
      variable: (name: unknown, provider: unknown): (() => void) => {
        if (typeof name !== 'string' || !/^[a-z][a-z0-9_]*$/.test(name)) {
          throw new Error('systemPrompt.variable 名称必须匹配 [a-z][a-z0-9_]*')
        }
        if (typeof provider !== 'function') {
          throw new Error('systemPrompt.variable 需要函数 provider')
        }
        if (loaded.variables.has(name)) {
          throw new Error(`systemPrompt.variable 重复注册：${name}`)
        }
        loaded.variables.set(name, provider as (context: { scope: unknown }) => unknown)
        return registerDisposer(() => {
          loaded.variables.delete(name)
        }) as () => void
      },
      getSectionOrder: (name: string): number => {
        const section = loaded.sections.find((item) => item.name === name)
        return section?.order ?? 0
      },
      tools: (provider: unknown): (() => void) => {
        if (typeof provider !== 'function') return () => undefined
        return registerDisposer(() => undefined) as () => void
      }
    }

    const logger = {
      info: (...args: unknown[]) => console.info(`[plugin:${record.packageName}]`, ...args),
      warn: (...args: unknown[]) => console.warn(`[plugin:${record.packageName}]`, ...args),
      error: (...args: unknown[]) => console.error(`[plugin:${record.packageName}]`, ...args),
      debug: (...args: unknown[]) => console.debug(`[plugin:${record.packageName}]`, ...args)
    }

    const effect = (callback: unknown): (() => void) => {
      if (typeof callback !== 'function') return () => undefined
      const result = (callback as () => unknown)()
      if (typeof result === 'function') {
        return registerDisposer(result as () => void | Promise<void>) as () => void
      }
      return () => undefined
    }

    const listeners = new Map<string, Set<(...args: unknown[]) => unknown>>()
    const on = (event: string, listener: unknown): (() => void) => {
      if (typeof listener !== 'function') return () => undefined
      const set = listeners.get(event) ?? new Set()
      set.add(listener as (...args: unknown[]) => unknown)
      listeners.set(event, set)
      return registerDisposer(() => {
        set.delete(listener as (...args: unknown[]) => unknown)
      }) as () => void
    }
    const emit = (event: string, ...args: unknown[]): void => {
      for (const listener of listeners.get(event) ?? []) {
        try {
          listener(...args)
        } catch (error) {
          console.warn(`[plugin:${record.packageName}] event listener failed:`, error)
        }
      }
    }

    const unsupported = (service: string): (() => never) => {
      return () => {
        throw new Error(`插件使用了 HuiAgent 尚未支持的 DSH 服务：${service}`)
      }
    }

    const connection = {
      fetch: {
        register: unsupported('connection.fetch.register')
      }
    }

    const commands = {
      register: unsupported('commands.register')
    }

    const get = (name: string): unknown => {
      if (name === 'tools') return tools
      if (name === 'systemPrompt') return systemPrompt
      if (name === 'logger') return logger
      if (name === 'connection') return connection
      if (name === 'commands') return commands
      return undefined
    }

    const context: Record<string, unknown> = {
      tools,
      systemPrompt,
      logger,
      effect,
      on,
      emit,
      connection,
      commands,
      get
    }
    context.inject = (deps: unknown, callback: unknown): unknown => {
      const { required } = declaredServices(deps)
      const missing = required.filter((name) => get(name) === undefined)
      if (missing.length > 0) {
        throw new Error(`插件需要 HuiAgent 尚未提供的 DSH 服务：${missing.join(', ')}`)
      }
      return typeof callback === 'function'
        ? (callback as (ctx: unknown) => unknown)(context)
        : undefined
    }
    return context
  }

  private createTool(record: PluginRecord, def: RegisteredToolDefinition): LoadedTool {
    const toolName = def.name.trim()
    if (!toolName) throw new Error('插件工具名不能为空')
    const providerName = makePluginToolName(record.id, toolName)
    const inputSchema = pluginInputSchema(
      def.parameters ?? def.inputSchema ?? def.schema
    )
    const definition = def
    const spec: ToolSpec = {
      name: providerName,
      displayName: `${record.name} / ${toolName}`,
      description: asString(def.description, `来自插件 ${record.name} 的工具`),
      source: 'plugin',
      risk: 'execute',
      approval: 'always',
      inputSchema,
      describeInput: (input) => {
        try {
          const text = JSON.stringify(input)
          return text.length > 800 ? `${text.slice(0, 800)}…` : text
        } catch {
          return String(input)
        }
      },
      execute: async (input, context) => {
        const timeout = definition.timeoutMs && definition.timeoutMs > 0
          ? definition.timeoutMs
          : PLUGIN_TOOL_TIMEOUT_MS
        const controller = new AbortController()
        const forwardAbort = (): void => controller.abort()
        if (context?.signal?.aborted) controller.abort()
        else {
          context?.signal?.addEventListener('abort', forwardAbort, { once: true })
        }
        let value: unknown
        try {
          value = await withTimeout(
            Promise.resolve(
              definition.execute(input, { signal: controller.signal })
            ),
            timeout,
            `插件工具 ${toolName} 调用超时`,
            {
              signal: context?.signal,
              onTimeout: () => controller.abort()
            }
          )
        } finally {
          context?.signal?.removeEventListener('abort', forwardAbort)
        }
        if (definition.output?.render) {
          try {
            return renderContent(await definition.output.render(input, value))
          } catch (error) {
            console.warn(`[plugin:${record.packageName}] render failed:`, error)
          }
        }
        return renderContent(value)
      }
    }
    return {
      rawName: toolName,
      spec,
      info: {
        name: providerName,
        displayName: `${record.name} / ${toolName}`,
        description: asString(def.description)
      }
    }
  }

  private toPublic(record: PluginRecord): PluginInfo {
    const runtime = this.loaded.get(record.id)
    return {
      id: record.id,
      packageName: record.packageName,
      name: record.name,
      version: record.version,
      description: record.description,
      source: record.source,
      spec: record.spec,
      format: record.format,
      enabled: record.enabled,
      status: record.enabled ? (runtime?.status ?? 'loading') : 'disabled',
      lastError: runtime?.lastError ?? null,
      tools: runtime?.tools.map((tool) => tool.info) ?? [],
      promptSections: runtime?.sections.map((section) => section.name) ?? [],
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    }
  }

  private async unloadRuntime(id: string): Promise<void> {
    const loaded = this.loaded.get(id)
    if (!loaded) return
    await this.dispose(loaded)
    this.loaded.delete(id)
  }

  private async dispose(loaded: LoadedPlugin): Promise<void> {
    for (const disposer of [...loaded.disposers].reverse()) {
      try {
        await disposer()
      } catch (error) {
        console.warn(`[plugin:${loaded.record.packageName}] dispose failed:`, error)
      }
    }
    loaded.disposers.length = 0
  }

  private async ensurePluginsDir(): Promise<void> {
    await mkdir(this.pluginsDir, { recursive: true })
  }

  private async ensureShims(homePath: string, packagePath: string): Promise<void> {
    for (const [name, source, commonJsSource, packageJson] of [
      ['dsh-tools', DSH_TOOLS_SHIM, DSH_TOOLS_CJS_SHIM, DSH_TOOLS_SHIM_PACKAGE],
      ['cordis', CORDIS_SHIM, CORDIS_CJS_SHIM, CORDIS_SHIM_PACKAGE]
    ] as const) {
      const target = join(homePath, 'node_modules', '@deepseek-ai', name)
      const shadow = join(packagePath, 'node_modules', '@deepseek-ai', name)
      await rm(shadow, { recursive: true, force: true }).catch(() => undefined)
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'package.json'), packageJson)
      await writeFile(join(target, 'index.js'), source)
      await writeFile(join(target, 'index.cjs'), commonJsSource)
    }
  }

  private async ensureDependencies(packagePath: string, pkg: PackageJson): Promise<void> {
    if (existsSync(join(packagePath, 'node_modules'))) return
    const dependencies = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.optionalDependencies ?? {})
    }
    if (Object.keys(dependencies).length === 0) return
    await this.npmInstall(packagePath)
  }

  private async npmInstall(cwd: string, spec?: string): Promise<void> {
    const args = [
      'install',
      '--omit=dev',
      '--legacy-peer-deps',
      '--no-audit',
      '--no-fund',
      '--ignore-scripts',
      '--loglevel=error'
    ]
    if (spec) args.push(spec)
    const cache = join(this.pluginsDir, '.npm-cache')
    await mkdir(cache, { recursive: true })
    const result = await runCommand('npm', args, {
      cwd,
      timeoutMs: PLUGIN_INSTALL_TIMEOUT_MS,
      env: {
        ...process.env,
        npm_config_cache: cache,
        npm_config_legacy_peer_deps: 'true',
        npm_config_audit: 'false',
        npm_config_fund: 'false',
        npm_config_ignore_scripts: 'true'
      }
    })
    if (result.code !== 0) {
      throw new Error(
        `插件依赖安装失败（npm 退出码 ${result.code}）。请确认已安装 Node.js/npm 且网络可用。\n${result.output.slice(-4000)}`
      )
    }
  }

  private async findInstalledPackage(
    homePath: string,
    spec: string
  ): Promise<{ pkg: PackageJson; path: string }> {
    const host = await readJson<PackageJson>(join(homePath, 'package.json'))
    const dependencies = Object.keys(host.dependencies ?? {})
    const candidates: Array<{ pkg: PackageJson; path: string }> = []
    for (const name of dependencies) {
      const path = packagePathFor(homePath, name)
      if (!existsSync(join(path, 'package.json'))) continue
      const pkg = await readJson<PackageJson>(join(path, 'package.json'))
      candidates.push({ pkg, path })
    }
    if (candidates.length === 0) {
      throw new Error(`npm 已执行，但没有找到安装后的插件包（${spec}）`)
    }
    const preferredName = specPackageName(spec)
    return (
      candidates.find((item) => item.pkg.dsh) ??
      candidates.find((item) => item.pkg.name === preferredName) ??
      candidates[0]!
    )
  }

  private requirePackageName(pkg: PackageJson): string {
    if (!pkg.name || typeof pkg.name !== 'string') {
      throw new Error('插件 package.json 缺少 name')
    }
    return pkg.name
  }

  private detectFormat(pkg: PackageJson): PluginFormat {
    return pkg.dsh ? 'dsh' : 'huiagent'
  }

  private pluginDisplayName(pkg: PackageJson, packageName: string): string {
    const dsh = asObject(pkg.dsh)
    const title = dsh?.title
    if (typeof title === 'string' && title.trim()) return title.trim()
    if (typeof pkg.displayName === 'string' && pkg.displayName.trim()) {
      return pkg.displayName.trim()
    }
    return packageName
  }

  private async removeInstalledFiles(homePath: string): Promise<void> {
    if (!isInside(this.pluginsDir, homePath)) {
      throw new Error(`拒绝删除插件目录之外的路径：${homePath}`)
    }
    await rm(homePath, { recursive: true, force: true })
  }

  private describeError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error)
    if (/@deepseek-ai\/dsh-|Cannot find package '@deepseek-ai\/dsh-/.test(message)) {
      return `该插件依赖 HuiAgent 尚未提供的 DSH 运行时服务，当前只能兼容使用 tools / systemPrompt 的 DSH 插件。${message}`
    }
    return message
  }
}

function specPackageName(spec: string): string {
  const clean = spec.replace(/^(npm:|github:|git\+)/, '')
  if (clean.startsWith('@')) {
    const slash = clean.indexOf('/')
    if (slash < 0) return clean
    const at = clean.indexOf('@', slash)
    return at < 0 ? clean : clean.slice(0, at)
  }
  const at = clean.indexOf('@')
  return at < 0 ? clean : clean.slice(0, at)
}
