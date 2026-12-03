import { readdir, stat } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import type { WorkspaceFileMatch } from '@shared/contracts'
import { classifyAttachment } from './attachment-types'

const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'out',
  'dist',
  'release',
  'coverage',
  '.next',
  '.cache',
  '.venv',
  'venv',
  '__pycache__'
])
const MAX_FILES = 5_000
const MAX_DEPTH = 12

export async function searchWorkspaceFiles(
  workspacePath: string | null,
  query: string
): Promise<WorkspaceFileMatch[]> {
  if (!workspacePath) return []
  const needle = query.trim().toLowerCase()
  const matches: WorkspaceFileMatch[] = []
  let visited = 0

  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || visited >= MAX_FILES) return
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (visited >= MAX_FILES) return
      const fullPath = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name)) {
          await walk(fullPath, depth + 1)
        }
        continue
      }
      if (!entry.isFile()) continue
      visited += 1
      const kind = classifyAttachment(entry.name)
      if (!kind) continue
      const path = relative(workspacePath, fullPath).split('\\').join('/')
      if (
        needle &&
        !path.toLowerCase().includes(needle) &&
        !basename(path).toLowerCase().includes(needle)
      ) {
        continue
      }
      try {
        const info = await stat(fullPath)
        matches.push({
          path,
          name: basename(path),
          size: info.size,
          kind
        })
      } catch {
        // File disappeared during indexing.
      }
    }
  }

  await walk(workspacePath, 0)
  return matches
    .sort((left, right) => {
      const leftExact = left.name.toLowerCase().startsWith(needle) ? 0 : 1
      const rightExact = right.name.toLowerCase().startsWith(needle) ? 0 : 1
      return (
        leftExact - rightExact ||
        left.path.length - right.path.length ||
        left.path.localeCompare(right.path)
      )
    })
    .slice(0, 20)
}
