import { _electron as electron, expect, test } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function completionChunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-huiagent-test',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  })}\n\n`
}

async function startMockModel(): Promise<{ server: Server; baseUrl: string; requests: () => number }> {
  let requestCount = 0
  const server = createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(404).end()
      return
    }
    request.resume()
    requestCount += 1
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    })
    response.write(completionChunk({ role: 'assistant', content: '' }))

    if (requestCount === 1) {
      response.write(
        completionChunk({
          tool_calls: [
            {
              index: 0,
              id: 'call_memory_1',
              type: 'function',
              function: {
                name: 'memory_save',
                arguments: JSON.stringify({
                  key: '回答语言',
                  content: '用户喜欢使用中文交流',
                  scope: 'global'
                })
              }
            }
          ]
        })
      )
      response.write(completionChunk({}, 'tool_calls'))
    } else {
      response.write(completionChunk({ content: '长期记忆已保存。' }))
      response.write(completionChunk({}, 'stop'))
    }
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Mock server failed to bind')
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests: () => requestCount
  }
}

test('completes onboarding, streams a reply and approves a memory tool', async () => {
  const mock = await startMockModel()
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-e2e-'))
  await mkdir('test-results', { recursive: true })
  const electronApp = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      HUIAGENT_DATA_DIR: dataDir,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
    }
  })

  try {
    const page = await electronApp.firstWindow()
    await expect(page.getByText('你好，我是 HuiAgent')).toBeVisible()
    await page.screenshot({ path: 'test-results/huiagent-welcome.png' })
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '添加配置' }).click()
    await page.getByLabel('配置名称').fill('Mock Model')
    await page.getByLabel('模型名称').fill('mock-model')
    await page.getByLabel('Base URL').fill(mock.baseUrl)
    await page.getByLabel('API Key').fill('sk-test')
    await page.getByRole('button', { name: '保存配置' }).click()
    await expect(page.getByText('模型配置已保存')).toBeVisible()
    await page.getByTitle('关闭').click()

    await page.getByPlaceholder('给 HuiAgent 发消息…').fill('请记住我喜欢中文回答')
    await page.getByTitle('发送').click()

    await expect(page.getByText('保存长期记忆')).toBeVisible()
    await page.getByRole('button', { name: '允许本次' }).click()
    await expect(page.getByText('长期记忆已保存。')).toBeVisible()
    expect(mock.requests()).toBeGreaterThanOrEqual(2)
    await page.waitForTimeout(250)
    await page.screenshot({ path: 'test-results/huiagent-chat.png' })

    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '记忆', exact: true }).click()
    await expect(page.getByText('回答语言', { exact: true })).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/huiagent-e2e.png' })
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => mock.server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  }
})
