import type {
  MemoryDraft,
  MemoryRecord
} from '@shared/contracts'
import {
  MAX_PROMPT_MEMORIES,
  MAX_PROMPT_MEMORY_CHARS
} from '@shared/defaults'
import type { HuiDatabase } from '../db/database'
import type { ToolSpec } from '../tools/types'

function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少 ${name}`)
  return value.trim()
}

export class MemoryService {
  constructor(private readonly db: HuiDatabase) {}

  list(): MemoryRecord[] {
    return this.db.listMemories()
  }

  search(
    query: string,
    workspacePath: string | null,
    limit = 8,
    ownerAgentId?: string | null
  ): MemoryRecord[] {
    const trimmed = query.trim()
    if (!trimmed) return []
    try {
      if ([...trimmed].length >= 3) {
        const fts = this.db.searchMemoriesFts(
          trimmed,
          workspacePath,
          limit,
          ownerAgentId
        )
        if (fts.length > 0) return fts
      }
    } catch {
      // FTS syntax can reject unusual punctuation; LIKE remains a safe fallback.
    }
    return this.db.searchMemoriesLike(trimmed, workspacePath, limit, ownerAgentId)
  }

  save(draft: MemoryDraft): MemoryRecord {
    const key = draft.key.trim()
    const content = draft.content.trim()
    if (!key) throw new Error('记忆标题不能为空')
    if (!content) throw new Error('记忆内容不能为空')
    if (key.length > 120) throw new Error('记忆标题不能超过 120 字符')
    if (content.length > 4_000) throw new Error('记忆内容不能超过 4,000 字符')
    return this.db.saveMemory({ ...draft, key, content })
  }

  remove(id: string): void {
    this.db.deleteMemory(id)
  }

  buildPromptSection(
    query: string,
    workspacePath: string | null,
    ownerAgentId: string | null = null
  ): string {
    const records = this.search(
      query,
      workspacePath,
      MAX_PROMPT_MEMORIES,
      ownerAgentId
    )
    if (records.length === 0) return ''
    let used = 0
    const lines: string[] = []
    for (const record of records) {
      const line = `- ${record.key}: ${record.content}`
      if (used + line.length > MAX_PROMPT_MEMORY_CHARS) break
      used += line.length
      lines.push(line)
    }
    return lines.length > 0 ? `## 相关长期记忆\n${lines.join('\n')}` : ''
  }

  getTools(
    workspacePath: string | null,
    sourceSessionId?: string,
    ownerAgentId: string | null = null
  ): ToolSpec[] {
    return [
      {
        name: 'memory_save',
        displayName: '保存长期记忆',
        description:
          '保存用户明确表达的偏好、事实或长期有效的信息。不要保存密钥、密码等敏感凭证。',
        source: 'memory',
        risk: 'write',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            key: { type: 'string', description: '简短记忆标题' },
            content: { type: 'string', description: '需要长期保留的内容' },
            scope: {
              type: 'string',
              enum: ['global', 'workspace'],
              description: 'global 表示所有会话可用，workspace 仅当前工作区可用'
            }
          },
          required: ['key', 'content']
        },
        execute: async (input) => {
          const args = input as Record<string, unknown>
          const scope = args.scope === 'workspace' ? 'workspace' : 'global'
          if (scope === 'workspace' && !workspacePath) {
            throw new Error('没有选择工作区，无法保存工作区记忆')
          }
          const saved = this.save({
            key: requireText(args.key, '记忆标题'),
            content: requireText(args.content, '记忆内容'),
            scope,
            workspacePath,
            sourceSessionId: sourceSessionId ?? null,
            ownerAgentId
          })
          return JSON.stringify({ saved: true, id: saved.id, key: saved.key })
        }
      },
      {
        name: 'memory_search',
        displayName: '搜索长期记忆',
        description: '按主题或关键词搜索已经保存的长期记忆。',
        source: 'memory',
        risk: 'read',
        approval: 'never',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词' },
            limit: { type: 'integer', minimum: 1, maximum: 20 }
          },
          required: ['query']
        },
        execute: async (input) => {
          const args = input as Record<string, unknown>
          const records = this.search(
            requireText(args.query, '搜索关键词'),
            workspacePath,
            Math.min(20, Math.max(1, Number(args.limit ?? 8))),
            ownerAgentId
          )
          return JSON.stringify(
            records.map((record) => ({
              id: record.id,
              key: record.key,
              content: record.content,
              scope: record.scope
            })),
            null,
            2
          )
        }
      },
      {
        name: 'memory_delete',
        displayName: '删除长期记忆',
        description: '删除一条不再准确的长期记忆，需要提供记忆 ID。',
        source: 'memory',
        risk: 'write',
        approval: 'always',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '记忆 ID' }
          },
          required: ['id']
        },
        execute: async (input) => {
          const args = input as Record<string, unknown>
          const id = requireText(args.id, '记忆 ID')
          const existing = this.db.getMemory(id)
          if (!existing) throw new Error('记忆不存在')
          if (existing.ownerAgentId !== ownerAgentId) {
            throw new Error('不能删除其他 Agent 的记忆')
          }
          this.remove(id)
          return JSON.stringify({ deleted: true, id, key: existing.key })
        }
      }
    ]
  }
}
