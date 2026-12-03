import { APICallError, generateText, type LanguageModel } from 'ai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { ProviderDraft, ProviderProfile } from '@shared/contracts'
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from '@shared/defaults'
import type { HuiDatabase, ProviderRecord } from '../db/database'
import type { SecretStore } from '../security/secret-store'

const TEST_TIMEOUT_MS = 25_000

function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('Base URL 格式不正确')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Base URL 只支持 http 或 https')
  }
  return trimmed
}

export function describeProviderError(error: unknown): string {
  if (error instanceof APICallError) {
    const status = error.statusCode
    if (status === 401 || status === 403) return 'API Key 无效或没有访问权限'
    if (status === 404) return '接口或模型不存在，请检查 Base URL 和模型名称'
    if (status === 429) return '请求过于频繁或额度不足，请稍后再试'
    if (status && status >= 500) return `模型服务暂时不可用（HTTP ${status}）`
    return error.message
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError') return '请求已取消或超时'
    return error.message
  }
  return String(error)
}

export class ProviderService {
  constructor(
    private readonly db: HuiDatabase,
    private readonly secrets: SecretStore
  ) {}

  list(): ProviderProfile[] {
    return this.db.listProviders().map(({ apiKeyEncrypted: _apiKeyEncrypted, ...profile }) => profile)
  }

  save(draft: ProviderDraft): ProviderProfile {
    if (!draft.name.trim()) throw new Error('请填写配置名称')
    if (!draft.model.trim()) throw new Error('请填写模型名称')
    const baseUrl = normalizeBaseUrl(draft.baseUrl)
    const existing = draft.id ? this.db.getProvider(draft.id) : null
    if (draft.id && !existing) throw new Error('模型配置不存在')
    const suppliedKey = draft.apiKey?.trim()
    if (!suppliedKey && !existing) throw new Error('请填写 API Key')
    const encrypted = suppliedKey ? this.secrets.encrypt(suppliedKey) : existing!.apiKeyEncrypted
    const result = this.db.saveProvider({ ...draft, baseUrl }, encrypted)
    const { apiKeyEncrypted: _apiKeyEncrypted, ...profile } = result
    return profile
  }

  remove(id: string): void {
    this.db.deleteProvider(id)
  }

  setDefault(id: string): void {
    this.db.setDefaultProvider(id)
  }

  getDefaultRecord(): ProviderRecord {
    const provider = this.db.getDefaultProvider()
    if (!provider) throw new Error('还没有配置模型，请先在设置中添加 DeepSeek 或其他 OpenAI 兼容服务')
    return provider
  }

  getModel(record?: ProviderRecord): LanguageModel {
    const provider = record ?? this.getDefaultRecord()
    const apiKey = this.secrets.decrypt(provider.apiKeyEncrypted)
    const client = createOpenAICompatible({
      name: `huiagent-${provider.id}`,
      baseURL: provider.baseUrl,
      apiKey
    })
    return client(provider.model)
  }

  async test(draft: ProviderDraft): Promise<{ ok: boolean; message: string }> {
    try {
      if (!draft.baseUrl.trim() || !draft.model.trim()) {
        throw new Error('请填写 Base URL 和模型名称')
      }
      const existing = draft.id ? this.db.getProvider(draft.id) : null
      const apiKey = draft.apiKey?.trim() || (existing ? this.secrets.decrypt(existing.apiKeyEncrypted) : '')
      if (!apiKey) throw new Error('请填写 API Key')
      const provider = createOpenAICompatible({
        name: 'huiagent-test',
        baseURL: normalizeBaseUrl(draft.baseUrl),
        apiKey
      })
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS)
      try {
        await generateText({
          model: provider(draft.model.trim()),
          prompt: '请只回复：连接成功',
          maxOutputTokens: 24,
          temperature: 0,
          abortSignal: controller.signal
        })
      } finally {
        clearTimeout(timer)
      }
      return { ok: true, message: '连接成功，模型可正常使用' }
    } catch (error) {
      return { ok: false, message: describeProviderError(error) }
    }
  }

  createDeepSeekPreset(): ProviderDraft {
    return {
      name: 'DeepSeek',
      baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
      model: DEFAULT_DEEPSEEK_MODEL,
      isDefault: true
    }
  }
}
