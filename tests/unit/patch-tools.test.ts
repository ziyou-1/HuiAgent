import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getLocalTools } from '../../src/main/tools/local-tools'

const temporary: string[] = []

async function makeWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'huiagent-patch-'))
  temporary.push(root)
  return root
}

afterEach(async () => {
  while (temporary.length > 0) {
    await rm(temporary.pop()!, { recursive: true, force: true })
  }
})

describe('apply_patch tool', () => {
  it('updates, adds, deletes and moves files in one patch', async () => {
    const root = await makeWorkspace()
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(
      join(root, 'src', 'app.ts'),
      'export function main() {\n  old\n}\n'
    )
    await writeFile(join(root, 'src', 'move.ts'), 'old\n')
    await writeFile(join(root, 'src', 'delete.txt'), 'remove me\n')
    const tool = getLocalTools(root, 'ask').find(
      (item) => item.name === 'apply_patch'
    )
    if (!tool) throw new Error('apply_patch unavailable')

    const patch = `*** Begin Patch
*** Update File: src/app.ts
@@ export function main
 export function main() {
-  old
+  new
 }
*** Add File: src/new.ts
+export {}
*** Delete File: src/delete.txt
*** Update File: src/move.ts
*** Move to: src/moved.ts
@@
-old
+moved
*** End Patch`

    const result = await tool.execute({ patch })
    expect(String(result)).toContain('4 个文件操作')
    expect(await readFile(join(root, 'src', 'app.ts'), 'utf8')).toBe(
      'export function main() {\n  new\n}\n'
    )
    expect(await readFile(join(root, 'src', 'new.ts'), 'utf8')).toBe(
      'export {}\n'
    )
    await expect(stat(join(root, 'src', 'delete.txt'))).rejects.toThrow()
    await expect(stat(join(root, 'src', 'move.ts'))).rejects.toThrow()
    expect(await readFile(join(root, 'src', 'moved.ts'), 'utf8')).toBe(
      'moved\n'
    )
  })

  it('does not partially write files when a later hunk does not match', async () => {
    const root = await makeWorkspace()
    await writeFile(join(root, 'a.txt'), 'alpha\n')
    await writeFile(join(root, 'b.txt'), 'beta\n')
    const tool = getLocalTools(root, 'ask').find(
      (item) => item.name === 'apply_patch'
    )
    if (!tool) throw new Error('apply_patch unavailable')

    await expect(
      tool.execute({
        patch: `*** Begin Patch
*** Update File: a.txt
@@
-alpha
+changed
*** Update File: b.txt
@@
-missing
+changed
*** End Patch`
      })
    ).rejects.toThrow('补丁上下文不匹配')
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('alpha\n')
    expect(await readFile(join(root, 'b.txt'), 'utf8')).toBe('beta\n')
  })

  it('requires approval for paths outside the workspace', async () => {
    const root = await makeWorkspace()
    const outside = join(tmpdir(), `huiagent-patch-outside-${Date.now()}.txt`)
    await writeFile(outside, 'outside\n')
    const tool = getLocalTools(root, 'ask').find(
      (item) => item.name === 'apply_patch'
    )
    if (!tool) throw new Error('apply_patch unavailable')
    const patch = `*** Begin Patch
*** Update File: ${outside}
@@
-outside
+changed
*** End Patch`

    try {
      expect(await tool.requiresApproval?.({ patch })).toBe(true)
      await expect(tool.execute({ patch })).rejects.toThrow('超出当前工作区')
    } finally {
      await rm(outside, { force: true })
    }
  })
})

describe('write_file tool', () => {
  it('creates a new file but refuses to overwrite an existing file', async () => {
    const root = await makeWorkspace()
    const tool = getLocalTools(root, 'ask').find(
      (item) => item.name === 'write_file'
    )
    if (!tool) throw new Error('write_file unavailable')

    await expect(
      tool.execute({ path: 'notes.txt', content: 'first\n' })
    ).resolves.toContain('已写入 notes.txt')
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('first\n')

    await expect(
      tool.execute({ path: 'notes.txt', content: 'replacement\n' })
    ).rejects.toThrow('请使用 apply_patch')
    expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('first\n')
  })
})

describe('todo_write tool', () => {
  it('is available without a workspace and validates status updates', async () => {
    const tool = getLocalTools(null, 'ask').find(
      (item) => item.name === 'todo_write'
    )
    if (!tool) throw new Error('todo_write unavailable')
    const output = await tool.execute({
      todos: [
        { content: '检查现状', status: 'completed' },
        { content: '实现修改', status: 'in_progress' },
        { content: '运行测试', status: 'pending' }
      ]
    })
    expect(String(output)).toContain('待办事项（1/3 完成）')
    expect(String(output)).toContain('[~] 实现修改')
    await expect(
      tool.execute({
        todos: [
          { content: 'A', status: 'in_progress' },
          { content: 'B', status: 'in_progress' }
        ]
      })
    ).rejects.toThrow('最多只能有一个待办')
  })
})

describe('ask_user_question tool', () => {
  it('pauses for a structured answer and returns it to the model', async () => {
    const tool = getLocalTools(null, 'ask').find(
      (item) => item.name === 'ask_user_question'
    )
    if (!tool) throw new Error('ask_user_question unavailable')
    const result = await tool.execute(
      {
        question: '选择哪个方案？',
        header: '方案选择',
        options: [
          { label: '方案 A', description: '改动较小' },
          { label: '方案 B', description: '体验更好' }
        ]
      },
      {
        onQuestion: async (question) => {
          expect(question.header).toBe('方案选择')
          expect(question.options).toHaveLength(2)
          expect(question.allowOther).toBe(true)
          return '方案 B'
        }
      }
    )
    expect(String(result)).toBe('用户回答：方案 B')
  })

  it('fails clearly when the question is cancelled', async () => {
    const tool = getLocalTools(null, 'ask').find(
      (item) => item.name === 'ask_user_question'
    )
    if (!tool) throw new Error('ask_user_question unavailable')
    await expect(
      tool.execute(
        { question: '继续吗？' },
        { onQuestion: async () => null }
      )
    ).rejects.toThrow('用户未在有效时间内回答')
  })
})
