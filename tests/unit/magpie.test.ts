import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  fetchMagpieModels,
  pickRecommendedMagpieModel,
  readMagpieConnection
} from '../../src/main/providers/magpie'

const directories: string[] = []

async function makeConfig(addr = '127.0.0.1:3425'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'huiagent-magpie-'))
  directories.push(directory)
  await writeFile(join(directory, 'gateway.json'), JSON.stringify({ addr }), 'utf8')
  await writeFile(
    join(directory, 'caller-keys.json'),
    JSON.stringify([{ id: 'local', name: 'HuiAgent', secret: 'test-secret' }]),
    'utf8'
  )
  return directory
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('Magpie integration', () => {
  it('reads the local gateway and caller key without exposing the key to the renderer', async () => {
    const directory = await makeConfig()
    await expect(readMagpieConnection(directory)).resolves.toEqual({
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'test-secret',
      configDir: directory
    })
  })

  it('rejects non-loopback gateway addresses', async () => {
    const directory = await makeConfig('10.0.0.8:3425')
    await expect(readMagpieConnection(directory)).rejects.toThrow('本机回环地址')
  })

  it('discovers models with bearer authentication and recommends DeepSeek', async () => {
    const connection = {
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'test-secret',
      configDir: 'unused'
    }
    let authorization = ''
    let userAgent = ''
    const models = await fetchMagpieModels(connection, (async (input, init) => {
      expect(String(input)).toBe('http://127.0.0.1:3425/v1/models')
      authorization = new Headers(init?.headers).get('authorization') ?? ''
      userAgent = new Headers(init?.headers).get('user-agent') ?? ''
      return new Response(
        JSON.stringify({
          data: [
            { id: 'group/free-first', display_name: 'free-first', owned_by: 'zen' },
            {
              id: 'deepseek/deepseek-flash',
              display_name: 'DeepSeek Flash',
              owned_by: 'deepseek',
              max_output_tokens: 32768,
              reasoning: true
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }) as typeof fetch)

    expect(authorization).toBe('Bearer test-secret')
    expect(userAgent).toBe('HuiAgent/0.1.0')
    expect(models.map((model) => model.id)).toEqual([
      'deepseek/deepseek-flash',
      'group/free-first'
    ])
    expect(models[0]).toMatchObject({
      maxOutputTokens: 32768,
      reasoning: true
    })
    expect(pickRecommendedMagpieModel(models)).toBe('deepseek/deepseek-flash')
  })
})
