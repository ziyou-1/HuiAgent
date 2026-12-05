import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TerminalManager } from '../../src/main/terminal/terminal-manager'

const directories: string[] = []
const managers: TerminalManager[] = []

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.closeAll()
  while (directories.length > 0) {
    await rm(directories.pop()!, { recursive: true, force: true })
  }
})

describe('TerminalManager stale IDs', () => {
  it('explains that terminal IDs are only valid for the current run', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'huiagent-terminal-'))
    directories.push(directory)
    const manager = new TerminalManager(directory)
    managers.push(manager)
    await manager.initialize()
    const read = manager
      .getTools(null, 'full', 'session-1')
      .find((tool) => tool.name === 'terminal_read')

    await expect(
      read!.execute({ id: 'stale-terminal-id' })
    ).rejects.toThrow(/当前 HuiAgent 运行期间有效.*terminal_open/)
  })
})
