import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HuiDatabase } from '../../src/main/db/database'
import { MemorySecretStore } from '../../src/main/security/secret-store'
import { VideoServiceManager } from '../../src/main/video/video-service-manager'

const databases: HuiDatabase[] = []
const temporaryDirectories: string[] = []
const managers: VideoServiceManager[] = []

afterEach(async () => {
  for (const manager of managers.splice(0)) manager.dispose()
  while (databases.length > 0) databases.pop()?.close()
  while (temporaryDirectories.length > 0) {
    await rm(temporaryDirectories.pop()!, { recursive: true, force: true })
  }
})

async function fixture(activeJobs = 0): Promise<{
  db: HuiDatabase
  manager: VideoServiceManager
  projectRoot: string
}> {
  const projectRoot = await mkdtemp(join(tmpdir(), 'autovideo-project-'))
  temporaryDirectories.push(projectRoot)
  await mkdir(join(projectRoot, 'dist'), { recursive: true })
  await writeFile(
    join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'autovideo', version: '0.1.0' })
  )
  await writeFile(join(projectRoot, 'dist', 'main.js'), 'console.log("autovideo")\n')
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-video-data-'))
  temporaryDirectories.push(dataDir)
  const db = new HuiDatabase(':memory:')
  databases.push(db)
  const manager = new VideoServiceManager(db, new MemorySecretStore(), {
    dataDir,
    defaultProjectRoot: projectRoot,
    countActiveJobs: () => activeJobs
  })
  managers.push(manager)
  return { db, manager, projectRoot }
}

describe('VideoServiceManager', () => {
  it('persists an encrypted, stable bridge token', async () => {
    const { db, manager } = await fixture()
    const first = manager.getBridgeToken()
    const second = manager.getBridgeToken()

    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(second).toBe(first)
    expect(db.getSetting('videoBridgeTokenEncrypted')).not.toBe(first)
  })

  it('refuses to change settings or stop while jobs are active', async () => {
    const { manager, projectRoot } = await fixture(1)
    const settings = {
      projectRoot,
      baseUrl: 'http://127.0.0.1:3999',
      autoStart: true,
      idleStopMinutes: 10,
      startMode: 'electron-node' as const
    }

    await expect(manager.saveSettings(settings)).rejects.toThrow(/视频任务/)
    await expect(manager.stop()).rejects.toThrow(/视频任务/)
  })

  it('normalizes local settings and rejects non-local bridge addresses', async () => {
    const { manager, projectRoot } = await fixture()
    const saved = await manager.saveSettings({
      projectRoot,
      baseUrl: 'http://localhost:3999/',
      autoStart: false,
      idleStopMinutes: 0,
      startMode: 'system-node'
    })

    expect(saved).toMatchObject({
      projectRoot,
      baseUrl: 'http://localhost:3999',
      autoStart: false,
      idleStopMinutes: 10,
      startMode: 'system-node'
    })
    await expect(
      manager.saveSettings({ ...saved, baseUrl: 'http://192.168.1.10:3000' })
    ).rejects.toThrow(/127\.0\.0\.1|localhost/)
  })

  it('refreshes a cached readiness flag when dependencies recover', async () => {
    const { manager, projectRoot } = await fixture()
    let ready = false
    const server = createServer((request, response) => {
      if (request.url === '/api/v1/cut/health') {
        response.setHeader('content-type', 'application/json')
        response.end(
          JSON.stringify({
            service: 'autovideo',
            cutApiVersion: 1,
            enabled: true,
            configured: true,
            queueDriver: 'inline',
            providerMode: 'mock',
            previewEnabled: true,
            mediaRenderEnabled: true,
            planTtlMs: 1_800_000,
            maxUploadBytes: 1_073_741_824
          })
        )
        return
      }
      response.statusCode = ready ? 200 : 503
      response.end(ready ? 'ready' : 'warming up')
    })
    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', resolveListen)
    })
    try {
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('test server did not expose a port')
      }
      await manager.saveSettings({
        projectRoot,
        baseUrl: `http://127.0.0.1:${address.port}`,
        autoStart: false,
        idleStopMinutes: 10,
        startMode: 'electron-node'
      })
      expect(await manager.adoptExisting()).toBe(true)
      expect(manager.status().ready).toBe(false)
      expect(manager.status().lastError).toMatch(/\/ready/)

      ready = true
      const refreshed = await manager.refreshStatus()
      expect(refreshed.ready).toBe(true)
      expect(refreshed.lastError).toBeNull()
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    }
  })
})
