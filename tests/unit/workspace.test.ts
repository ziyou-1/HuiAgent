import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isExternalToolPath,
  resolveInsideWorkspace,
  resolveToolPath
} from '../../src/main/tools/workspace'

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

  it('allows external paths only when the caller has approval or full access', async () => {
    const root = await makeRoot()
    const outside = join(tmpdir(), `huiagent-outside-${Date.now()}.txt`)
    await writeFile(outside, 'external', 'utf8')
    try {
      await expect(
        resolveToolPath(root, outside, {
          fullAccess: false,
          allowExternal: false,
          forWrite: false
        })
      ).rejects.toThrow('超出当前工作区')

      const approved = await resolveToolPath(root, outside, {
        fullAccess: false,
        allowExternal: true,
        forWrite: false
      })
      expect(approved.external).toBe(true)
      expect(approved.target).toBe(await realpath(outside))

      const full = await resolveToolPath(root, outside, {
        fullAccess: true,
        allowExternal: false,
        forWrite: false
      })
      expect(full.external).toBe(true)

      expect(await isExternalToolPath(root, outside)).toBe(true)
      expect(await isExternalToolPath(root, 'inside.txt')).toBe(false)
    } finally {
      await rm(outside, { force: true })
    }
  })

  it('rejects a final symlink that resolves outside the workspace', async () => {
    const root = await makeRoot()
    const outside = await makeRoot()
    const link = join(root, 'linked')
    try {
      await symlink(
        outside,
        link,
        process.platform === 'win32' ? 'junction' : 'dir'
      )
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES') return
      throw error
    }

    await expect(
      resolveToolPath(root, 'linked', {
        fullAccess: false,
        allowExternal: false,
        forWrite: true
      })
    ).rejects.toThrow('超出当前工作区')

    const approved = await resolveToolPath(root, 'linked', {
      fullAccess: false,
      allowExternal: true,
      forWrite: true
    })
    expect(approved.external).toBe(true)
    expect(approved.target).toBe(await realpath(outside))
    expect(await isExternalToolPath(root, 'linked', true)).toBe(true)
  })
})
