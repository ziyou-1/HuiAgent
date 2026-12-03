import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveInsideWorkspace } from '../../src/main/tools/workspace'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'huiagent-workspace-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('resolveInsideWorkspace', () => {
  it('resolves normal relative files', async () => {
    const root = await makeRoot()
    const canonicalRoot = await realpath(root)
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src', 'index.ts'), 'export {}', 'utf8')
    const resolved = await resolveInsideWorkspace(root, 'src/index.ts')
    expect(resolved).toBe(join(canonicalRoot, 'src', 'index.ts'))
  })

  it('blocks parent traversal', async () => {
    const root = await makeRoot()
    await expect(resolveInsideWorkspace(root, '../outside.txt')).rejects.toThrow('超出当前工作区')
  })

  it('blocks absolute paths outside the workspace', async () => {
    const root = await makeRoot()
    const outside = join(tmpdir(), 'huiagent-outside.txt')
    await writeFile(outside, 'secret', 'utf8')
    try {
      await expect(resolveInsideWorkspace(root, outside)).rejects.toThrow('超出当前工作区')
    } finally {
      await rm(outside, { force: true })
    }
  })

  it('allows new files under the workspace', async () => {
    const root = await makeRoot()
    const canonicalRoot = await realpath(root)
    const resolved = await resolveInsideWorkspace(root, 'nested/new.txt', true)
    expect(resolved).toBe(join(canonicalRoot, 'nested', 'new.txt'))
  })
})
