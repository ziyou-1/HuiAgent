import { constants, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import {
  access,
  copyFile,
  cp,
  mkdir,
  readdir,
  rm,
  stat,
  statfs,
  writeFile
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const DEFAULT_HUIAGENT_ROOT = 'D:\\HuiAgent'
export const MINIMUM_VM_FREE_BYTES = 120 * 1024 * 1024 * 1024

export interface HuiAgentPaths {
  root: string
  app: string
  data: string
  vm: string
  iso: string
  downloads: string
  plugins: string
  skills: string
  runtimes: string
  browser: string
  terminals: string
  artifacts: string
  temp: string
  backups: string
}

export interface MigrationOptions {
  paths: HuiAgentPaths
  legacyDataDir: string
  verifySecrets: (encryptedValues: string[]) => void | Promise<void>
  now?: Date
  log?: (message: string) => void
}

export interface MigrationResult {
  migrated: boolean
  backupPath: string | null
}

export interface LegacyEncryptionSeedOptions {
  paths: HuiAgentPaths
  legacyDataDir: string
  sessionDataDir?: string
  now?: Date
  log?: (message: string) => void
}

export function resolveHuiAgentPaths(
  env: NodeJS.ProcessEnv = process.env
): HuiAgentPaths {
  const explicitRoot = env.HUIAGENT_ROOT?.trim()
  const explicitData = env.HUIAGENT_DATA_DIR?.trim()
  const root = explicitRoot
    ? resolve(explicitRoot)
    : explicitData
      ? resolve(explicitData)
      : DEFAULT_HUIAGENT_ROOT
  const data = explicitData
    ? resolve(explicitData)
    : explicitRoot
      ? join(root, 'Data')
      : join(root, 'Data')

  return {
    root,
    app: join(root, 'App'),
    data,
    vm: join(root, 'VM'),
    iso: join(root, 'ISO'),
    downloads: join(root, 'Downloads'),
    plugins: join(root, 'Plugins'),
    skills: join(root, 'Skills'),
    runtimes: join(root, 'Runtimes'),
    browser: join(root, 'Browser'),
    terminals: join(root, 'Terminal'),
    artifacts: join(root, 'Artifacts'),
    temp: join(root, 'Temp'),
    backups: join(root, 'Backups')
  }
}

export async function ensureHuiAgentPaths(paths: HuiAgentPaths): Promise<void> {
  for (const path of [
    paths.root,
    paths.app,
    paths.data,
    paths.vm,
    join(paths.vm, 'VirtualMachines'),
    join(paths.vm, 'VirtualHardDisks'),
    paths.iso,
    paths.downloads,
    paths.plugins,
    paths.skills,
    paths.runtimes,
    paths.browser,
    paths.terminals,
    paths.artifacts,
    join(paths.artifacts, 'images'),
    join(paths.artifacts, 'office'),
    paths.temp,
    paths.backups
  ]) {
    await mkdir(path, { recursive: true })
  }
}

export function ensureHuiAgentPathsSync(paths: HuiAgentPaths): void {
  for (const path of [
    paths.root,
    paths.app,
    paths.data,
    paths.vm,
    join(paths.vm, 'VirtualMachines'),
    join(paths.vm, 'VirtualHardDisks'),
    paths.iso,
    paths.downloads,
    paths.plugins,
    paths.skills,
    paths.runtimes,
    paths.browser,
    paths.terminals,
    paths.artifacts,
    join(paths.artifacts, 'images'),
    join(paths.artifacts, 'office'),
    paths.temp,
    paths.backups
  ]) {
    mkdirSync(path, { recursive: true })
  }
}

/**
 * Electron reads the Windows encryption master key from userData/Local State
 * during startup. Seed the legacy file before `app.whenReady`, otherwise
 * safeStorage has already initialized with a new key and cannot decrypt the
 * migrated database secrets.
 */
export function seedLegacyEncryptionStateSync(
  options: LegacyEncryptionSeedOptions
): string[] {
  const {
    paths,
    legacyDataDir,
    sessionDataDir = join(paths.data, 'Chromium'),
    now = new Date(),
    log = () => undefined
  } = options
  const legacy = resolve(legacyDataDir)
  if (legacy === resolve(paths.data)) return []

  const legacyLocalState = join(legacy, 'Local State')
  if (!existsSync(legacyLocalState)) return []
  if (
    existsSync(join(paths.data, 'huiagent.db')) ||
    existsSync(join(paths.data, '.migrated-from-c'))
  ) {
    return []
  }

  const stamp = timestamp(now)
  const targets = [
    { path: join(paths.data, 'Local State'), label: 'local-state' },
    { path: join(sessionDataDir, 'Local State'), label: 'session-local-state' }
  ]
  const backupPaths: string[] = []
  for (const target of targets) {
    if (existsSync(target.path)) {
      mkdirSync(paths.backups, { recursive: true })
      const backupPath = join(
        paths.backups,
        `${target.label}-pre-migration-${stamp}`
      )
      copyFileSync(target.path, backupPath)
      backupPaths.push(backupPath)
      log(`Backed up current ${target.label} to ${backupPath}`)
    }

    mkdirSync(dirname(target.path), { recursive: true })
    copyFileSync(legacyLocalState, target.path)
  }
  log(`Seeded Windows encryption state from ${legacyLocalState}`)
  return backupPaths
}

export async function freeDiskGb(path: string): Promise<number | null> {
  try {
    const info = await statfs(path)
    return (Number(info.bavail) * Number(info.bsize)) / 1024 ** 3
  } catch {
    return null
  }
}

export async function assertVmDiskSpace(
  paths: HuiAgentPaths,
  minimumBytes = MINIMUM_VM_FREE_BYTES
): Promise<void> {
  const free = await freeDiskGb(paths.root)
  if (free === null) {
    throw new Error(`无法读取 ${paths.root} 的磁盘空间，虚拟机创建已阻止`)
  }
  if (free * 1024 ** 3 < minimumBytes) {
    throw new Error(
      `D 盘剩余空间仅 ${free.toFixed(1)} GB，至少需要 ${(minimumBytes / 1024 ** 3).toFixed(0)} GB 才能创建虚拟机`
    )
  }
}

async function entries(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function timestamp(value: Date): string {
  return value.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
}

function collectEncryptedValues(databasePath: string): string[] {
  const database = new DatabaseSync(databasePath)
  try {
    const integrity = database.prepare('PRAGMA integrity_check').get() as
      | Record<string, unknown>
      | undefined
    const result = integrity ? String(Object.values(integrity)[0] ?? '') : ''
    if (result.toLowerCase() !== 'ok') {
      throw new Error(`SQLite 完整性校验失败：${result || '未知错误'}`)
    }

    const values: string[] = []
    try {
      const providers = database
        .prepare('SELECT api_key FROM providers WHERE api_key <> ?')
        .all('') as Array<Record<string, unknown>>
      for (const row of providers) {
        if (typeof row.api_key === 'string' && row.api_key) values.push(row.api_key)
      }
    } catch {
      // Older databases may not have provider rows yet.
    }
    try {
      const servers = database
        .prepare('SELECT env_encrypted, headers_encrypted FROM mcp_servers')
        .all() as Array<Record<string, unknown>>
      for (const row of servers) {
        for (const key of ['env_encrypted', 'headers_encrypted']) {
          const value = row[key]
          if (typeof value === 'string' && value) values.push(value)
        }
      }
    } catch {
      // Older databases may not have MCP configuration yet.
    }
    return values
  } finally {
    database.close()
  }
}

async function verifyMigratedData(
  path: string,
  verifySecrets: MigrationOptions['verifySecrets']
): Promise<void> {
  const databasePath = join(path, 'huiagent.db')
  try {
    await access(databasePath, constants.R_OK)
  } catch {
    const remaining = await entries(path)
    if (remaining.length === 0 || (remaining.length === 1 && remaining[0] === '.migrated-from-c')) {
      return
    }
    throw new Error('迁移数据中缺少 huiagent.db')
  }
  const encrypted = collectEncryptedValues(databasePath)
  if (encrypted.length > 0) await verifySecrets(encrypted)
}

async function copyDirectory(source: string, destination: string): Promise<void> {
  await cp(source, destination, {
    recursive: true,
    force: false,
    errorOnExist: true,
    preserveTimestamps: true
  })
}

async function mergeMissing(
  source: string,
  destination: string,
  created: string[]
): Promise<void> {
  let destinationExists = true
  try {
    await access(destination, constants.F_OK)
  } catch {
    destinationExists = false
  }
  if (!destinationExists) {
    await mkdir(destination, { recursive: true })
    created.push(destination)
  }

  const children = await readdir(source, { withFileTypes: true })
  for (const child of children) {
    const from = join(source, child.name)
    const to = join(destination, child.name)
    let targetExists = true
    try {
      await access(to, constants.F_OK)
    } catch {
      targetExists = false
    }

    if (child.isDirectory()) {
      if (targetExists && !(await isDirectory(to))) {
        throw new Error(`迁移目标存在同名文件：${to}`)
      }
      await mergeMissing(from, to, created)
      continue
    }
    if (child.isSymbolicLink()) continue
    if (targetExists) continue
    await copyFile(from, to)
    created.push(to)
  }
}

export async function migrateLegacyData(
  options: MigrationOptions
): Promise<MigrationResult> {
  const { paths, legacyDataDir, verifySecrets, now = new Date(), log = () => undefined } = options
  const legacy = resolve(legacyDataDir)
  if (legacy === resolve(paths.data)) return { migrated: false, backupPath: null }
  if (!(await isDirectory(legacy))) return { migrated: false, backupPath: null }
  if ((await entries(legacy)).length === 0) return { migrated: false, backupPath: null }

  const marker = join(paths.data, '.migrated-from-c')
  try {
    await access(marker, constants.F_OK)
    return { migrated: false, backupPath: null }
  } catch {
    // The marker has not been written yet.
  }

  const existingData = await entries(paths.data)
  if (existingData.includes('huiagent.db')) {
    throw new Error(
      `${paths.data} 已经包含 huiagent.db，无法自动合并旧 C 盘数据。请先备份并手动迁移，或移走 D 盘数据库后重试。`
    )
  }

  await mkdir(paths.backups, { recursive: true })
  const stamp = timestamp(now)
  const backupPath = join(paths.backups, `appdata-pre-migration-${stamp}`)
  const stagingPath = join(paths.temp, `appdata-migration-${stamp}`)

  log(`Backing up ${legacy} to ${backupPath}`)
  await copyDirectory(legacy, backupPath)
  await copyDirectory(backupPath, stagingPath)

  try {
    await writeFile(
      join(stagingPath, '.migrated-from-c'),
      JSON.stringify(
        {
          from: legacy,
          backup: backupPath,
          migratedAt: new Date().toISOString()
        },
        null,
        2
      ),
      'utf8'
    )
    await verifyMigratedData(stagingPath, verifySecrets)

    const created: string[] = []
    try {
      await mergeMissing(stagingPath, paths.data, created)
      await verifyMigratedData(paths.data, verifySecrets)
    } catch (error) {
      for (const path of [...created].reverse()) {
        await rm(path, { recursive: true, force: true }).catch(() => undefined)
      }
      throw error
    }
  } catch (error) {
    await rm(stagingPath, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }

  try {
    await rm(legacy, { recursive: true, force: true })
  } catch (error) {
    log(`Old data directory could not be removed: ${String(error)}`)
  }
  return { migrated: true, backupPath }
}
