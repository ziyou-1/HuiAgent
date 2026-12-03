import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ensureHuiAgentPaths,
  migrateLegacyData,
  resolveHuiAgentPaths,
  seedLegacyEncryptionStateSync
} from '../../src/main/app-paths'

const temporary: string[] = []

afterEach(async () => {
  while (temporary.length > 0) {
    await rm(temporary.pop()!, { recursive: true, force: true })
  }
})

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'huiagent-paths-'))
  temporary.push(root)
  return root
}

function createLegacyDatabase(path: string): void {
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      model TEXT NOT NULL,
      api_key TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO providers VALUES (
      'p1', 'Legacy', 'https://example.com/v1', 'legacy-model',
      'enc:v1:legacy-secret', 1, '2026-01-01', '2026-01-01'
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      summary_cursor INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `)
  db.close()
}

describe('HuiAgent data paths', () => {
  it('uses D: by default and honors explicit data directory overrides', () => {
    const defaults = resolveHuiAgentPaths({})
    expect(defaults.root).toBe('D:\\HuiAgent')
    expect(defaults.data).toBe('D:\\HuiAgent\\Data')
    expect(defaults.temp).toBe('D:\\HuiAgent\\Temp')

    const overridden = resolveHuiAgentPaths({ HUIAGENT_DATA_DIR: 'D:\\CustomData' })
    expect(overridden.data).toBe('D:\\CustomData')
    expect(overridden.root).toBe('D:\\CustomData')
  })

  it('backs up and migrates legacy data after SQLite and secret validation', async () => {
    const root = await workspace()
    const legacy = join(root, 'Roaming', 'HuiAgent')
    await mkdir(legacy, { recursive: true })
    createLegacyDatabase(join(legacy, 'huiagent.db'))
    await writeFile(join(legacy, 'note.txt'), 'legacy', 'utf8')

    const paths = resolveHuiAgentPaths({ HUIAGENT_ROOT: join(root, 'HuiAgent') })
    await ensureHuiAgentPaths(paths)
    const verifySecrets = vi.fn()
    const result = await migrateLegacyData({
      paths,
      legacyDataDir: legacy,
      verifySecrets,
      now: new Date('2026-12-03T10:20:30Z')
    })

    expect(result.migrated).toBe(true)
    expect(result.backupPath).toContain('appdata-pre-migration-20261203-102030')
    expect(verifySecrets).toHaveBeenCalledWith(['enc:v1:legacy-secret'])
    expect(await readFile(join(paths.data, 'note.txt'), 'utf8')).toBe('legacy')
    await expect(stat(legacy)).rejects.toThrow()
    await expect(stat(join(paths.data, '.migrated-from-c'))).resolves.toBeTruthy()
  })

  it('seeds the Windows encryption state before Electron starts', async () => {
    const root = await workspace()
    const legacy = join(root, 'Roaming', 'HuiAgent')
    await mkdir(legacy, { recursive: true })
    createLegacyDatabase(join(legacy, 'huiagent.db'))
    await writeFile(join(legacy, 'Local State'), '{"os_crypt":{"encrypted_key":"old"}}')
    const paths = resolveHuiAgentPaths({ HUIAGENT_ROOT: join(root, 'HuiAgent') })
    await ensureHuiAgentPaths(paths)

    expect(
      seedLegacyEncryptionStateSync({
        paths,
        legacyDataDir: legacy,
        now: new Date('2026-12-03T10:20:30Z')
      })
    ).toEqual([])
    expect(await readFile(join(paths.data, 'Local State'), 'utf8')).toContain(
      '"encrypted_key":"old"'
    )
    expect(
      await readFile(join(paths.data, 'Chromium', 'Local State'), 'utf8')
    ).toContain('"encrypted_key":"old"')
    await expect(stat(join(paths.data, 'huiagent.db'))).rejects.toThrow()
    await expect(stat(join(legacy, 'huiagent.db'))).resolves.toBeTruthy()
  })

  it('backs up an Electron-created Local State before replacing it with the legacy key', async () => {
    const root = await workspace()
    const legacy = join(root, 'Roaming', 'HuiAgent')
    await mkdir(legacy, { recursive: true })
    await writeFile(join(legacy, 'Local State'), 'legacy-key')
    const paths = resolveHuiAgentPaths({ HUIAGENT_ROOT: join(root, 'HuiAgent') })
    await ensureHuiAgentPaths(paths)
    await writeFile(join(paths.data, 'Local State'), 'new-key')

    const backup = seedLegacyEncryptionStateSync({
      paths,
      legacyDataDir: legacy,
      now: new Date('2026-12-03T10:20:30Z')
    })

    expect(backup).toEqual([
      join(paths.backups, 'local-state-pre-migration-20261203-102030')
    ])
    expect(await readFile(backup[0]!, 'utf8')).toBe('new-key')
    expect(await readFile(join(paths.data, 'Local State'), 'utf8')).toBe('legacy-key')
  })

  it('keeps legacy data intact when secret validation fails', async () => {
    const root = await workspace()
    const legacy = join(root, 'Roaming', 'HuiAgent')
    await mkdir(legacy, { recursive: true })
    createLegacyDatabase(join(legacy, 'huiagent.db'))
    const paths = resolveHuiAgentPaths({ HUIAGENT_ROOT: join(root, 'HuiAgent') })
    await ensureHuiAgentPaths(paths)

    await expect(
      migrateLegacyData({
        paths,
        legacyDataDir: legacy,
        verifySecrets: () => {
          throw new Error('decrypt failed')
        }
      })
    ).rejects.toThrow('decrypt failed')

    await expect(stat(join(legacy, 'huiagent.db'))).resolves.toBeTruthy()
    await expect(stat(join(paths.data, 'huiagent.db'))).rejects.toThrow()
  })

  it('merges into a data directory that Electron pre-created without overwriting it', async () => {
    const root = await workspace()
    const legacy = join(root, 'Roaming', 'HuiAgent')
    await mkdir(legacy, { recursive: true })
    createLegacyDatabase(join(legacy, 'huiagent.db'))
    const paths = resolveHuiAgentPaths({ HUIAGENT_ROOT: join(root, 'HuiAgent') })
    await ensureHuiAgentPaths(paths)
    await writeFile(join(paths.data, 'Local State'), 'new-electron-state', 'utf8')

    const result = await migrateLegacyData({
      paths,
      legacyDataDir: legacy,
      verifySecrets: () => undefined
    })

    expect(result.migrated).toBe(true)
    expect(await readFile(join(paths.data, 'Local State'), 'utf8')).toBe(
      'new-electron-state'
    )
    await expect(stat(join(paths.data, 'huiagent.db'))).resolves.toBeTruthy()
  })
})
