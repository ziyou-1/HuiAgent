import { existsSync } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { TrendlumeSettings } from '@shared/contracts'
import type { HuiDatabase } from '../db/database'
import {
  normalizeTrendlumeBaseUrl,
  normalizeTrendlumeUiUrl
} from './trendlume-client'

const SETTINGS_KEY = 'trendlume.settings'
const DEFAULT_PROJECT_ROOT = 'D:\\Projects\\Trendlume'
const DEFAULT_UI_URL = 'http://127.0.0.1:3001'

export class TrendlumeSettingsService {
  private readonly defaultOutputWorkspace: string

  constructor(
    private readonly db: HuiDatabase,
    artifactsDir: string
  ) {
    this.defaultOutputWorkspace = join(artifactsDir, 'videocreator')
  }

  get(): TrendlumeSettings {
    const stored = this.readStored()
    const fallback = this.defaults()
    const baseUrl =
      typeof stored.baseUrl === 'string' && stored.baseUrl.trim()
        ? stored.baseUrl.trim()
        : fallback.baseUrl
    return {
      baseUrl: safeBaseUrl(baseUrl) ?? fallback.baseUrl,
      uiUrl: safeUiUrl(stored.uiUrl) ?? fallback.uiUrl,
      projectRoot:
        typeof stored.projectRoot === 'string'
          ? stored.projectRoot.trim()
          : fallback.projectRoot,
      outputWorkspace:
        typeof stored.outputWorkspace === 'string' &&
        stored.outputWorkspace.trim()
          ? resolve(stored.outputWorkspace.trim())
          : fallback.outputWorkspace,
      requestTimeoutMs: clampTimeout(stored.requestTimeoutMs)
    }
  }

  async save(input: TrendlumeSettings): Promise<TrendlumeSettings> {
    const baseUrl = normalizeTrendlumeBaseUrl(input.baseUrl)
    const uiUrl = normalizeTrendlumeUiUrl(input.uiUrl)
    const projectRoot = input.projectRoot.trim()
    if (projectRoot) {
      const info = await stat(projectRoot).catch(() => null)
      if (!info?.isDirectory()) throw new Error('Trendlume 项目目录不存在或不是目录')
    }
    const outputWorkspace = resolve(input.outputWorkspace.trim())
    if (!input.outputWorkspace.trim()) throw new Error('请填写视频输出工作区')
    await mkdir(outputWorkspace, { recursive: true })
    const info = await stat(outputWorkspace)
    if (!info.isDirectory()) throw new Error('视频输出工作区不是目录')
    const settings: TrendlumeSettings = {
      baseUrl,
      uiUrl,
      projectRoot,
      outputWorkspace,
      requestTimeoutMs: clampTimeout(input.requestTimeoutMs)
    }
    this.db.setSetting(SETTINGS_KEY, JSON.stringify(settings))
    return settings
  }

  async ensureOutputWorkspace(): Promise<string> {
    const { outputWorkspace } = this.get()
    await mkdir(outputWorkspace, { recursive: true })
    return outputWorkspace
  }

  private defaults(): TrendlumeSettings {
    return {
      baseUrl:
        process.env.HUIAGENT_TRENDLUME_BASE_URL?.trim() ||
        'http://127.0.0.1:8000',
      uiUrl:
        process.env.HUIAGENT_TRENDLUME_UI_URL?.trim() || DEFAULT_UI_URL,
      projectRoot: existsSync(DEFAULT_PROJECT_ROOT) ? DEFAULT_PROJECT_ROOT : '',
      outputWorkspace: this.defaultOutputWorkspace,
      requestTimeoutMs: 60_000
    }
  }

  private readStored(): Partial<TrendlumeSettings> {
    const raw = this.db.getSetting(SETTINGS_KEY)
    if (!raw) return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Partial<TrendlumeSettings>)
        : {}
    } catch {
      return {}
    }
  }
}

function safeBaseUrl(value: string): string | null {
  try {
    return normalizeTrendlumeBaseUrl(value)
  } catch {
    return null
  }
}

function safeUiUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    return normalizeTrendlumeUiUrl(value)
  } catch {
    return null
  }
}

function clampTimeout(value: unknown): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return 60_000
  return Math.min(300_000, Math.max(5_000, Math.round(parsed)))
}
