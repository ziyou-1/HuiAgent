import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CuaDriverClient,
  findCuaDriver
} from '../../src/main/computer/cua-driver-client'

const driver = findCuaDriver()
const enabled =
  process.platform === 'win32' &&
  Boolean(driver) &&
  process.env.HUIAGENT_CUA_LIVE_TEST === '1'
const temporary: string[] = []
const clients: CuaDriverClient[] = []

afterEach(async () => {
  while (clients.length > 0) await clients.pop()?.close()
  while (temporary.length > 0) {
    await rm(temporary.pop()!, { recursive: true, force: true })
  }
})

describe.runIf(enabled)('live native CUA input', () => {
  it('launches a fresh terminal, types a command, and verifies the result', async () => {
    const root = await mkdtemp(join(tmpdir(), 'huiagent-cua-live-'))
    temporary.push(root)
    const client = new CuaDriverClient(root, driver)
    clients.push(client)
    const title = `HUI_CUA_LIVE_${Date.now().toString(36)}`
    const marker = join(root, 'native-input-proof.txt')

    const result = await client.act({
      actions: [
        {
          type: 'launch',
          path: 'C:\\Windows\\System32\\cmd.exe',
          args: ['/k', `title ${title}`],
          waitForWindow: title,
          timeoutMs: 12_000
        },
        {
          type: 'type',
          text: `echo HUI_CUA_INPUT_OK>${marker}`
        },
        {
          type: 'key',
          key: 'return'
        }
      ]
    })

    expect(result.error).toBeUndefined()
    expect(result.observation.window?.title).toContain(title)
    expect(
      result.observation.elements.some(
        (element) => element.bounds.x > 0.05 && element.bounds.width > 0
      )
    ).toBe(true)
    await expect
      .poll(async () => readFile(marker, 'utf8').catch(() => ''), {
        timeout: 6_000,
        interval: 200
      })
      .toContain('HUI_CUA_INPUT_OK')

    await client
      .act({
        snapshotId: result.observation.snapshotId,
        actions: [{ type: 'key', key: 'w', modifiers: ['ctrl', 'shift'] }]
      })
      .catch(() => undefined)
  }, 45_000)
})
