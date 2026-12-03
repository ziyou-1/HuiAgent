import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FeedbackInput } from '@shared/contracts'

export class FeedbackService {
  private readonly root: string

  constructor(dataDir: string) {
    this.root = join(dataDir, 'feedback')
  }

  async save(input: FeedbackInput): Promise<string> {
    const text = input.text.trim()
    if (!text) throw new Error('反馈内容不能为空')
    if (text.length > 4_000) throw new Error('反馈内容不能超过 4000 字符')
    await mkdir(this.root, { recursive: true })
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    const path = join(this.root, `${createdAt.replace(/[:.]/g, '-')}-${id}.json`)
    await writeFile(
      path,
      JSON.stringify(
        {
          id,
          createdAt,
          sessionId: input.sessionId,
          text,
          appVersion: process.env.npm_package_version ?? null
        },
        null,
        2
      ),
      'utf8'
    )
    return path
  }
}
