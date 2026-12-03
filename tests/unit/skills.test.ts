import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HuiDatabase } from '../../src/main/db/database'
import {
  normalizeGitHubRepo,
  parseSkillMarkdown,
  SkillManager
} from '../../src/main/skills/skill-manager'

const temporary: string[] = []
const databases: HuiDatabase[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(dir)
  return dir
}

async function writeSkill(
  root: string,
  options?: {
    name?: string
    description?: string
    body?: string
  }
): Promise<string> {
  const source = join(root, 'source')
  await mkdir(join(source, 'references'), { recursive: true })
  await mkdir(join(source, 'assets'), { recursive: true })
  await mkdir(join(source, 'scripts'), { recursive: true })
  const name = options?.name ?? 'demo-skill'
  const description = options?.description ?? '演示如何按需加载技能'
  const body = options?.body ?? '# Demo\n\n只读取需要的参考资料。'
  await writeFile(
    join(source, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`
  )
  await writeFile(join(source, 'references', 'guide.md'), 'guide line 1\nguide line 2\n')
  await writeFile(join(source, 'assets', 'sample.txt'), 'asset')
  await writeFile(
    join(source, 'scripts', 'echo.js'),
    "console.log(process.argv.slice(2).join('|'))\n"
  )
  return source
}

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close()
  while (temporary.length > 0) {
    await rm(temporary.pop()!, { recursive: true, force: true })
  }
})

describe('skill parsing', () => {
  it('parses valid frontmatter and rejects invalid skill documents', () => {
    const parsed = parseSkillMarkdown(
      `---\nname: demo-skill\ndescription: Demo skill\n---\n\n# Instructions\n`
    )
    expect(parsed).toMatchObject({
      name: 'demo-skill',
      description: 'Demo skill'
    })
    expect(parsed.body).toContain('# Instructions')

    expect(() => parseSkillMarkdown('# Missing frontmatter')).toThrow(
      /frontmatter/
    )
    expect(() =>
      parseSkillMarkdown(
        `---\nname: demo-skill\ndescription: Demo\n---\n\n`
      )
    ).toThrow(/正文/)
    expect(() =>
      parseSkillMarkdown(`---\nname: Invalid Name\ndescription: Demo\n---\nbody`)
    ).toThrow(/小写字母/)
    expect(() =>
      parseSkillMarkdown(`---\nname: demo-skill\n---\nbody`)
    ).toThrow(/description/)
    expect(() =>
      parseSkillMarkdown(`---\nname: [broken\ndescription: Demo\n---\nbody`)
    ).toThrow(/解析失败/)
  })

  it('normalizes supported GitHub repository addresses', () => {
    expect(normalizeGitHubRepo('owner/repo')).toEqual({
      cloneUrl: 'https://github.com/owner/repo.git'
    })
    expect(normalizeGitHubRepo('https://github.com/owner/repo.git')).toEqual({
      cloneUrl: 'https://github.com/owner/repo.git'
    })
    expect(() => normalizeGitHubRepo('http://github.com/owner/repo')).toThrow(
      /HTTPS/
    )
    expect(() => normalizeGitHubRepo('https://example.com/owner/repo')).toThrow(
      /github.com/
    )
    expect(() =>
      normalizeGitHubRepo('https://github.com/owner/repo/tree/main/skills/demo')
    ).toThrow(/子目录/)
  })
})

describe('SkillManager', () => {
  it('installs a skill and exposes an on-demand prompt and tools', async () => {
    const root = await tempDir('huiagent-skill-')
    const source = await writeSkill(root)
    const skillsDir = join(root, 'Skills')
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new SkillManager(db, skillsDir)

    const installed = await manager.installFromDirectory(source)
    expect(installed).toMatchObject({
      name: 'demo-skill',
      source: 'directory',
      enabled: true,
      status: 'ready',
      references: 1,
      assets: 1
    })
    expect(installed.scripts).toEqual(['scripts/echo.js'])
    expect(JSON.stringify(installed)).not.toContain('rootPath')
    expect(JSON.stringify(installed)).not.toContain(skillsDir)

    const prompt = manager.getPromptSectionText()
    expect(prompt).toContain('## 可用技能')
    expect(prompt).toContain('demo-skill')
    expect(prompt).not.toContain('# Demo')

    const load = manager
      .getToolSpecs()
      .find((tool) => tool.name === 'load_skill')
    expect(load).toBeTruthy()
    if (!load) throw new Error('load_skill unavailable')
    const loaded = await load.execute({ name: 'demo-skill' })
    expect(loaded).toContain('# Demo')
    expect(loaded).toContain('references/guide.md')
    expect(loaded).toContain('scripts/echo.js')

    const disabled = await manager.setEnabled(installed.id, false)
    expect(disabled.status).toBe('disabled')
    expect(manager.getPromptSectionText()).toBe('')
    expect(manager.getToolSpecs()).toHaveLength(0)
    await expect(load.execute({ name: 'demo-skill' })).rejects.toThrow(
      /不可用|停用/
    )

    const enabled = await manager.setEnabled(installed.id, true)
    expect(enabled.status).toBe('ready')
    expect(manager.getPromptSectionText()).toContain('demo-skill')
  })

  it('reinstalls in place while preserving the enabled state', async () => {
    const root = await tempDir('huiagent-skill-update-')
    const source = await writeSkill(root)
    const skillsDir = join(root, 'Skills')
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new SkillManager(db, skillsDir)
    const installed = await manager.installFromDirectory(source)
    await manager.setEnabled(installed.id, false)

    await writeSkill(root, {
      body: '# Updated\n\n新的技能说明。'
    })
    const reinstalled = await manager.installFromDirectory(source)
    expect(reinstalled.enabled).toBe(false)
    expect(reinstalled.status).toBe('disabled')
    expect(manager.list()).toHaveLength(1)

    await manager.setEnabled(reinstalled.id, true)
    const reloaded = await manager.reload(reinstalled.id)
    expect(reloaded.status).toBe('ready')
    const load = manager
      .getToolSpecs()
      .find((tool) => tool.name === 'load_skill')
    const loaded = await load?.execute({ name: 'demo-skill' })
    expect(loaded).toContain('新的技能说明')

    await manager.remove(reinstalled.id)
    expect(manager.list()).toHaveLength(0)
  })

  it('enforces resource boundaries and script extensions', async () => {
    const root = await tempDir('huiagent-skill-boundary-')
    const source = await writeSkill(root)
    await writeFile(join(source, 'scripts', 'unsupported.sh'), 'echo no\n')
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new SkillManager(db, join(root, 'Skills'))
    await manager.installFromDirectory(source)
    const tools = manager.getToolSpecs()
    const read = tools.find((tool) => tool.name === 'read_skill_resource')
    const run = tools.find((tool) => tool.name === 'run_skill_script')
    if (!read || !run) throw new Error('skill tools unavailable')

    await expect(
      read.execute({
        name: 'demo-skill',
        path: 'references/../SKILL.md'
      })
    ).rejects.toThrow(/上级目录/)
    await expect(
      read.execute({
        name: 'demo-skill',
        path: 'SKILL.md'
      })
    ).rejects.toThrow(/references/)
    const text = await read.execute({
      name: 'demo-skill',
      path: 'references/guide.md',
      startLine: 2,
      endLine: 2
    })
    expect(text).toContain('guide line 2')
    expect(text).not.toContain('guide line 1')

    await expect(
      run.execute({
        name: 'demo-skill',
        path: 'scripts/unsupported.sh'
      })
    ).rejects.toThrow(/仅支持/)
    await expect(
      run.execute({
        name: 'demo-skill',
        path: 'references/guide.md'
      })
    ).rejects.toThrow(/scripts/)
    await expect(
      run.execute({
        name: 'demo-skill',
        path: 'scripts/echo.js',
        args: '--flag'
      })
    ).rejects.toThrow(/字符串数组/)
  })

  it('runs scripts without a shell and enforces timeout and output limits', async () => {
    const root = await tempDir('huiagent-skill-run-')
    const source = await writeSkill(root)
    await writeFile(
      join(source, 'scripts', 'slow.js'),
      'setTimeout(() => console.log("late"), 5000)\n'
    )
    await writeFile(
      join(source, 'scripts', 'large.js'),
      'console.log("x".repeat(60000))\n'
    )
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new SkillManager(db, join(root, 'Skills'), 250)
    await manager.installFromDirectory(source)
    const run = manager
      .getToolSpecs()
      .find((tool) => tool.name === 'run_skill_script')
    if (!run) throw new Error('run_skill_script unavailable')
    expect(run.approval).toBe('always')

    const output = await run.execute({
      name: 'demo-skill',
      path: 'scripts/echo.js',
      args: ['one', 'two']
    })
    if (typeof output !== 'string') throw new Error('unexpected tool result')
    const parsed = JSON.parse(output) as {
      exitCode: number
      stdout: string
    }
    expect(parsed.exitCode).toBe(0)
    expect(parsed.stdout.trim()).toBe('one|two')

    await expect(
      run.execute({
        name: 'demo-skill',
        path: 'scripts/slow.js'
      })
    ).rejects.toThrow(/超时/)

    const largeResult = await run.execute({
      name: 'demo-skill',
      path: 'scripts/large.js'
    })
    if (typeof largeResult !== 'string') {
      throw new Error('unexpected tool result')
    }
    const largeOutput = JSON.parse(largeResult) as { stdout: string }
    expect(largeOutput.stdout.length).toBeLessThanOrEqual(50 * 1024)
  })

  it('rejects symbolic links during installation when the platform permits creating them', async () => {
    const root = await tempDir('huiagent-skill-symlink-')
    const source = await writeSkill(root)
    const outside = join(root, 'outside.txt')
    await writeFile(outside, 'outside')
    try {
      await symlink(outside, join(source, 'references', 'link.md'))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES') return
      throw error
    }
    const db = new HuiDatabase(':memory:')
    databases.push(db)
    const manager = new SkillManager(db, join(root, 'Skills'))
    await expect(manager.installFromDirectory(source)).rejects.toThrow(
      /符号链接/
    )
  })
})
