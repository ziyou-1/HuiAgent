import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HuiDatabase } from '../../src/main/db/database'
import { PluginManager } from '../../src/main/plugins/plugin-manager'

const temporary: string[] = []
const databases: HuiDatabase[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(dir)
  return dir
}

async function writeDshPlugin(root: string): Promise<string> {
  const source = join(root, 'dsh-source')
  await mkdir(source, { recursive: true })
  await writeFile(
    join(source, 'package.json'),
    JSON.stringify(
      {
        name: 'dsh-test-plugin',
        version: '1.2.3',
        description: 'Test DSH compatibility plugin',
        type: 'module',
        main: 'index.js',
        dsh: { bundle: { patch: './cordis.patch.yml' } }
      },
      null,
      2
    )
  )
  await writeFile(
    join(source, 'index.js'),
    `
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'test-plugin'
export const inject = ['tools', 'systemPrompt']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'greet',
    description: 'Greet someone by name.',
    parameters: {
      name: { type: 'string', required: true, description: 'Person name' }
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }]
    },
    async execute(args, execution) {
      if (execution.signal.aborted) throw new Error('aborted')
      return 'Hello, ' + args.name + '!'
    }
  }))

  ctx.systemPrompt.variable('audience', () => '中文用户')
  ctx.systemPrompt.context({
    name: 'region',
    order: 20,
    text: '当前用户是 {{audience}}。'
  })
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'profile',
    order: 10,
    text: 'Always answer in Chinese.'
  }))
}
`
  )
  return source
}

async function writeCjsDshPlugin(root: string): Promise<string> {
  const source = join(root, 'cjs-source')
  await mkdir(source, { recursive: true })
  await writeFile(
    join(source, 'package.json'),
    JSON.stringify({
      name: 'dsh-cjs-test-plugin',
      version: '1.0.0',
      main: 'index.cjs',
      dsh: { bundle: { patch: './cordis.patch.yml' } }
    })
  )
  await writeFile(
    join(source, 'index.cjs'),
    `
const { defineTool } = require('@deepseek-ai/dsh-tools')

function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'double',
    description: 'Double a number.',
    parameters: {
      value: { type: 'number', required: true }
    },
    output: {
      schema: { type: 'number' },
      render: (_args, value) => [{ type: 'text', text: String(value) }]
    },
    execute(args) {
      return args.value * 2
    }
  }))
}

module.exports = { apply }
`
  )
  return source
}

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close()
  while (temporary.length > 0) {
    await rm(temporary.pop()!, { recursive: true, force: true })
  }
})

describe('PluginManager', () => {
  it('installs and loads a DSH-style tool and prompt plugin', async () => {
    const root = await tempDir('huiagent-plugin-')
    const source = await writeDshPlugin(root)
    const pluginsDir = join(root, 'Plugins')
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new PluginManager(db, pluginsDir)

    const installed = await manager.installFromDirectory(source)
    expect(installed.packageName).toBe('dsh-test-plugin')
    expect(installed.format).toBe('dsh')
    expect(installed.status).toBe('ready')
    expect(installed.tools.map((tool) => tool.displayName)).toEqual([
      'dsh-test-plugin / greet'
    ])
    expect(installed.promptSections).toEqual(['region', 'profile'])

    const tools = manager.getToolSpecs()
    expect(tools).toHaveLength(1)
    await expect(tools[0]!.execute({ name: 'Ada' })).resolves.toBe('Hello, Ada!')
    await expect(tools[0]!.execute({})).rejects.toThrow('name')
    expect(manager.getPromptSectionTexts('session-1').join('\n')).toContain(
      'Always answer in Chinese.'
    )
    expect(manager.getPromptSectionTexts('session-1').join('\n')).toContain(
      '当前用户是 中文用户。'
    )
    expect(manager.getPromptSectionTexts('session-1').join('\n')).toContain(
      'dsh-test-plugin'
    )
  })

  it('supports disable, reload and remove', async () => {
    const root = await tempDir('huiagent-plugin-lifecycle-')
    const source = await writeDshPlugin(root)
    const pluginsDir = join(root, 'Plugins')
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new PluginManager(db, pluginsDir)
    const installed = await manager.installFromDirectory(source)

    const disabled = await manager.setEnabled(installed.id, false)
    expect(disabled.status).toBe('disabled')
    expect(manager.getToolSpecs()).toHaveLength(0)

    const enabled = await manager.setEnabled(installed.id, true)
    expect(enabled.status).toBe('ready')
    expect(manager.getToolSpecs()).toHaveLength(1)

    const reloaded = await manager.reload(installed.id)
    expect(reloaded.status).toBe('ready')
    expect(manager.getToolSpecs()).toHaveLength(1)

    await manager.remove(installed.id)
    expect(manager.list()).toHaveLength(0)
    expect(existsSync(join(pluginsDir, installed.id))).toBe(false)
  })

  it('reports a clear error for unsupported DSH runtime dependencies', async () => {
    const root = await tempDir('huiagent-plugin-error-')
    const source = join(root, 'broken-source')
    await mkdir(source, { recursive: true })
    await writeFile(
      join(source, 'package.json'),
      JSON.stringify({
        name: 'dsh-broken-plugin',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
        dsh: { bundle: { patch: './cordis.patch.yml' } }
      })
    )
    await writeFile(
      join(source, 'index.js'),
      `import '@deepseek-ai/dsh-subagent'\nexport function apply() {}\n`
    )
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new PluginManager(db, join(root, 'Plugins'))
    const installed = await manager.installFromDirectory(source)
    expect(installed.status).toBe('error')
    expect(installed.lastError).toContain('DSH 运行时服务')
  })

  it('loads CommonJS DSH tool plugins through the CJS compatibility entry', async () => {
    const root = await tempDir('huiagent-plugin-cjs-')
    const source = await writeCjsDshPlugin(root)
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new PluginManager(db, join(root, 'Plugins'))
    const installed = await manager.installFromDirectory(source)
    expect(installed.status).toBe('ready')
    const tools = manager.getToolSpecs()
    expect(tools).toHaveLength(1)
    await expect(tools[0]!.execute({ value: 21 })).resolves.toBe('42')
  })

  it('rejects plugins that declare an unavailable required service', async () => {
    const root = await tempDir('huiagent-plugin-inject-')
    const source = join(root, 'inject-source')
    await mkdir(source, { recursive: true })
    await writeFile(
      join(source, 'package.json'),
      JSON.stringify({
        name: 'dsh-inject-plugin',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
        dsh: { bundle: { patch: './cordis.patch.yml' } }
      })
    )
    await writeFile(
      join(source, 'index.js'),
      `export const inject = { settings: {} }
export function apply() {}
`
    )
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new PluginManager(db, join(root, 'Plugins'))
    const installed = await manager.installFromDirectory(source)
    expect(installed.status).toBe('error')
    expect(installed.lastError).toContain('settings')
  })

  it('keeps internal install paths out of the public shape', async () => {
    const root = await tempDir('huiagent-plugin-public-')
    const source = await writeDshPlugin(root)
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new PluginManager(db, join(root, 'Plugins'))
    const installed = await manager.installFromDirectory(source)
    const json = JSON.stringify(installed)
    expect(json).not.toContain('homePath')
    expect(json).not.toContain('packagePath')
  })
})
