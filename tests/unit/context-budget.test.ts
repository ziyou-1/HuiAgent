import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatMessage } from '../../src/shared/contracts'
import {
  estimatePromptTokens,
  trimMessagesForContext
} from '../../src/main/agent/context-builder'
import { loadAgentsInstructions } from '../../src/main/agent/agents-instructions'

const temporary: string[] = []

afterEach(async () => {
  while (temporary.length > 0) {
    await rm(temporary.pop()!, { recursive: true, force: true })
  }
})

function message(index: number, size: number): ChatMessage {
  const text = '中'.repeat(size)
  return {
    id: String(index),
    sessionId: 'session-1',
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: text,
    parts: [{ type: 'text', text }],
    createdAt: new Date(2026, 0, index + 1).toISOString()
  }
}

describe('context budget', () => {
  it('estimates CJK text more conservatively than ASCII text', () => {
    expect(estimatePromptTokens('中'.repeat(100))).toBe(100)
    expect(estimatePromptTokens('a'.repeat(100))).toBe(25)
  })

  it('keeps the newest messages and trims older oversized context', () => {
    const messages = Array.from({ length: 8 }, (_, index) =>
      message(index, 15_000)
    )
    const trimmed = trimMessagesForContext(messages, 20_000)
    expect(trimmed.length).toBeLessThan(messages.length)
    expect(trimmed.at(-1)?.id).toBe('7')
    expect(trimmed[0]?.id).not.toBe('0')
  })

  it('truncates a single oversized message before sending it to the model', () => {
    const [trimmed] = trimMessagesForContext([message(0, 80_000)], 12_000)
    expect(trimmed?.parts[0]).toMatchObject({
      type: 'text'
    })
    if (trimmed?.parts[0]?.type === 'text') {
      expect(trimmed.parts[0].text.length).toBeLessThan(80_000)
      expect(trimmed.parts[0].text).toContain('上下文已截断')
    }
  })

  it('loads workspace AGENTS.md instructions when present', async () => {
    const root = await mkdtemp(join(tmpdir(), 'huiagent-agents-'))
    temporary.push(root)
    await writeFile(
      join(root, 'AGENTS.md'),
      '# Project rules\n\nUse pnpm and keep changes small.\n'
    )
    expect(await loadAgentsInstructions(root)).toContain('Use pnpm')
    expect(await loadAgentsInstructions(null)).toBe('')
  })

  it('loads nested AGENTS.md files for paths touched by tools', async () => {
    const root = await mkdtemp(join(tmpdir(), 'huiagent-agents-nested-'))
    temporary.push(root)
    await mkdir(join(root, 'src', 'components'), { recursive: true })
    await writeFile(join(root, 'AGENTS.md'), 'root rule\n')
    await writeFile(join(root, 'src', 'AGENTS.md'), 'src rule\n')
    await writeFile(
      join(root, 'src', 'components', 'AGENTS.md'),
      'component rule\n'
    )

    const text = await loadAgentsInstructions(root, [
      'src/components/Button.tsx'
    ])
    expect(text.indexOf('root rule')).toBeLessThan(text.indexOf('src rule'))
    expect(text.indexOf('src rule')).toBeLessThan(
      text.indexOf('component rule')
    )
    expect(text).toContain('### src/components/AGENTS.md')

    const unrelated = await loadAgentsInstructions(root, ['README.md'])
    expect(unrelated).toContain('root rule')
    expect(unrelated).not.toContain('component rule')
  })

  it('includes AGENTS.md from a repository root above the workspace', async () => {
    const repository = await mkdtemp(join(tmpdir(), 'huiagent-agents-repo-'))
    temporary.push(repository)
    const workspace = join(repository, 'packages', 'app')
    await mkdir(join(repository, '.git'))
    await mkdir(workspace, { recursive: true })
    await writeFile(join(repository, 'AGENTS.md'), 'repository rule\n')
    await writeFile(join(workspace, 'AGENTS.md'), 'workspace rule\n')

    const text = await loadAgentsInstructions(workspace)
    expect(text).toContain('repository rule')
    expect(text).toContain('workspace rule')
    expect(text).toContain('### AGENTS.md')
    expect(text).toContain('### packages/app/AGENTS.md')
  })
})
