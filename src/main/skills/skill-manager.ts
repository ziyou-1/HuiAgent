import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat
} from 'node:fs/promises'
import {
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep
} from 'node:path'
import { load as parseYaml } from 'js-yaml'
import type {
  GitHubSkillInstallInput,
  SkillInfo,
  SkillSource,
  SkillStatus
} from '@shared/contracts'
import {
  COMMAND_TIMEOUT_MS,
  MAX_COMMAND_OUTPUT,
  MAX_FILE_BYTES,
  PLUGIN_INSTALL_TIMEOUT_MS
} from '@shared/defaults'
import type { HuiDatabase, SkillRecord } from '../db/database'
import type { ToolSpec } from '../tools/types'
import { abortError, terminateProcessTree } from '../runtime/process'

const SKILL_FILENAME = 'SKILL.md'
const MAX_SKILL_FILE_BYTES = 256 * 1024
const MAX_SKILL_DESCRIPTION_CHARS = 2_000
const MAX_CATALOG_DESCRIPTION_CHARS = 240
const MAX_SCRIPT_ARGS = 32
const MAX_SCRIPT_ARG_CHARS = 2_048
const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const IGNORED_ENTRIES = new Set([
  '.git',
  '.cache',
  '.pytest_cache',
  '.venv',
  'node_modules',
  '__pycache__',
  '.DS_Store'
])
const RESOURCE_DIRECTORIES = new Set(['references', 'assets', 'scripts'])
const SCRIPT_EXTENSIONS = new Set(['.py', '.js', '.mjs', '.ps1'])

interface SkillDocument {
  name: string
  description: string
  body: string
}

interface LoadedSkill {
  record: SkillRecord
  status: SkillStatus
  lastError: string | null
  document: string
  references: string[]
  assets: string[]
  scripts: string[]
}

interface ProcessResult {
  code: number
  stdout: string
  stderr: string
  output: string
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function requiredText(
  input: Record<string, unknown>,
  key: string
): string {
  const value = input[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`缺少 ${key}`)
  }
  return value.trim()
}

function optionalText(
  input: Record<string, unknown>,
  key: string
): string {
  return typeof input[key] === 'string' ? input[key].trim() : ''
}

function pathWithin(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return (
    rel === '' ||
    (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`))
  )
}

function pathStrictlyWithin(root: string, target: string): boolean {
  return resolve(root) !== resolve(target) && pathWithin(root, target)
}

function normalizeRelativePath(value: string): string {
  const normalized = value.trim().replace(/\\/g, '/')
  if (
    !normalized ||
    isAbsolute(normalized) ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.startsWith('/')
  ) {
    throw new Error('资源路径必须是技能目录内的相对路径')
  }
  const segments = normalized.split('/').filter(Boolean)
  if (segments.length === 0 || segments.some((segment) => segment === '..')) {
    throw new Error('资源路径不能包含上级目录')
  }
  return segments.join('/')
}

function normalizeSkillSubdir(value: string): string {
  if (!value.trim()) return ''
  return normalizeRelativePath(value)
}

function normalizeGitRef(value: string): string {
  const ref = value.trim()
  if (!ref) return ''
  if (ref.length > 100 || ref.startsWith('-') || /[\0\r\n]/.test(ref)) {
    throw new Error('Git 分支或标签名称不合法')
  }
  return ref
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function ensureDirectory(path: string): Promise<void> {
  const info = await stat(path)
  if (!info.isDirectory()) throw new Error(`目标不是目录：${path}`)
}

async function readSkillDocument(rootPath: string): Promise<SkillDocument> {
  const skillFile = join(rootPath, SKILL_FILENAME)
  const fileInfo = await lstat(skillFile).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('技能文件夹缺少 SKILL.md', { cause: error })
    }
    throw error
  })
  if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) {
    throw new Error('SKILL.md 必须是普通文件，不能是符号链接')
  }
  if (fileInfo.size > MAX_SKILL_FILE_BYTES) {
    throw new Error('SKILL.md 超过 256 KiB')
  }
  return parseSkillMarkdown(await readFile(skillFile, 'utf8'))
}

async function findSkillCandidates(
  rootPath: string,
  maxDepth = 3
): Promise<string[]> {
  const candidates: string[] = []
  const walk = async (
    path: string,
    relativePath: string,
    depth: number
  ): Promise<void> => {
    if (depth > maxDepth || candidates.length >= 20) return
    const entries = await readdir(path, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (candidates.length >= 20 || !entry.isDirectory()) continue
      if (IGNORED_ENTRIES.has(entry.name)) continue
      const child = join(path, entry.name)
      const childRelative = relativePath
        ? `${relativePath}/${entry.name}`
        : entry.name
      if (existsSync(join(child, SKILL_FILENAME))) {
        candidates.push(childRelative)
        continue
      }
      await walk(child, childRelative, depth + 1)
    }
  }
  await walk(rootPath, '', 0)
  return candidates
}

export function parseSkillMarkdown(raw: string): SkillDocument {
  const text = raw.replace(/^\uFEFF/, '')
  const lines = text.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') {
    throw new Error('SKILL.md 必须以 YAML frontmatter 开头')
  }
  const end = lines.findIndex(
    (line, index) => index > 0 && line.trim() === '---'
  )
  if (end < 0) throw new Error('SKILL.md 的 YAML frontmatter 没有结束标记')

  let metadata: unknown
  try {
    metadata = parseYaml(lines.slice(1, end).join('\n'))
  } catch (error) {
    throw new Error(`SKILL.md frontmatter 解析失败：${describeError(error)}`, {
      cause: error
    })
  }
  const frontmatter = asObject(metadata)
  if (!frontmatter) throw new Error('SKILL.md frontmatter 必须是对象')

  const name = asString(frontmatter.name).trim()
  if (!SKILL_NAME_PATTERN.test(name)) {
    throw new Error(
      '技能 name 必须是 1-64 位小写字母、数字、点、下划线或连字符'
    )
  }
  const description = asString(frontmatter.description).trim()
  if (!description) throw new Error('技能 description 不能为空')
  if (description.length > MAX_SKILL_DESCRIPTION_CHARS) {
    throw new Error(`技能 description 不能超过 ${MAX_SKILL_DESCRIPTION_CHARS} 字符`)
  }
  const body = lines.slice(end + 1).join('\n').trim()
  if (!body) throw new Error('SKILL.md 正文不能为空')
  return { name, description, body }
}

export function normalizeGitHubRepo(value: string): {
  cloneUrl: string
} {
  const clean = value.trim()
  if (!clean) throw new Error('请填写 GitHub 仓库')

  let owner: string
  let repo: string
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(clean)) {
    const parts = clean.split('/')
    owner = parts[0] ?? ''
    repo = parts[1] ?? ''
  } else {
    let url: URL
    try {
      url = new URL(clean)
    } catch {
      throw new Error('GitHub 地址格式不正确')
    }
    if (url.protocol !== 'https:') throw new Error('GitHub 地址必须使用 HTTPS')
    if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
      throw new Error('目前只支持 github.com 仓库')
    }
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length !== 2) {
      throw new Error('仓库地址不能包含子路径，请把子目录填写到“子目录”字段')
    }
    owner = parts[0] ?? ''
    repo = parts[1] ?? ''
  }

  repo = repo.replace(/\.git$/i, '')
  if (
    !owner ||
    !repo ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    /[^\w.-]/.test(owner) ||
    /[^\w.-]/.test(repo)
  ) {
    throw new Error('GitHub 仓库名称不合法')
  }
  return {
    cloneUrl: `https://github.com/${owner}/${repo}.git`
  }
}

async function runProcess(
  file: string,
  args: string[],
  options: {
    cwd: string
    timeoutMs: number
    env?: NodeJS.ProcessEnv
    maxOutputChars?: number
    signal?: AbortSignal
  }
): Promise<ProcessResult> {
  return new Promise((resolvePromise, reject) => {
    if (options.signal?.aborted) {
      reject(abortError())
      return
    }
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let abortListener: (() => void) | null = null
    const outputLimit = options.maxOutputChars ?? MAX_COMMAND_OUTPUT
    const append = (current: string, chunk: Buffer): string => {
      const next = current + chunk.toString('utf8')
      return next.length > outputLimit
        ? next.slice(0, outputLimit)
        : next
    }
    const timer = setTimeout(() => {
      timedOut = true
      terminateProcessTree(child)
    }, options.timeoutMs)

    const cleanup = (): void => {
      clearTimeout(timer)
      if (abortListener && options.signal) {
        options.signal.removeEventListener('abort', abortListener)
      }
    }
    abortListener = () => {
      if (settled) return
      settled = true
      cleanup()
      terminateProcessTree(child)
      reject(abortError())
    }
    options.signal?.addEventListener('abort', abortListener, { once: true })

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk)
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      if (timedOut) {
        reject(
          new Error(
            `进程执行超时（${Math.round(options.timeoutMs / 1000)} 秒）\n${stdout}${stderr}`
          )
        )
        return
      }
      resolvePromise({
        code: code ?? -1,
        stdout,
        stderr,
        output: `${stdout}${stderr}`
      })
    })
  })
}

export class SkillManager {
  private readonly loaded = new Map<string, LoadedSkill>()

  constructor(
    private readonly db: HuiDatabase,
    private readonly skillsDir: string,
    private readonly scriptTimeoutMs = COMMAND_TIMEOUT_MS
  ) {}

  async loadEnabled(): Promise<void> {
    await this.ensureSkillsDir()
    const records = this.db.listSkills()
    await Promise.all(records.map((record) => this.load(record)))
  }

  list(): SkillInfo[] {
    return this.db.listSkills().map((record) => this.toPublic(record))
  }

  getPromptSectionText(): string {
    const ready = this.readySkills()
    if (ready.length === 0) return ''
    return [
      '## 可用技能',
      '以下技能只在任务匹配时使用。先调用 load_skill 获取完整说明，再按需读取资源或运行脚本。',
      ...ready.map(
        (skill) =>
          `- ${skill.record.name}: ${truncate(
            skill.record.description.replace(/\s+/g, ' '),
            MAX_CATALOG_DESCRIPTION_CHARS
          )}`
      )
    ].join('\n')
  }

  getToolSpecs(): ToolSpec[] {
    if (this.readySkills().length === 0) return []
    return [
      this.createLoadTool(),
      this.createReadResourceTool(),
      this.createRunScriptTool()
    ]
  }

  async installFromDirectory(sourceDir: string): Promise<SkillInfo> {
    await this.ensureSkillsDir()
    const source = resolve(sourceDir)
    if (
      pathWithin(this.skillsDir, source) ||
      pathWithin(source, this.skillsDir)
    ) {
      throw new Error('不能从 HuiAgent 技能目录内安装，也不能选择其上级目录')
    }
    await ensureDirectory(source)
    const document = await readSkillDocument(source)
    return this.installPrepared(source, document, 'directory', source)
  }

  async installFromGitHub(input: GitHubSkillInstallInput): Promise<SkillInfo> {
    await this.ensureSkillsDir()
    const repo = asString(input.repo).trim()
    const ref = normalizeGitRef(asString(input.ref))
    const subdir = normalizeSkillSubdir(asString(input.subdir))
    const { cloneUrl } = normalizeGitHubRepo(repo)
    const work = join(this.skillsDir, `.install-${randomUUID()}`)
    const checkout = join(work, 'checkout')
    await mkdir(work, { recursive: true })
    try {
      const args = ['clone', '--depth', '1']
      if (ref) args.push('--branch', ref)
      args.push(cloneUrl, checkout)
      const cloned = await runProcess('git', args, {
        cwd: work,
        timeoutMs: PLUGIN_INSTALL_TIMEOUT_MS
      }).catch((error: unknown) => {
        throw new Error(
          `GitHub 技能克隆失败，请确认已安装 Git 且网络可用：${describeError(error)}`
        )
      })
      if (cloned.code !== 0) {
        throw new Error(
          `GitHub 技能克隆失败（git 退出码 ${cloned.code}）\n${cloned.output.slice(-4_000)}`
        )
      }

      const source = subdir ? resolve(checkout, ...subdir.split('/')) : checkout
      if (!pathWithin(checkout, source)) {
        throw new Error('技能子目录超出仓库范围')
      }
      await ensureDirectory(source)
      if (!existsSync(join(source, SKILL_FILENAME))) {
        const candidates = subdir ? [] : await findSkillCandidates(checkout)
        throw new Error(
          candidates.length > 0
            ? `仓库根目录缺少 SKILL.md，请从子目录字段选择一个：${candidates.join('、')}`
            : '所选目录缺少 SKILL.md'
        )
      }
      const document = await readSkillDocument(source)
      const spec = `${repo}${ref ? `#${ref}` : ''}${subdir ? `:${subdir}` : ''}`
      return await this.installPrepared(source, document, 'github', spec)
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async setEnabled(id: string, enabled: boolean): Promise<SkillInfo> {
    const record = this.db.getSkill(id)
    if (!record) throw new Error('技能不存在')
    const updated = this.db.setSkillEnabled(id, enabled)
    await this.load(updated)
    return this.toPublic(updated)
  }

  async reload(id: string): Promise<SkillInfo> {
    const record = this.db.getSkill(id)
    if (!record) throw new Error('技能不存在')
    await this.load(record)
    return this.toPublic(record)
  }

  async remove(id: string): Promise<void> {
    const record = this.db.getSkill(id)
    if (!record) throw new Error('技能不存在')
    if (!pathStrictlyWithin(this.skillsDir, record.rootPath)) {
      throw new Error(`拒绝删除技能目录之外的路径：${record.rootPath}`)
    }
    await rm(record.rootPath, { recursive: true, force: true })
    this.db.deleteSkill(id)
    this.loaded.delete(id)
  }

  private readySkills(): LoadedSkill[] {
    return [...this.loaded.values()]
      .filter((skill) => skill.status === 'ready')
      .sort((left, right) => left.record.name.localeCompare(right.record.name))
  }

  private async load(record: SkillRecord): Promise<void> {
    let document = ''
    let references: string[] = []
    let assets: string[] = []
    let scripts: string[] = []
    let lastError: string | null = null
    try {
      if (!pathStrictlyWithin(this.skillsDir, record.rootPath)) {
        throw new Error('技能目录不在 HuiAgent 管理范围内')
      }
      await ensureDirectory(record.rootPath)
      const parsed = await readSkillDocument(record.rootPath)
      if (parsed.name !== record.name) {
        throw new Error(
          `SKILL.md 名称已变为“${parsed.name}”，请重新安装该技能`
        )
      }
      document = parsed.body
      references = await this.listResourceFiles(record.rootPath, 'references')
      assets = await this.listResourceFiles(record.rootPath, 'assets')
      scripts = await this.listResourceFiles(record.rootPath, 'scripts')
    } catch (error) {
      lastError = describeError(error)
    }
    this.loaded.set(record.id, {
      record,
      status: lastError ? (record.enabled ? 'error' : 'disabled') : record.enabled ? 'ready' : 'disabled',
      lastError,
      document,
      references,
      assets,
      scripts
    })
  }

  private async installPrepared(
    source: string,
    document: SkillDocument,
    sourceType: SkillSource,
    spec: string
  ): Promise<SkillInfo> {
    await this.ensureSkillsDir()
    const existing = this.db.getSkillByName(document.name)
    const staging = join(this.skillsDir, `.stage-${randomUUID()}`)
    try {
      await this.copySkillTree(source, staging)
      const target = join(this.skillsDir, document.name)
      if (!pathStrictlyWithin(this.skillsDir, target)) {
        throw new Error('技能安装目标超出 Skills 目录')
      }
      await this.replaceDirectory(staging, target)
      const record = this.db.saveSkill({
        id: existing?.id ?? document.name,
        name: document.name,
        description: document.description,
        source: sourceType,
        spec,
        rootPath: target,
        enabled: existing?.enabled ?? true
      })
      await this.load(record)
      return this.toPublic(record)
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }

  private async replaceDirectory(
    staging: string,
    target: string
  ): Promise<void> {
    const backup = join(this.skillsDir, `.backup-${randomUUID()}`)
    const hadTarget = existsSync(target)
    if (hadTarget) await rename(target, backup)
    try {
      await rename(staging, target)
      if (hadTarget) {
        await rm(backup, { recursive: true, force: true }).catch(() => undefined)
      }
    } catch (error) {
      if (hadTarget && !existsSync(target)) {
        await rename(backup, target).catch(() => undefined)
      }
      throw error
    }
  }

  private async copySkillTree(source: string, destination: string): Promise<void> {
    await mkdir(destination, { recursive: true })
    const entries = await readdir(source, { withFileTypes: true })
    for (const entry of entries) {
      if (IGNORED_ENTRIES.has(entry.name)) continue
      const from = join(source, entry.name)
      const to = join(destination, entry.name)
      if (entry.isSymbolicLink()) {
        throw new Error(`技能目录不能包含符号链接：${from}`)
      }
      if (entry.isDirectory()) {
        await this.copySkillTree(from, to)
      } else if (entry.isFile()) {
        await copyFile(from, to)
      } else {
        throw new Error(`技能目录包含不支持的文件类型：${from}`)
      }
    }
  }

  private async listResourceFiles(
    rootPath: string,
    directory: string
  ): Promise<string[]> {
    const current = join(rootPath, directory)
    if (!existsSync(current)) return []
    const info = await lstat(current)
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`${directory} 必须是普通目录`)
    }
    const files: string[] = []
    const walk = async (path: string): Promise<void> => {
      const entries = await readdir(path, { withFileTypes: true })
      for (const entry of entries) {
        if (IGNORED_ENTRIES.has(entry.name)) continue
        const fullPath = join(path, entry.name)
        if (entry.isSymbolicLink()) {
          throw new Error(`技能资源不能包含符号链接：${fullPath}`)
        }
        if (entry.isDirectory()) {
          await walk(fullPath)
        } else if (entry.isFile()) {
          files.push(relative(rootPath, fullPath).split(sep).join('/'))
        }
      }
    }
    await walk(current)
    return files.sort()
  }

  private requireReady(name: string): LoadedSkill {
    const skill = this.loaded.get(name)
    if (!skill) throw new Error(`技能不存在：${name}`)
    if (skill.status !== 'ready') {
      throw new Error(skill.lastError || `技能当前不可用：${name}`)
    }
    return skill
  }

  private async resolveResource(
    skill: LoadedSkill,
    requestedPath: string
  ): Promise<{ relativePath: string; fullPath: string }> {
    const relativePath = normalizeRelativePath(requestedPath)
    const top = relativePath.split('/')[0]
    if (!top || !RESOURCE_DIRECTORIES.has(top)) {
      throw new Error('只能读取 references、assets 或 scripts 目录中的文件')
    }
    const fullPath = join(skill.record.rootPath, ...relativePath.split('/'))
    if (!pathWithin(skill.record.rootPath, fullPath)) {
      throw new Error('资源路径超出技能目录')
    }

    let current = skill.record.rootPath
    for (const segment of relativePath.split('/')) {
      current = join(current, segment)
      const info = await lstat(current)
      if (info.isSymbolicLink()) throw new Error('拒绝读取符号链接资源')
    }
    const realRoot = await realpath(skill.record.rootPath)
    const realTarget = await realpath(fullPath)
    if (!pathWithin(realRoot, realTarget)) {
      throw new Error('资源真实路径超出技能目录')
    }
    return { relativePath, fullPath }
  }

  private async readResource(
    name: string,
    requestedPath: string,
    startLine: number,
    endLine: number | null
  ): Promise<string> {
    const skill = this.requireReady(name)
    const resource = await this.resolveResource(skill, requestedPath)
    const info = await stat(resource.fullPath)
    if (!info.isFile()) throw new Error('目标不是普通文件')
    if (info.size > MAX_FILE_BYTES) throw new Error('资源文件超过 1 MiB')
    const data = await readFile(resource.fullPath)
    if (data.includes(0)) {
      return [
        `技能：${skill.record.name}`,
        `资源：${resource.relativePath}`,
        `类型：二进制`,
        `大小：${info.size} 字节`,
        '二进制内容不会直接注入上下文。'
      ].join('\n')
    }
    const lines = data.toString('utf8').split(/\r?\n/)
    const start = Math.max(1, startLine)
    const end = Math.min(lines.length, endLine ?? lines.length)
    if (start > end) throw new Error('起始行不能大于结束行')
    return [
      `技能：${skill.record.name}`,
      `资源：${resource.relativePath}`,
      `行：${start}-${end}/${lines.length}`,
      '',
      lines.slice(start - 1, end).join('\n')
    ].join('\n')
  }

  private async runScript(
    name: string,
    requestedPath: string,
    rawArgs: unknown,
    signal?: AbortSignal
  ): Promise<string> {
    const skill = this.requireReady(name)
    const normalizedPath = normalizeRelativePath(requestedPath)
    if (!normalizedPath.startsWith('scripts/')) {
      throw new Error('脚本必须位于技能的 scripts 目录')
    }
    const resource = await this.resolveResource(skill, normalizedPath)
    const extension = extname(resource.fullPath).toLowerCase()
    if (!SCRIPT_EXTENSIONS.has(extension)) {
      throw new Error('仅支持运行 .py、.js、.mjs 或 .ps1 脚本')
    }
    if (rawArgs !== undefined && !Array.isArray(rawArgs)) {
      throw new Error('脚本参数必须是字符串数组')
    }
    if (
      Array.isArray(rawArgs) &&
      rawArgs.some((item) => typeof item !== 'string')
    ) {
      throw new Error('脚本参数必须是字符串数组')
    }
    const args = Array.isArray(rawArgs)
      ? rawArgs.filter((item): item is string => typeof item === 'string')
      : []
    if (args.length > MAX_SCRIPT_ARGS) {
      throw new Error(`脚本参数不能超过 ${MAX_SCRIPT_ARGS} 个`)
    }
    if (args.some((item) => item.length > MAX_SCRIPT_ARG_CHARS)) {
      throw new Error(`单个脚本参数不能超过 ${MAX_SCRIPT_ARG_CHARS} 字符`)
    }

    let command: string
    let commandArgs: string[]
    if (extension === '.py') {
      command = 'python'
      commandArgs = [resource.fullPath, ...args]
    } else if (extension === '.ps1') {
      command = 'powershell.exe'
      commandArgs = [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        resource.fullPath,
        ...args
      ]
    } else {
      command = 'node'
      commandArgs = [resource.fullPath, ...args]
    }

    let result: ProcessResult
    try {
      result = await runProcess(command, commandArgs, {
        cwd: skill.record.rootPath,
        timeoutMs: this.scriptTimeoutMs,
        maxOutputChars: Math.floor(MAX_COMMAND_OUTPUT / 2),
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          NO_COLOR: '1'
        },
        signal
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error
      throw new Error(
        `无法执行技能脚本 ${normalizedPath}：${describeError(error)}`,
        { cause: error }
      )
    }
    return JSON.stringify(
      {
        skill: skill.record.name,
        script: normalizedPath,
        exitCode: result.code,
        stdout: result.stdout || '(无输出)',
        stderr: result.stderr || '(无错误输出)'
      },
      null,
      2
    )
  }

  private createLoadTool(): ToolSpec {
    return {
      name: 'load_skill',
      accessKey: 'skill:load',
      displayName: '加载技能',
      description:
        '读取已启用技能的完整 SKILL.md 正文和资源清单。仅在任务与技能描述匹配时调用。',
      source: 'skill',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: '技能名称'
          }
        },
        required: ['name'],
        additionalProperties: false
      },
      describeInput: (input) =>
        `加载技能：${optionalText(inputObject(input), 'name')}`,
      execute: async (input) => {
        const skill = this.requireReady(
          requiredText(inputObject(input), 'name')
        )
        const resources = [
          `references：${skill.references.length} 个`,
          `assets：${skill.assets.length} 个`,
          `scripts：${skill.scripts.length} 个`
        ]
        const manifest = [
          ...skill.references,
          ...skill.assets,
          ...skill.scripts
        ]
          .slice(0, 50)
          .map((path) => `- ${path}`)
        if (
          skill.references.length +
            skill.assets.length +
            skill.scripts.length >
          50
        ) {
          manifest.push('- …资源清单已截断')
        }
        return [
          `# 技能：${skill.record.name}`,
          skill.document,
          `## 技能资源\n${resources.join('；')}`,
          manifest.length > 0 ? `## 文件清单\n${manifest.join('\n')}` : ''
        ]
          .filter(Boolean)
          .join('\n\n')
      }
    }
  }

  private createReadResourceTool(): ToolSpec {
    return {
      name: 'read_skill_resource',
      accessKey: 'skill:read-resource',
      displayName: '读取技能资源',
      description:
        '读取技能 references、assets 或 scripts 目录中的文本文件，可指定起止行。',
      source: 'skill',
      risk: 'read',
      approval: 'never',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '技能名称' },
          path: {
            type: 'string',
            description: '相对技能根目录的资源路径'
          },
          startLine: { type: 'integer', minimum: 1 },
          endLine: { type: 'integer', minimum: 1 }
        },
        required: ['name', 'path'],
        additionalProperties: false
      },
      describeInput: (input) => {
        const value = inputObject(input)
        return `读取技能资源：${optionalText(value, 'name')} / ${optionalText(
          value,
          'path'
        )}`
      },
      execute: async (input) => {
        const value = inputObject(input)
        const start = Number(value.startLine ?? 1)
        const end =
          value.endLine === undefined ? null : Number(value.endLine)
        if (!Number.isInteger(start) || start < 1) {
          throw new Error('startLine 必须是正整数')
        }
        if (end !== null && (!Number.isInteger(end) || end < 1)) {
          throw new Error('endLine 必须是正整数')
        }
        return this.readResource(
          requiredText(value, 'name'),
          requiredText(value, 'path'),
          start,
          end
        )
      }
    }
  }

  private createRunScriptTool(): ToolSpec {
    return {
      name: 'run_skill_script',
      accessKey: 'skill:run-script',
      displayName: '运行技能脚本',
      description:
        '以当前用户权限运行技能 scripts 目录中的 Python、Node 或 PowerShell 脚本。每次执行都需要用户批准。',
      source: 'skill',
      risk: 'execute',
      approval: 'always',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '技能名称' },
          path: {
            type: 'string',
            description: '相对技能根目录的 scripts/ 路径'
          },
          args: {
            type: 'array',
            items: { type: 'string' },
            description: '按原样传给脚本的参数，不经过 shell'
          }
        },
        required: ['name', 'path'],
        additionalProperties: false
      },
      describeInput: (input) => {
        const value = inputObject(input)
        const args = Array.isArray(value.args)
          ? value.args.filter((item): item is string => typeof item === 'string')
          : []
        return `运行技能脚本：${optionalText(value, 'name')} / ${optionalText(
          value,
          'path'
        )}${args.length ? ` ${args.join(' ').slice(0, 200)}` : ''}`
      },
      execute: async (input, context) => {
        const value = inputObject(input)
        return this.runScript(
          requiredText(value, 'name'),
          requiredText(value, 'path'),
          value.args,
          context?.signal
        )
      }
    }
  }

  private toPublic(record: SkillRecord): SkillInfo {
    const runtime = this.loaded.get(record.id)
    return {
      id: record.id,
      name: record.name,
      description: record.description,
      source: record.source,
      spec: record.spec,
      enabled: record.enabled,
      status: record.enabled
        ? (runtime?.status ?? 'error')
        : 'disabled',
      lastError:
        runtime?.lastError ??
        (record.enabled && !runtime ? '技能尚未加载' : null),
      references: runtime?.references.length ?? 0,
      assets: runtime?.assets.length ?? 0,
      scripts: runtime?.scripts ?? [],
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    }
  }

  private async ensureSkillsDir(): Promise<void> {
    await mkdir(this.skillsDir, { recursive: true })
  }
}
