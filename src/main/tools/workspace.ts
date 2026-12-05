import { constants } from 'node:fs'
import { access, lstat, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function nearestExisting(path: string): Promise<string> {
  let current = path
  for (;;) {
    try {
      await access(current, constants.F_OK)
      return current
    } catch {
      const parent = dirname(current)
      if (parent === current) throw new Error('无法解析目标路径')
      current = parent
    }
  }
}

async function realpathIfExists(path: string): Promise<string | null> {
  try {
    await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  return realpath(path)
}

export async function resolveInsideWorkspace(
  workspacePath: string,
  userPath: string,
  forWrite = false
): Promise<string> {
  const resolved = await resolveToolPath(workspacePath, userPath, {
    fullAccess: false,
    allowExternal: false,
    forWrite
  })
  return resolved.target
}

export interface ToolPathOptions {
  fullAccess: boolean
  allowExternal: boolean
  forWrite: boolean
}

export interface ToolPathResult {
  target: string
  external: boolean
}

export async function resolveToolPath(
  workspacePath: string | null,
  userPath: string,
  options: ToolPathOptions
): Promise<ToolPathResult> {
  if (options.fullAccess) {
    const base = workspacePath
      ? await realpath(workspacePath).catch(() => resolve(workspacePath))
      : homedir()
    const target = isAbsolute(userPath) ? resolve(userPath) : resolve(base, userPath)
    if (!options.forWrite) {
      const info = await stat(target)
      if (!info.isFile() && !info.isDirectory()) {
        throw new Error('目标不是普通文件或目录')
      }
    }
    return {
      target,
      external: workspacePath ? !isInside(base, target) : true
    }
  }

  if (!workspacePath) throw new Error('请先在设置中选择工作区')
  const root = await realpath(workspacePath)
  const target = isAbsolute(userPath) ? resolve(userPath) : resolve(root, userPath)
  const resolvedTarget = await realpathIfExists(target)
  let effectiveTarget: string
  let external: boolean
  if (resolvedTarget) {
    effectiveTarget = resolvedTarget
    external = !isInside(root, target) || !isInside(root, resolvedTarget)
  } else {
    const existing = await nearestExisting(
      options.forWrite ? dirname(target) : target
    )
    const actualExisting = await realpath(existing)
    const remainder = relative(existing, target)
    effectiveTarget = resolve(actualExisting, remainder)
    external =
      !isInside(root, target) ||
      !isInside(root, actualExisting) ||
      !isInside(root, effectiveTarget)
  }
  if (external && !options.allowExternal) {
    throw new Error('路径超出当前工作区，操作已拒绝')
  }

  if (!options.forWrite) {
    const info = await stat(effectiveTarget)
    if (!info.isFile() && !info.isDirectory()) throw new Error('目标不是普通文件或目录')
  }
  return { target: effectiveTarget, external }
}

export async function isExternalToolPath(
  workspacePath: string | null,
  userPath: string,
  _forWrite = false
): Promise<boolean> {
  if (!workspacePath) return true
  try {
    return (
      await resolveToolPath(workspacePath, userPath, {
        fullAccess: false,
        allowExternal: true,
        forWrite: true
      })
    ).external
  } catch {
    return true
  }
}

export function relativeWorkspacePath(workspacePath: string, absolutePath: string): string {
  return relative(workspacePath, absolutePath).split(sep).join('/')
}
