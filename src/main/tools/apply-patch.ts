import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { MAX_FILE_BYTES } from '@shared/defaults'

const MAX_PATCH_CHARS = MAX_FILE_BYTES
const MAX_PATCH_FILES = 40

type PatchKind = 'add' | 'update' | 'delete'

interface PatchHunk {
  hint: string
  lines: string[]
}

interface FilePatch {
  kind: PatchKind
  path: string
  moveTo?: string
  hunks: PatchHunk[]
  addLines: string[]
}

export type PatchPathResolver = (
  path: string,
  forWrite: boolean
) => Promise<string>

function patchError(message: string): Error {
  return new Error(`补丁格式错误：${message}`)
}

function parseFileHeader(line: string): { kind: PatchKind; path: string } | null {
  const prefixes: Array<[string, PatchKind]> = [
    ['*** Add File: ', 'add'],
    ['*** Update File: ', 'update'],
    ['*** Delete File: ', 'delete']
  ]
  for (const [prefix, kind] of prefixes) {
    if (!line.startsWith(prefix)) continue
    const path = line.slice(prefix.length).trim()
    if (!path) throw patchError('文件路径不能为空')
    return { kind, path }
  }
  return null
}

function pushHunkLine(current: PatchHunk | null, line: string): void {
  if (!current) {
    if (!line.trim()) return
    throw patchError('修改内容必须位于 @@ hunk 中')
  }
  if (!line) {
    current.lines.push(' ')
    return
  }
  if (line[0] !== ' ' && line[0] !== '+' && line[0] !== '-') {
    throw patchError(`无法识别的 hunk 行：${line.slice(0, 80)}`)
  }
  current.lines.push(line)
}

export function parsePatch(patch: string): FilePatch[] {
  if (!patch.trim()) throw patchError('补丁内容为空')
  if (patch.length > MAX_PATCH_CHARS) {
    throw new Error(`补丁超过 ${MAX_PATCH_CHARS} 字符上限`)
  }

  const lines = patch.replace(/\r\n/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (lines[0]?.trim() !== '*** Begin Patch') {
    throw patchError('首行必须是 *** Begin Patch')
  }

  const patches: FilePatch[] = []
  let current: FilePatch | null = null
  let currentHunk: PatchHunk | null = null
  let ended = false

  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (ended) {
      if (line.trim()) throw patchError('*** End Patch 之后不能包含内容')
      continue
    }
    if (line.trim() === '*** End Patch') {
      ended = true
      continue
    }

    const header = parseFileHeader(line)
    if (header) {
      current = {
        ...header,
        hunks: [],
        addLines: []
      }
      patches.push(current)
      currentHunk = null
      continue
    }

    if (line.startsWith('*** Move to: ')) {
      if (!current || current.kind !== 'update') {
        throw patchError('*** Move to 只能用于 Update File')
      }
      const target = line.slice('*** Move to: '.length).trim()
      if (!target) throw patchError('移动目标路径不能为空')
      current.moveTo = target
      continue
    }

    if (line.startsWith('@@')) {
      if (!current || current.kind !== 'update') {
        throw patchError('@@ hunk 只能用于 Update File')
      }
      currentHunk = {
        hint: line.slice(2).trim(),
        lines: []
      }
      current.hunks.push(currentHunk)
      continue
    }

    if (!current) {
      if (line.trim()) throw patchError('文件头之前不能包含内容')
      continue
    }

    if (current.kind === 'add') {
      if (!line.startsWith('+')) {
        throw patchError(`新增文件 ${current.path} 的每一行都必须以 + 开头`)
      }
      current.addLines.push(line.slice(1))
      continue
    }

    if (current.kind === 'delete') {
      if (line.trim()) throw patchError('删除文件不应包含内容')
      continue
    }

    pushHunkLine(currentHunk, line)
  }

  if (!ended) throw patchError('缺少 *** End Patch')
  if (patches.length === 0) throw patchError('没有文件操作')
  if (patches.length > MAX_PATCH_FILES) {
    throw new Error(`单个补丁最多修改 ${MAX_PATCH_FILES} 个文件`)
  }
  for (const item of patches) {
    if (item.kind === 'update' && item.hunks.length === 0 && !item.moveTo) {
      throw patchError(`文件 ${item.path} 没有 hunk 或移动目标`)
    }
    for (const hunk of item.hunks) {
      if (hunk.lines.length === 0) {
        throw patchError(`文件 ${item.path} 包含空 hunk`)
      }
    }
  }
  return patches
}

export function patchFilePaths(patch: string): string[] {
  const paths = new Set<string>()
  for (const item of parsePatch(patch)) {
    paths.add(item.path)
    if (item.moveTo) paths.add(item.moveTo)
  }
  return [...paths]
}

function hunkPrefixes(hunk: PatchHunk): {
  before: string[]
  after: string[]
} {
  const before: string[] = []
  const after: string[] = []
  for (const line of hunk.lines) {
    const prefix = line[0]
    const text = line.slice(1)
    if (prefix === ' ' || prefix === '-') before.push(text)
    if (prefix === ' ' || prefix === '+') after.push(text)
  }
  return { before, after }
}

function applyHunks(
  original: string,
  hunks: PatchHunk[],
  path: string
): string {
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const lines = original.split(/\r?\n/)
  let cursor = 0

  for (let hunkIndex = 0; hunkIndex < hunks.length; hunkIndex += 1) {
    const hunk = hunks[hunkIndex]
    if (!hunk) continue
    const { before, after } = hunkPrefixes(hunk)
    let searchStart = cursor
    if (hunk.hint) {
      const hinted = lines.findIndex(
        (line, index) => index >= cursor && line.includes(hunk.hint)
      )
      if (hinted >= 0) searchStart = hinted
    }

    let match = -1
    if (before.length === 0) {
      match = Math.min(searchStart, lines.length)
    } else {
      for (let index = searchStart; index <= lines.length - before.length; index += 1) {
        if (before.every((line, offset) => lines[index + offset] === line)) {
          match = index
          break
        }
      }
    }
    if (match < 0) {
      throw new Error(
        `补丁上下文不匹配：${path} 的第 ${hunkIndex + 1} 个 hunk。请重新读取文件后生成更小的补丁。`
      )
    }
    lines.splice(match, before.length, ...after)
    cursor = match + after.length
  }
  return lines.join(eol)
}

async function assertWritableFile(path: string): Promise<number> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error(`目标不是文件：${path}`)
  if (info.size > MAX_FILE_BYTES) {
    throw new Error(`文件超过 1 MB，无法通过补丁修改：${path}`)
  }
  return info.size
}

export async function applyPatch(
  patch: string,
  resolvePath: PatchPathResolver
): Promise<string> {
  const patches = parsePatch(patch)
  const writes: Array<{ target: string; content: string; display: string }> = []
  const deletes: Array<{ target: string; display: string }> = []
  const details: string[] = []

  for (const item of patches) {
    const target = await resolvePath(item.path, true)
    if (item.kind === 'add') {
      const existing = await stat(target).catch(() => null)
      if (existing) throw new Error(`新增文件已存在：${item.path}`)
      const content =
        item.addLines.length > 0 ? `${item.addLines.join('\n')}\n` : ''
      if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
        throw new Error(`新增文件超过 1 MB：${item.path}`)
      }
      writes.push({ target, content, display: item.path })
      details.push(`- 新增 ${item.path}`)
      continue
    }

    if (item.kind === 'delete') {
      await assertWritableFile(target)
      deletes.push({ target, display: item.path })
      details.push(`- 删除 ${item.path}`)
      continue
    }

    await assertWritableFile(target)
    const original = await readFile(target, 'utf8')
    const updated = applyHunks(original, item.hunks, item.path)
    if (Buffer.byteLength(updated, 'utf8') > MAX_FILE_BYTES) {
      throw new Error(`修改后的文件超过 1 MB：${item.path}`)
    }
    if (item.moveTo) {
      const movedTarget = await resolvePath(item.moveTo, true)
      const existing = await stat(movedTarget).catch(() => null)
      if (existing) throw new Error(`移动目标已存在：${item.moveTo}`)
      writes.push({ target: movedTarget, content: updated, display: item.moveTo })
      deletes.push({ target, display: item.path })
      details.push(`- 移动并修改 ${item.path} → ${item.moveTo}`)
    } else {
      writes.push({ target, content: updated, display: item.path })
      details.push(`- 修改 ${item.path}`)
    }
  }

  for (const write of writes) {
    await mkdir(dirname(write.target), { recursive: true })
    await writeFile(write.target, write.content, 'utf8')
  }
  for (const deletion of deletes) {
    const duplicateWrite = writes.some((write) => write.target === deletion.target)
    if (duplicateWrite) continue
    await unlink(deletion.target)
  }

  return `已应用补丁，共 ${patches.length} 个文件操作。\n${details.join('\n')}`
}
