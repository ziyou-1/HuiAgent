import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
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

export async function resolveInsideWorkspace(
  workspacePath: string,
  userPath: string,
  forWrite = false
): Promise<string> {
  if (!workspacePath) throw new Error('请先在设置中选择工作区')
  const root = await realpath(workspacePath)
  const target = isAbsolute(userPath) ? resolve(userPath) : resolve(root, userPath)
  if (!isInside(root, target)) throw new Error('路径超出当前工作区，操作已拒绝')

  const existing = await nearestExisting(forWrite ? dirname(target) : target)
  const actualExisting = await realpath(existing)
  if (!isInside(root, actualExisting)) throw new Error('路径通过符号链接超出工作区，操作已拒绝')

  const remainder = relative(existing, target)
  const effectiveTarget = resolve(actualExisting, remainder)
  if (!isInside(root, effectiveTarget)) throw new Error('路径超出当前工作区，操作已拒绝')

  if (!forWrite) {
    const info = await stat(effectiveTarget)
    if (!info.isFile() && !info.isDirectory()) throw new Error('目标不是普通文件或目录')
  }
  return effectiveTarget
}

export function relativeWorkspacePath(workspacePath: string, absolutePath: string): string {
  return relative(workspacePath, absolutePath).split(sep).join('/')
}
