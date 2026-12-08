import { APICallError, RetryError, generateText, type LanguageModel } from 'ai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type {
  MagpieDiscovery,
  ProviderDraft,
  ProviderProfile
} from '@shared/contracts'
import {
  APP_VERSION,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL
} from '@shared/defaults'
import type { HuiDatabase, ProviderRecord } from '../db/database'
import type { SecretStore } from '../security/secret-store'
import {
  fetchMagpieModels,
  pickRecommendedMagpieModel,
  readMagpieConnection
} from './magpie'

const TEST_TIMEOUT_MS = 25_000
const ERROR_DETAIL_LIMIT = 600

function truncateErrorDetail(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > ERROR_DETAIL_LIMIT
    ? `${text.slice(0, ERROR_DETAIL_LIMIT)}…`
    : text
}

function messageFromErrorPayload(value: unknown, depth = 0): string {
  if (depth > 4 || value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const item of value) {
      const message = messageFromErrorPayload(item, depth + 1)
      if (message) return message
    }
    return ''
  }
  if (typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  for (const key of ['message', 'detail', 'error_description', 'reason', 'error']) {
    const message = messageFromErrorPayload(record[key], depth + 1)
    if (message) return message
  }
  return ''
}

function apiErrorDetail(error: APICallError): string {
  const fromData = messageFromErrorPayload(error.data)
  if (fromData) return truncateErrorDetail(fromData)

  const body = error.responseBody?.trim()
  if (body) {
    try {
      const fromBody = messageFromErrorPayload(JSON.parse(body))
      if (fromBody) return truncateErrorDetail(fromBody)
    } catch {
      // Plain-text error bodies are still useful to the user.
    }
    return truncateErrorDetail(body)
  }
  return truncateErrorDetail(error.message)
}

function findApiCallError(error: unknown, depth = 0): APICallError | null {
  if (error instanceof APICallError) return error
  if (depth > 4 || error == null) return null
  if (error instanceof RetryError) {
    for (const item of [...error.errors].reverse()) {
      const found = findApiCallError(item, depth + 1)
      if (found) return found
    }
    return findApiCallError(error.lastError, depth + 1)
  }
  if (error instanceof Error) {
    return findApiCallError(error.cause, depth + 1)
  }
  if (typeof error !== 'object') return null
  const record = error as Record<string, unknown>
  for (const key of ['lastError', 'error', 'cause']) {
    const found = findApiCallError(record[key], depth + 1)
    if (found) return found
  }
  return null
}

function retryAttempts(error: unknown): string {
  if (!(error instanceof RetryError)) return ''
  const attempts = error.errors.length || 1
  return attempts > 1 ? `已尝试 ${attempts} 次` : ''
}

function sentence(value: string): string {
  return /[。.!?！？]$/.test(value) ? value : `${value}。`
}

function providerErrorText(
  kind: string,
  error: APICallError,
  hint: string,
  sourceError: unknown
): string {
  const metadata = [
    error.statusCode ? `HTTP ${error.statusCode}` : '',
    retryAttempts(sourceError)
  ]
    .filter(Boolean)
    .join('，')
  const detail = apiErrorDetail(error)
  const head = metadata ? `${kind}（${metadata}）` : kind
  return `${sentence(detail ? `${head}：${detail}` : head)}${hint ? ` ${hint}` : ''}`
}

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
  const apiError = findApiCallError(error)
  if (apiError) {
    const status = apiError.statusCode
    if (status === 401 || status === 403) {
      return providerErrorText(
        'API Key 无效或没有访问权限',
        apiError,
        '请检查模型配置中的 API Key。',
        error
      )
    }
    if (status === 404) {
      return providerErrorText(
        '接口或模型不存在',
        apiError,
        '请检查 Base URL 和模型名称。',
        error
      )
    }
    if (status === 429) {
      return providerErrorText(
        '模型额度已用尽或请求过于频繁',
        apiError,
        '请等待额度恢复，或切换到其他模型后重试。',
        error
      )
    }
    if (status && status >= 500) {
      return providerErrorText(
        '模型服务暂时不可用',
        apiError,
        '请稍后重试，或切换到其他模型。',
        error
      )
    }
    return providerErrorText(
      '模型请求失败',
      apiError,
      '请检查模型参数后重试。',
      error
    )
  }
  if (error instanceof RetryError) {
    const last = error.lastError
    const detail = truncateErrorDetail(
      last instanceof Error ? last.message : String(last)
    )
    const attempts = retryAttempts(error)
    return sentence(
      `模型请求失败${attempts ? `（${attempts}）` : ''}${
        detail ? `：${detail}` : ''
      }`
    )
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
    const result = this.db.saveProvider(
      {
        ...draft,
        baseUrl,
        models: draft.models ?? existing?.models ?? []
      },
      encrypted
    )
    const { apiKeyEncrypted: _apiKeyEncrypted, ...profile } = result
    return profile
  }

  remove(id: string): void {
    if (this.db.countAgentProfilesForProvider(id) > 0) {
      throw new Error('仍有子 Agent 使用此模型配置，请先修改或删除相关子 Agent')
    }
    this.db.deleteProvider(id)
  }

  setDefault(id: string): void {
    this.db.setDefaultProvider(id)
  }

  async discoverMagpie(): Promise<MagpieDiscovery> {
    try {
      const connection = await readMagpieConnection()
      const models = await fetchMagpieModels(connection)
      return {
        available: true,
        baseUrl: connection.baseUrl,
        models,
        recommendedModel: pickRecommendedMagpieModel(models),
        message: `已发现 ${models.length} 个 Magpie 模型`
      }
    } catch (error) {
      return {
        available: false,
        baseUrl: null,
        models: [],
        recommendedModel: null,
        message: describeProviderError(error)
      }
    }
  }

  async importMagpie(modelId: string): Promise<ProviderProfile> {
    const selectedId = modelId.trim()
    if (!selectedId) throw new Error('请选择 Magpie 模型')
    const connection = await readMagpieConnection()
    const models = await fetchMagpieModels(connection)
    if (!models.some((model) => model.id === selectedId)) {
      throw new Error('所选 Magpie 模型已不可用，请重新导入')
    }
    const existing = this.db.listProviders().find((provider) => provider.name === 'Magpie')
    const result = this.db.saveProvider(
      {
        id: existing?.id,
        name: 'Magpie',
        baseUrl: connection.baseUrl,
        model: selectedId,
        isDefault: true,
        models
      },
      this.secrets.encrypt(connection.apiKey)
    )
    const { apiKeyEncrypted: _apiKeyEncrypted, ...profile } = result
    return profile
  }

  async syncMagpie(): Promise<ProviderProfile | null> {
    const existing = this.db.listProviders().find((provider) => provider.name === 'Magpie')
    if (!existing) return null
    const connection = await readMagpieConnection()
    const models = await fetchMagpieModels(connection)
    const model = models.some((item) => item.id === existing.model)
      ? existing.model
      : pickRecommendedMagpieModel(models) ?? existing.model
    const result = this.db.saveProvider(
      {
        id: existing.id,
        name: 'Magpie',
        baseUrl: connection.baseUrl,
        model,
        isDefault: existing.isDefault,
        models
      },
      this.secrets.encrypt(connection.apiKey)
    )
    const { apiKeyEncrypted: _apiKeyEncrypted, ...profile } = result
    return profile
  }

  getDefaultRecord(): ProviderRecord {
    const provider = this.db.getDefaultProvider()
    if (!provider) throw new Error('还没有配置模型，请先在设置中添加 DeepSeek 或其他 OpenAI 兼容服务')
    return provider
  }

  getRecordById(id: string): ProviderRecord {
    const provider = this.db.getProvider(id)
    if (!provider) throw new Error('子 Agent 绑定的模型配置已不存在')
    return provider
  }

  private resolveModelId(
    provider: ProviderRecord,
    requestedModel?: string | null
  ): string {
    const requested = requestedModel?.trim()
    return requested &&
      (provider.models.length === 0 ||
        provider.models.some((item) => item.id === requested))
      ? requested
      : provider.model
  }

  getModel(record?: ProviderRecord, requestedModel?: string | null): LanguageModel {
    const provider = record ?? this.getDefaultRecord()
    const apiKey = this.secrets.decrypt(provider.apiKeyEncrypted)
    const model = this.resolveModelId(provider, requestedModel)
    return this.createClient(`huiagent-${provider.id}`, provider.baseUrl, apiKey)(model)
  }

  getModelMaxOutputTokens(
    record?: ProviderRecord,
    requestedModel?: string | null
  ): number | undefined {
    const provider = record ?? this.getDefaultRecord()
    const model = this.resolveModelId(provider, requestedModel)
    return provider.models.find((item) => item.id === model)?.maxOutputTokens
  }

  async test(draft: ProviderDraft): Promise<{ ok: boolean; message: string }> {
    try {
      if (!draft.baseUrl.trim() || !draft.model.trim()) {
        throw new Error('请填写 Base URL 和模型名称')
      }
      const existing = draft.id ? this.db.getProvider(draft.id) : null
      const apiKey = draft.apiKey?.trim() || (existing ? this.secrets.decrypt(existing.apiKeyEncrypted) : '')
      if (!apiKey) throw new Error('请填写 API Key')
      const provider = this.createClient('huiagent-test', normalizeBaseUrl(draft.baseUrl), apiKey)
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

  private createClient(name: string, baseUrl: string, apiKey: string) {
    return createOpenAICompatible({
      name,
      baseURL: baseUrl,
      apiKey,
      headers: {
        'User-Agent': `HuiAgent/${APP_VERSION}`
      }
    })
  }
}
