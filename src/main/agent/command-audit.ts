import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findDestructiveCommands } from './command-guard'

export interface CommandAuditEntry {
  id: string
  createdAt: string
  sessionId: string
  runId: string
  toolCallId: string | null
  permissionMode: string
  workspace: string
  command: string
  destructive: boolean
  patterns: string[]
  exitCode: number | null
  timedOut: boolean
  outputChars: number
  error: string | null
}

export class CommandAuditService {
  private readonly root: string

  constructor(dataDir: string) {
    this.root = join(dataDir, 'command-audit')
  }

  async record(
    entry: Omit<CommandAuditEntry, 'id' | 'createdAt'>
  ): Promise<string> {
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    const path = join(this.root, `${createdAt.replace(/[:.]/g, '-')}-${id}.json`)
    await mkdir(this.root, { recursive: true })
    await writeFile(
      path,
      JSON.stringify({ id, createdAt, ...entry }, null, 2),
      'utf8'
    )
    return path
  }

  static summarize(command: string): { destructive: boolean; patterns: string[] } {
    const findings = findDestructiveCommands(command)
    return {
      destructive: findings.length > 0,
      patterns: findings.map((finding) => finding.pattern)
    }
  }
}
