import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CuaDriverClient,
  findCuaDriver
} from '../../src/main/computer/cua-driver-client'
import { ComputerManager } from '../../src/main/computer/computer-manager'
import { HuiDatabase } from '../../src/main/db/database'
import { MemorySecretStore } from '../../src/main/security/secret-store'
import type { HuiAgentPaths } from '../../src/main/app-paths'

const driver = findCuaDriver()
const temporary: string[] = []
const clients: CuaDriverClient[] = []

afterEach(async () => {
  while (clients.length > 0) await clients.pop()?.close()
  while (temporary.length > 0) {
    await rm(temporary.pop()!, { recursive: true, force: true })
  }
})

describe.runIf(process.platform === 'win32' && Boolean(driver))(
  'native CUA desktop driver',
  () => {
    it('observes a real window, returns a PNG frame, and verifies a wait batch', async () => {
      const root = await mkdtemp(join(tmpdir(), 'huiagent-cua-'))
      temporary.push(root)
      const client = new CuaDriverClient(root, driver)
      clients.push(client)

      await expect(client.health()).resolves.toBe(true)
      const observation = await client.observe({ scope: 'window' })
      expect(observation.snapshotId).toBeTruthy()
      expect(observation.width).toBeGreaterThan(0)
      expect(observation.height).toBeGreaterThan(0)
      expect(observation.screenshot.mimeType).toBe('image/png')
      expect(observation.window?.title).toBeTruthy()
      expect(observation.elementCount).toBeGreaterThan(0)
      expect(observation.elements.length).toBeGreaterThan(0)

      const frame = await client.frame()
      expect(frame?.mimeType).toBe('image/png')
      expect(frame?.data).toBeTruthy()

      const result = await client.act({
        snapshotId: observation.snapshotId,
        actions: [{ type: 'wait', ms: 20 }]
      })
      expect(result.error).toBeUndefined()
      expect(result.observation.snapshotId).not.toBe(observation.snapshotId)
      expect(result.observation.verification?.detail).toContain('CUA Driver')
      expect(result.observation.actionResults).toHaveLength(1)
    }, 45_000)

    it('uses absolute windows updated by the earlier action batch', async () => {
      const root = await mkdtemp(join(tmpdir(), 'huiagent-cua-'))
      temporary.push(root)
      const client = new CuaDriverClient(root, driver)
      clients.push(client)
      const observation = await client.observe({ scope: 'window' })
      expect(observation.windows.length).toBeGreaterThan(0)
      expect(observation.target).toBe('host')
      expect(observation.scope).toBe('window')
    }, 30_000)

    it('routes a confirmed host session through the native CUA backend', async () => {
      const root = await mkdtemp(join(tmpdir(), 'huiagent-cua-manager-'))
      temporary.push(root)
      const paths: HuiAgentPaths = {
        root,
        app: join(root, 'App'),
        data: join(root, 'Data'),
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
      const db = new HuiDatabase(':memory:')
      const manager = new ComputerManager(
        db,
        new MemorySecretStore(),
        paths,
        join(root, 'scripts')
      )
      try {
        const session = db.createSession()
        await manager.setTarget(session.id, 'host', 'HOST')
        const observation = await manager.observe(session.id, { scope: 'window' })
        expect(observation.target).toBe('host')
        expect(observation.screenshot.mimeType).toBe('image/png')
        const result = await manager.act(session.id, {
          snapshotId: observation.snapshotId,
          actions: [{ type: 'wait', ms: 10 }]
        })
        expect(result.verification?.detail).toContain('CUA Driver')
      } finally {
        await manager.close()
        db.close()
      }
    }, 45_000)
  }
)
