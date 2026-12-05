import { readFile, realpath, stat } from 'node:fs/promises'
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep
} from 'node:path'

const MAX_INSTRUCTIONS_CHARS = 16_000
const MAX_TOTAL_INSTRUCTIONS_CHARS = 24_000
const MAX_TOUCHED_DIRECTORIES = 30
const cache = new Map<
  string,
  { mtimeMs: number; size: number; text: string }
>()

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function findRepositoryRoot(workspacePath: string): Promise<string> {
  let current = resolve(workspacePath)
  for (;;) {
    const info = await stat(join(current, '.git')).catch(() => null)
    if (info?.isDirectory() || info?.isFile()) return current
    const parent = dirname(current)
    if (parent === current) return resolve(workspacePath)
    current = parent
  }
}

async function readInstructions(file: string): Promise<string> {
  try {
    const info = await stat(file)
    if (!info.isFile()) return ''
    const cached = cache.get(file)
    if (
      cached &&
      cached.mtimeMs === info.mtimeMs &&
      cached.size === info.size
    ) {
      return cached.text
    }
    const text = (await readFile(file, 'utf8'))
      .replace(/\r\n/g, '\n')
      .trim()
      .slice(0, MAX_INSTRUCTIONS_CHARS)
    cache.set(file, { mtimeMs: info.mtimeMs, size: info.size, text })
    return text
  } catch {
    return ''
  }
}

function pathDepth(root: string, path: string): number {
  return relative(root, path).split(sep).filter(Boolean).length
}

async function scopedDirectories(
  workspaceRoot: string,
  touchedPaths: string[]
): Promise<string[]> {
  const directories = new Set<string>()
  for (const userPath of touchedPaths.slice(0, MAX_TOUCHED_DIRECTORIES)) {
    if (!userPath.trim()) continue
    const absolute = isAbsolute(userPath)
      ? resolve(userPath)
      : resolve(workspaceRoot, userPath)
    if (!isInside(workspaceRoot, absolute)) continue
    const info = await stat(absolute).catch(() => null)
    let current = info?.isDirectory() ? absolute : dirname(absolute)
    for (;;) {
      if (!isInside(workspaceRoot, current)) break
      directories.add(current)
      if (current === workspaceRoot) break
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  return [...directories]
}

export async function loadAgentsInstructions(
  workspacePath: string | null,
  touchedPaths: string[] = []
): Promise<string> {
  if (!workspacePath) return ''
  const workspaceRoot = await realpath(workspacePath).catch(() =>
    resolve(workspacePath)
  )
  const repositoryRoot = await findRepositoryRoot(workspaceRoot)
  const directories = new Set<string>()

  let current = workspaceRoot
  for (;;) {
    directories.add(current)
    if (!isInside(repositoryRoot, current)) break
    if (current === repositoryRoot) break
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }

  for (const directory of await scopedDirectories(
    workspaceRoot,
    touchedPaths
  )) {
    directories.add(directory)
  }

  const ordered = [...directories].sort(
    (left, right) =>
      pathDepth(repositoryRoot, left) - pathDepth(repositoryRoot, right) ||
      left.localeCompare(right)
  )
  const sections: string[] = []
  let used = 0
  for (const directory of ordered) {
    const file = join(directory, 'AGENTS.md')
    const text = await readInstructions(file)
    if (!text) continue
    const labelBase =
      repositoryRoot === workspaceRoot ? workspaceRoot : repositoryRoot
    const label = relative(labelBase, file).split(sep).join('/')
    const remaining = MAX_TOTAL_INSTRUCTIONS_CHARS - used
    if (remaining <= 0) break
    const section = `### ${label}\n${text.slice(0, remaining)}`
    sections.push(section)
    used += section.length
  }
  return sections.join('\n\n')
}
