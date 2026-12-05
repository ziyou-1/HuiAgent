import type { PermissionMode } from '@shared/contracts'
import type { ToolSpec } from '../tools/types'
import { isExternalToolPath, resolveInsideWorkspace, resolveToolPath } from '../tools/workspace'
import { runProcess } from '../runtime/process'

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('工具参数必须是对象')
  }
  return input as Record<string, unknown>
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function safeRef(value: string): string {
  if (!value) return ''
  if (value.startsWith('-') || !/^[A-Za-z0-9._/@{}~^:-]+$/.test(value)) {
    throw new Error('Git 引用格式无效')
  }
  return value
}

export class GitManager {
  getTools(workspacePath: string | null, permissionMode: PermissionMode): ToolSpec[] {
    if (!workspacePath) return []
    const fullAccess = permissionMode === 'full'

    const resolveReadPath = async (value: string): Promise<string> =>
      resolveInsideWorkspace(workspacePath, value)

    const resolveGitPath = async (value: string): Promise<string> =>
      (
        await resolveToolPath(workspacePath, value, {
          fullAccess: false,
          allowExternal: false,
          forWrite: true
        })
      ).target

    const resolveWritePath = async (
      value: string,
      context?: { approved?: boolean; permissionMode?: PermissionMode }
    ): Promise<string> =>
      (
        await resolveToolPath(workspacePath, value, {
          fullAccess,
          allowExternal:
            fullAccess ||
            context?.permissionMode === 'full' ||
            context?.approved === true,
          forWrite: true
        })
      ).target

    return [
      {
        name: 'git_status',
        accessKey: 'git:status',
        displayName: 'Git 状态',
        description: '查看当前工作区 Git 分支、暂存区和工作树状态。',
        source: 'git',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        execute: async (_input, context) =>
          this.git(workspacePath, ['status', '--short', '--branch'], context?.signal)
      },
      {
        name: 'git_diff',
        accessKey: 'git:diff',
        displayName: 'Git 差异',
        description: '查看工作树或暂存区差异。',
        source: 'git',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            cached: { type: 'boolean', description: '查看暂存区差异' },
            path: { type: 'string', description: '可选文件路径' }
          },
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const args = ['diff', '--no-ext-diff']
          if (value.cached === true) args.push('--cached')
          if (str(value.path)) args.push('--', await resolveGitPath(str(value.path)))
          return this.git(workspacePath, args, context?.signal)
        }
      },
      {
        name: 'git_log',
        accessKey: 'git:log',
        displayName: 'Git 历史',
        description: '查看最近提交历史。',
        source: 'git',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 50 },
            path: { type: 'string' }
          },
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const limit = Math.max(1, Math.min(50, Number(value.limit ?? 20)))
          const args = [
            'log',
            `-${limit}`,
            '--date=iso',
            '--pretty=format:%h %ad %an %s'
          ]
          if (str(value.path)) args.push('--', await resolveReadPath(str(value.path)))
          return this.git(workspacePath, args, context?.signal)
        }
      },
      {
        name: 'git_blame',
        accessKey: 'git:blame',
        displayName: 'Git Blame',
        description: '查看文件指定行范围的提交来源。',
        source: 'git',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            startLine: { type: 'integer', minimum: 1 },
            endLine: { type: 'integer', minimum: 1 }
          },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const file = await resolveReadPath(str(value.path))
          const args = ['blame', '--date=short']
          if (value.startLine !== undefined) {
            const start = Math.max(1, Number(value.startLine))
            const end = Math.max(start, Number(value.endLine ?? start))
            args.push(`-L${start},${end}`)
          }
          args.push('--', file)
          return this.git(workspacePath, args, context?.signal)
        }
      },
      {
        name: 'git_stage',
        accessKey: 'git:stage',
        displayName: '暂存 Git 改动',
        description: '将指定文件加入 Git 暂存区。',
        source: 'git',
        risk: 'write',
        approval: 'dynamic',
        requiresApproval: async (input) => {
          const paths = inputObject(input).paths
          if (!Array.isArray(paths) || paths.length === 0) return true
          for (const item of paths) {
            if (
              typeof item !== 'string' ||
              (await isExternalToolPath(workspacePath, item, true))
            ) {
              return true
            }
          }
          return false
        },
        inputSchema: {
          type: 'object',
          properties: {
            paths: {
              type: 'array',
              items: { type: 'string' },
              description: '要暂存的相对路径'
            }
          },
          required: ['paths'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          if (!Array.isArray(value.paths) || value.paths.length === 0) {
            throw new Error('缺少要暂存的文件路径')
          }
          const files: string[] = []
          for (const item of value.paths) {
            if (typeof item !== 'string') throw new Error('路径必须是字符串')
            files.push(await resolveGitPath(item))
          }
          return this.git(workspacePath, ['add', '--', ...files], context?.signal)
        }
      },
      {
        name: 'git_unstage',
        accessKey: 'git:unstage',
        displayName: '取消 Git 暂存',
        description: '从暂存区移除指定文件，不删除工作树内容。',
        source: 'git',
        risk: 'write',
        approval: 'dynamic',
        inputSchema: {
          type: 'object',
          properties: {
            paths: { type: 'array', items: { type: 'string' } }
          },
          required: ['paths'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const files: string[] = []
          for (const item of Array.isArray(value.paths) ? value.paths : []) {
            if (typeof item !== 'string') throw new Error('路径必须是字符串')
            files.push(await resolveGitPath(item))
          }
          if (files.length === 0) throw new Error('缺少文件路径')
          return this.git(
            workspacePath,
            ['restore', '--staged', '--', ...files],
            context?.signal
          )
        }
      },
      {
        name: 'git_commit',
        accessKey: 'git:commit',
        displayName: '创建 Git 提交',
        description: '提交当前暂存区内容，不自动暂存、不跳过钩子。',
        source: 'git',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            message: { type: 'string', description: '提交信息' }
          },
          required: ['message'],
          additionalProperties: false
        },
        describeInput: (input) =>
          `Git 提交：${str(inputObject(input).message).slice(0, 200)}`,
        execute: async (input, context) => {
          const message = str(inputObject(input).message).trim()
          if (!message) throw new Error('提交信息不能为空')
          return this.git(workspacePath, ['commit', '-m', message], context?.signal)
        }
      },
      {
        name: 'git_worktree_list',
        accessKey: 'git:worktree:list',
        displayName: '列出 Git Worktree',
        description: '列出当前仓库的 worktree。',
        source: 'git',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        execute: async (_input, context) =>
          this.git(
            workspacePath,
            ['worktree', 'list', '--porcelain'],
            context?.signal
          )
      },
      {
        name: 'git_worktree_create',
        accessKey: 'git:worktree:create',
        displayName: '创建 Git Worktree',
        description: '在指定目录创建 worktree，可指定已有分支或提交。',
        source: 'git',
        risk: 'write',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            ref: { type: 'string', description: '可选分支或提交；默认使用 HEAD detached' }
          },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const value = inputObject(input)
          const target = await resolveWritePath(str(value.path), context)
          const args = ['worktree', 'add', target]
          if (str(value.ref)) args.push(safeRef(str(value.ref)))
          return this.git(workspacePath, args, context?.signal)
        }
      },
      {
        name: 'git_worktree_remove',
        accessKey: 'git:worktree:remove',
        displayName: '移除 Git Worktree',
        description: '移除指定 worktree 的注册；不强制删除包含未提交改动的目录。',
        source: 'git',
        risk: 'execute',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
          additionalProperties: false
        },
        execute: async (input, context) => {
          const target = await resolveWritePath(str(inputObject(input).path), context)
          return this.git(
            workspacePath,
            ['worktree', 'remove', target],
            context?.signal
          )
        }
      }
    ]
  }

  private async git(
    cwd: string,
    args: string[],
    signal?: AbortSignal
  ): Promise<string> {
    const result = await runProcess('git', args, {
      cwd,
      timeoutMs: 60_000,
      maxOutputChars: 50 * 1024,
      signal
    })
    if (result.code !== 0) {
      throw new Error(
        `git ${args[0] ?? ''} 失败（退出码 ${result.code}）\n${result.output.slice(-8_000)}`
      )
    }
    return result.output || '(无输出)'
  }
}
