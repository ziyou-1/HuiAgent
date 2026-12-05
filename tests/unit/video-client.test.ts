import { afterEach, describe, expect, it, vi } from 'vitest'
import { CutClient } from '../../src/main/video/cut-client'
import type { VideoServiceManager } from '../../src/main/video/video-service-manager'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CutClient', () => {
  it('surfaces field-level validation details from Autovideo', async () => {
    const manager = {
      ensureStarted: async () => undefined,
      bridgeBaseUrl: 'http://127.0.0.1:3000',
      getBridgeToken: () => 'token',
      touch: () => undefined
    } as unknown as VideoServiceManager
    const client = new CutClient(manager)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: {
              message: '任务配置不合法',
              details: [
                {
                  field: 'inputSnapshot.scenes.1.visual',
                  message: 'STORAGE_DIR 下不存在文件 library/missing.mp4'
                }
              ]
            }
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' }
          }
        )
      )
    )

    await expect(
      client.createPlan({ action: 'submit', scenes: [] })
    ).rejects.toThrow(
      /任务配置不合法：inputSnapshot\.scenes\.1\.visual：STORAGE_DIR 下不存在文件/
    )
  })
})
