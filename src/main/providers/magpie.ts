import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ProviderModelOption } from '@shared/contracts'
import { APP_VERSION } from '@shared/defaults'

const MODEL_TIMEOUT_MS = 10_000
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export interface MagpieConnection {
  baseUrl: string
  apiKey: string
  configDir: string
}

interface GatewayConfig {
  addr?: unknown
}

interface CallerKey {
  secret?: unknown
}

interface MagpieSettings {
  lanKey?: unknown
}

interface ModelPayload {
  data?: unknown
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch (error) {
    throw new Error(`无法读取 Magpie 配置：${errorMessage(error)}`, { cause: error })
  }
}

function gatewayBaseUrl(addr: string): string {
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(addr) ? addr : `http://${addr}`)
  } catch {
    throw new Error('Magpie 网关地址格式不正确')
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error('Magpie 网关不是本机回环地址，已拒绝连接')
  }
  if (!url.port) throw new Error('Magpie 网关端口缺失')
  return `${url.origin}/v1`
}

export function magpieConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir()
): string {
  const override = env.HUIAGENT_MAGPIE_CONFIG_DIR?.trim()
  return override ? resolve(override) : join(home, '.config', 'magpie')
}

export async function readMagpieConnection(configDir = magpieConfigDir()): Promise<MagpieConnection> {
  const gateway = (await readJson(join(configDir, 'gateway.json'))) as GatewayConfig
  if (typeof gateway.addr !== 'string' || !gateway.addr.trim()) {
    throw new Error('Magpie 网关尚未启动')
  }

  let apiKey = ''
  try {
    const callerKeys = (await readJson(join(configDir, 'caller-keys.json'))) as unknown
    if (Array.isArray(callerKeys)) {
      for (const item of callerKeys as CallerKey[]) {
        if (typeof item?.secret === 'string' && item.secret.trim()) {
          apiKey = item.secret.trim()
          break
        }
      }
    }
  } catch {
    // Older Magpie builds may only have the LAN key in settings.json.
  }

  if (!apiKey) {
    try {
      const settings = (await readJson(join(configDir, 'settings.json'))) as MagpieSettings
      if (typeof settings.lanKey === 'string') apiKey = settings.lanKey.trim()
    } catch {
      // Report the missing credential below.
    }
  }
  if (!apiKey) throw new Error('未找到 Magpie 调用密钥，请先在 Magpie 中启用本机调用')

  return { baseUrl: gatewayBaseUrl(gateway.addr.trim()), apiKey, configDir }
}

function parseModels(payload: unknown): ProviderModelOption[] {
  const data = (payload as ModelPayload | null)?.data
  if (!Array.isArray(data)) throw new Error('Magpie 返回的模型列表格式无效')
  const seen = new Set<string>()
  const models: ProviderModelOption[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (typeof item.id !== 'string' || !item.id.trim()) continue
    const id = item.id.trim()
    if (seen.has(id)) continue
    seen.add(id)
    const maxOutputTokens =
      typeof item.max_output_tokens === 'number' &&
      Number.isFinite(item.max_output_tokens) &&
      item.max_output_tokens > 0
        ? Math.floor(item.max_output_tokens)
        : undefined
    models.push({
      id,
      name:
        typeof item.display_name === 'string' && item.display_name.trim()
          ? item.display_name.trim()
          : id,
      owner: typeof item.owned_by === 'string' ? item.owned_by : '',
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      ...(item.reasoning === true ? { reasoning: true } : {})
    })
  }
  if (models.length === 0) throw new Error('Magpie 没有返回可用模型')
  return models.sort((left, right) => {
    const owner = left.owner.localeCompare(right.owner)
    return owner || left.name.localeCompare(right.name)
  })
}

export async function fetchMagpieModels(
  connection: MagpieConnection,
  fetchImpl: typeof fetch = fetch
): Promise<ProviderModelOption[]> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS)
  try {
    const response = await fetchImpl(`${connection.baseUrl}/models`, {
      headers: {
        Authorization: `Bearer ${connection.apiKey}`,
        'User-Agent': `HuiAgent/${APP_VERSION}`
      },
      signal: controller.signal
    })
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error('Magpie 调用密钥无效或没有权限')
      }
      throw new Error(`Magpie 网关返回 HTTP ${response.status}`)
    }
    return parseModels((await response.json()) as unknown)
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('连接 Magpie 网关超时', { cause: error })
    }
    if (error instanceof TypeError) {
      throw new Error('无法连接 Magpie 网关，请确认 Magpie 正在运行', { cause: error })
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export function pickRecommendedMagpieModel(models: ProviderModelOption[]): string | null {
  if (models.length === 0) return null
  const preferredIds = ['deepseek/deepseek-flash', 'group/free-first']
  for (const id of preferredIds) {
    if (models.some((model) => model.id === id)) return id
  }
  return models.find((model) => model.id.includes('deepseek'))?.id ?? models[0]!.id
}
