import { _electron as electron, expect, test } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { HuiDatabase } from '../../src/main/db/database'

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
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      requestCount += 1
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{
          role?: string
          content?: string | Array<{ type?: string; text?: string }>
        }>
      }
      const hasToolResult = Boolean(
        body.messages?.some((message) => message.role === 'tool')
      )
      const fullAccessRun = Boolean(
        body.messages?.some(
          (message) =>
            message.role === 'user' &&
            (typeof message.content === 'string'
              ? message.content.includes('完全权限直接执行')
              : (message.content ?? []).some((part) =>
                  part.text?.includes('完全权限直接执行')
                ))
        )
      )
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      response.write(completionChunk({ role: 'assistant', content: '' }))

      if (fullAccessRun) {
        if (hasToolResult) {
          response.write(completionChunk({ content: '完全权限已直接执行。' }))
          response.write(completionChunk({}, 'stop'))
        } else {
          response.write(
            completionChunk({
              tool_calls: [
                {
                  index: 0,
                  id: `call_full_access_${requestCount}`,
                  type: 'function',
                  function: {
                    name: 'memory_save',
                    arguments: JSON.stringify({
                      key: '完全权限验证',
                      content: '工具应直接执行，不显示批准卡片',
                      scope: 'global'
                    })
                  }
                }
              ]
            })
          )
          response.write(completionChunk({}, 'tool_calls'))
        }
      } else if (requestCount === 1) {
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

async function startSubagentMockModel(): Promise<{
  server: Server
  baseUrl: string
  requests: () => number
}> {
  let requestCount = 0
  let rootCalls = 0
  const server = createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      requestCount += 1
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        system?: string
        messages?: Array<{
          role?: string
          content?: string | Array<{ type?: string; text?: string }>
        }>
      }
      const firstMessage = body.messages?.find(
        (message) => message.role === 'system'
      )
      const system =
        body.system ??
        (typeof firstMessage?.content === 'string'
          ? firstMessage.content
          : (firstMessage?.content ?? [])
              .map((item) => item.text ?? '')
              .join('\n'))
      const hasToolResult = Boolean(
        body.messages?.some((message) => message.role === 'tool')
      )
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      response.write(completionChunk({ role: 'assistant', content: '' }))

      if (system.includes('当前 Agent：代码助手')) {
        if (hasToolResult) {
          response.write(completionChunk({ content: '子任务完成：已检查 mock 工作区。' }))
          response.write(completionChunk({}, 'stop'))
        } else {
          response.write(
            completionChunk({
              tool_calls: [
                {
                  index: 0,
                  id: `call_memory_save_${requestCount}`,
                  type: 'function',
                  function: {
                    name: 'memory_save',
                    arguments: JSON.stringify({
                      key: `子 Agent 记录 ${requestCount}`,
                      content: '子 Agent 已完成 mock 工作区检查'
                    })
                  }
                }
              ]
            })
          )
          response.write(completionChunk({}, 'tool_calls'))
        }
      } else {
        rootCalls += 1
        if (rootCalls === 1) {
          response.write(
            completionChunk({
              tool_calls: [
                {
                  index: 0,
                  id: 'call_delegate_1',
                  type: 'function',
                  function: {
                    name: 'delegate_to_agent',
                    arguments: JSON.stringify({
                      agentName: '代码助手',
                      task: '检查 mock 工作区并返回结论',
                      expectedOutput: '一段简短结论'
                    })
                  }
                }
              ]
            })
          )
          response.write(completionChunk({}, 'tool_calls'))
        } else {
          response.write(completionChunk({ content: '根 Agent 已收到子任务结果。' }))
          response.write(completionChunk({}, 'stop'))
        }
      }
      response.end('data: [DONE]\n\n')
    })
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

async function startLongRunMockModel(steps = 25): Promise<{
  server: Server
  baseUrl: string
  requests: () => number
}> {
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
    if (requestCount <= steps) {
      response.write(
        completionChunk({
          tool_calls: [
            {
              index: 0,
              id: `call_long_run_${requestCount}`,
              type: 'function',
              function: {
                name: 'memory_search',
                arguments: JSON.stringify({
                  query: `long-run-step-${requestCount}`
                })
              }
            }
          ]
        })
      )
      response.write(completionChunk({}, 'tool_calls'))
    } else {
      response.write(
        completionChunk({ content: `长任务已完成，共执行超过 ${steps} 步。` })
      )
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

async function startConcurrentMockModel(): Promise<{
  server: Server
  baseUrl: string
}> {
  const server = createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{
          role?: string
          content?: string | Array<{ type?: string; text?: string }>
        }>
      }
      const userText = [...(body.messages ?? [])]
        .reverse()
        .find((message) => message.role === 'user')?.content
      const text =
        typeof userText === 'string'
          ? userText
          : (userText ?? []).map((part) => part.text ?? '').join('\n')
      const label = text.includes('任务 A') ? 'A' : 'B'
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      response.write(completionChunk({ role: 'assistant', content: '' }))
      setTimeout(() => {
        response.write(completionChunk({ content: `并发任务 ${label} 已完成。` }))
        response.write(completionChunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
      }, 5_000)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Mock server failed to bind')
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}/v1`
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

    await expect(
      page.locator('.session-item.active .session-run-state')
    ).toContainText('执行中')
    await expect(
      page.locator('.approval-dock-copy strong')
    ).toBeVisible()
    await expect(page.locator('.approval-dock-copy strong')).toHaveText(
      '保存长期记忆'
    )
    const approvalBox = await page.locator('.approval-dock').boundingBox()
    const composerBox = await page.locator('.composer').boundingBox()
    expect(approvalBox).not.toBeNull()
    expect(composerBox).not.toBeNull()
    expect(
      await page
        .locator('.approval-dock')
        .evaluate(
          (element) =>
            element.ownerDocument.defaultView?.getComputedStyle(element)
              .position
        )
    ).toBe('absolute')
    expect(approvalBox!.y + approvalBox!.height).toBeLessThanOrEqual(
      composerBox!.y
    )
    await page.getByRole('button', { name: '允许本次' }).click()
    await expect(page.getByText('长期记忆已保存。')).toBeVisible()
    await expect(page.locator('.tool-activity')).toHaveCount(1)
    await expect(page.locator('.activity-summary')).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    await expect(page.locator('.approval-dock')).toHaveCount(0)
    await expect(
      page.locator('.session-item.active .session-run-state')
    ).toContainText('已完成')
    expect(mock.requests()).toBeGreaterThanOrEqual(2)
    await page.waitForTimeout(250)
    await page.screenshot({ path: 'test-results/huiagent-chat.png' })

    await page.getByRole('button', { name: '对话权限：请求批准' }).click()
    await page
      .getByRole('menuitemradio', { name: /帮我批准/ })
      .click()
    await expect(
      page.getByRole('button', { name: '对话权限：帮我批准' })
    ).toBeVisible()

    page.once('dialog', async (dialog) => {
      expect(dialog.message()).toContain('完全访问权限')
      await dialog.accept()
    })
    await page.getByRole('button', { name: '对话权限：帮我批准' }).click()
    await page
      .getByRole('menuitemradio', { name: /完全访问权限/ })
      .click()
    await expect(
      page.getByRole('button', { name: '对话权限：完全访问权限' })
    ).toBeVisible()

    await page.evaluate(`(() => {
      window.__huiApprovalSeen = false
      const update = () => {
        if (document.querySelector('.approval-dock')) {
          window.__huiApprovalSeen = true
        }
      }
      const observer = new MutationObserver(update)
      observer.observe(document.body, { childList: true, subtree: true })
      window.__huiApprovalObserver = observer
    })()`)
    await page
      .getByPlaceholder('给 HuiAgent 发消息…')
      .fill('完全权限直接执行这个工具')
    await page.getByTitle('发送').click()
    await expect(page.getByText('完全权限已直接执行。')).toBeVisible()
    expect(await page.evaluate('window.__huiApprovalSeen')).toBe(false)
    await page.evaluate('window.__huiApprovalObserver.disconnect()')

    const scrollLayout = (await page.evaluate(`(() => {
      const stack = document.querySelector('.message-stack')
      const feed = document.querySelector('.message-feed')
      if (stack) stack.style.minHeight = '2000px'
      const result = {
        viewportHeight: document.documentElement.clientHeight,
        documentHeight: document.documentElement.scrollHeight,
        feedClientHeight: feed ? feed.clientHeight : 0,
        feedScrollHeight: feed ? feed.scrollHeight : 0
      }
      if (stack) stack.style.minHeight = ''
      return result
    })()`)) as {
      viewportHeight: number
      documentHeight: number
      feedClientHeight: number
      feedScrollHeight: number
    }
    expect(scrollLayout.documentHeight).toBe(scrollLayout.viewportHeight)
    expect(scrollLayout.feedScrollHeight).toBeGreaterThan(scrollLayout.feedClientHeight)
    expect(
      await page.evaluate(
        `(() => {
          const feed = document.querySelector('.message-feed')
          return feed ? getComputedStyle(feed).scrollBehavior : 'missing'
        })()`
      )
    ).toBe('auto')

    await page.getByRole('button', { name: 'Agent 电脑' }).click()
    await expect(page.getByRole('heading', { name: 'Agent 电脑' })).toBeVisible()
    await expect(page.getByText('PERSISTENT AGENT COMPUTER')).toBeVisible()
    await expect(page.getByText('Agent 虚拟机', { exact: true }).last()).toBeVisible()

    let dialogs = 0
    page.once('dialog', async (dialog) => {
      dialogs += 1
      await dialog.dismiss()
    })
    await page.locator('.computer-target-bar button').filter({ hasText: '当前 Windows' }).click()
    await page.waitForTimeout(250)
    expect(dialogs).toBe(1)
    await expect(page.locator('.host-warning')).toHaveCount(0)
    await page.waitForTimeout(250)
    await page.screenshot({ path: 'test-results/huiagent-computer.png' })

    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '记忆', exact: true }).click()
    await expect(page.getByText('回答语言', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '技能', exact: true }).click()
    await expect(page.getByRole('heading', { name: '技能库' })).toBeVisible()
    await expect(page.getByText('还没有安装技能')).toBeVisible()
    await expect(
      page.getByPlaceholder('owner/repo 或 https://github.com/owner/repo')
    ).toBeVisible()
    await page.getByRole('button', { name: '能力', exact: true }).click()
    await expect(page.getByRole('heading', { name: '能力清单' })).toBeVisible()
    await expect(page.getByText('技能已启用')).toBeVisible()
    await expect(page.getByText('MCP 已连接')).toBeVisible()
    await expect(
      page.getByRole('heading', { name: '扩展能力运行时' })
    ).toBeVisible()
    await expect(page.getByRole('heading', { name: '网页搜索' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '图像生成' })).toBeVisible()
    await expect(
      page.getByRole('heading', { name: '语言服务器' })
    ).toBeVisible()
    await expect(
      page.getByText('Office 文档运行时', { exact: true })
    ).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/huiagent-e2e.png' })
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => mock.server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('continues a task beyond the previous step limits', async () => {
  const mock = await startLongRunMockModel(25)
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-long-run-e2e-'))
  const electronApp = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      HUIAGENT_DATA_DIR: dataDir,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
    }
  })
  let closed = false

  try {
    const page = await electronApp.firstWindow()
    await expect(page.getByText('你好，我是 HuiAgent')).toBeVisible()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '添加配置' }).click()
    await page.getByLabel('配置名称').fill('Long Run Mock')
    await page.getByLabel('模型名称').fill('mock-model')
    await page.getByLabel('Base URL').fill(mock.baseUrl)
    await page.getByLabel('API Key').fill('sk-test')
    await page.getByRole('button', { name: '保存配置' }).click()
    await expect(page.getByText('模型配置已保存')).toBeVisible()
    await page.getByTitle('关闭').click()

    await page.getByPlaceholder('给 HuiAgent 发消息…').fill('执行一个超过旧上限的长任务')
    await page.getByTitle('发送').click()
    await expect(page.getByText('长任务已完成，共执行超过 25 步。')).toBeVisible({
      timeout: 60_000
    })
    await expect(
      page.locator('.session-item.active .session-run-state')
    ).toContainText('已完成')
    expect(mock.requests()).toBeGreaterThan(25)

    await electronApp.close()
    closed = true
    const db = new HuiDatabase(join(dataDir, 'huiagent.db'))
    try {
      const session = db.listSessions()[0]
      expect(session?.runStatus).toBe('completed')
      expect(session?.runStep).toBeGreaterThan(25)
    } finally {
      db.close()
    }
  } finally {
    if (!closed) await electronApp.close()
    await new Promise<void>((resolve) => mock.server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('runs different sessions concurrently', async () => {
  const mock = await startConcurrentMockModel()
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-concurrent-e2e-'))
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
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '添加配置' }).click()
    await page.getByLabel('配置名称').fill('Concurrent Mock')
    await page.getByLabel('模型名称').fill('mock-model')
    await page.getByLabel('Base URL').fill(mock.baseUrl)
    await page.getByLabel('API Key').fill('sk-test')
    await page.getByRole('button', { name: '保存配置' }).click()
    await expect(page.getByText('模型配置已保存')).toBeVisible()
    await page.getByTitle('关闭').click()

    await page.getByPlaceholder('给 HuiAgent 发消息…').fill('并发任务 A')
    await page.getByTitle('发送').click()
    await expect(
      page.locator('.session-item.active .session-run-state')
    ).toContainText('执行中')

    const newSession = page.getByRole('button', {
      name: '新建 HuiAgent 会话'
    })
    await expect(newSession).toBeEnabled()
    await newSession.click()
    await page.getByPlaceholder('给 HuiAgent 发消息…').fill('并发任务 B')
    await page.getByTitle('发送').click()
    await expect(
      page.locator('.session-list .session-run-state').filter({ hasText: '执行中' })
    )
      .toHaveCount(2)
    await expect(page.getByText('并发任务 B 已完成。')).toBeVisible({
      timeout: 15_000
    })

    await page.locator('.session-item').filter({ hasText: '并发任务 A' }).click()
    await expect(page.getByText('并发任务 A 已完成。')).toBeVisible({
      timeout: 15_000
    })
    await expect(
      page.locator('.session-list .session-run-state').filter({ hasText: '已完成' })
    )
      .toHaveCount(2)
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => mock.server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('creates a standalone sub-agent, delegates work and promotes the child session', async () => {
  const mock = await startSubagentMockModel()
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-subagent-e2e-'))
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
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '添加配置' }).click()
    await page.getByLabel('配置名称').fill('Subagent Mock')
    await page.getByLabel('模型名称').fill('mock-model')
    await page.getByLabel('Base URL').fill(mock.baseUrl)
    await page.getByLabel('API Key').fill('sk-test')
    await page.getByRole('button', { name: '保存配置' }).click()
    await expect(page.getByText('模型配置已保存')).toBeVisible()

    await page.getByRole('button', { name: '智能体', exact: true }).click()
    await page.getByRole('button', { name: '新建', exact: true }).click()
    const editor = page.locator('.agent-editor')
    await editor.getByLabel('名称').fill('代码助手')
    await editor.getByLabel('描述').fill('检查代码和 mock 工作区')
    await editor.getByLabel('系统提示词').fill('你是代码助手，只处理被委派的任务。')
    await editor.getByLabel('搜索长期记忆').check()
    await editor.getByLabel('保存长期记忆').check()
    await editor.getByRole('button', { name: '保存子 Agent' }).click()
    await expect(
      page.locator('.agent-profile-card').filter({ hasText: '代码助手' })
    ).toContainText('代码助手')
    await page.getByTitle('关闭').click()

    await page.locator('.agent-item').filter({ hasText: '代码助手' }).click()
    await page.getByRole('button', { name: '新建 代码助手 会话' }).click()
    await expect(page.locator('.welcome h2')).toContainText('代码助手')
    await page
      .getByPlaceholder('给 代码助手 发消息…')
      .fill('独立检查 mock 工作区')
    await page.getByTitle('发送').click()
    await expect(page.locator('.approval-dock-eyebrow')).toHaveText(
      '需要你的批准'
    )
    await page.getByRole('button', { name: '允许本次' }).click()
    await expect(page.getByText('子任务完成：已检查 mock 工作区。')).toBeVisible()

    await page.locator('.agent-item').filter({ hasText: 'HuiAgent' }).click()
    await page.getByRole('button', { name: '新建 HuiAgent 会话' }).click()
    await page
      .getByPlaceholder('给 HuiAgent 发消息…')
      .fill('请委派代码助手检查工作区')
    await page.getByTitle('发送').click()
    await expect(page.locator('.approval-dock-eyebrow')).toHaveText(
      '子 Agent 需要批准'
    )
    await page.getByRole('button', { name: '允许本次' }).click()
    await expect(page.getByText('根 Agent 已收到子任务结果。')).toBeVisible()
    await expect(page.locator('.delegation-card')).toContainText('代码助手')
    await page.screenshot({ path: 'test-results/huiagent-delegation.png' })
    await page.getByRole('button', { name: '转为独立会话' }).click()
    await expect(
      page.locator('.agent-item.active').filter({ hasText: '代码助手' })
    ).toBeVisible()
    expect(mock.requests()).toBeGreaterThanOrEqual(4)
    await page.screenshot({ path: 'test-results/huiagent-subagent.png' })
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => mock.server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('opens CutAgent directly with an active session and enabled composer controls', async () => {
  const mock = await startMockModel()
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-cutagent-e2e-'))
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
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '添加配置' }).click()
    await page.getByLabel('配置名称').fill('CutAgent Mock')
    await page.getByLabel('模型名称').fill('mock-model')
    await page.getByLabel('Base URL').fill(mock.baseUrl)
    await page.getByLabel('API Key').fill('sk-test')
    await page.getByRole('button', { name: '保存配置' }).click()
    await expect(page.getByText('模型配置已保存')).toBeVisible()
    await page.getByTitle('关闭').click()

    const cutAgent = page.locator('.agent-item').filter({ hasText: 'CutAgent' })
    await expect(cutAgent).toBeVisible()
    await cutAgent.click()

    await expect(page.locator('.welcome h2')).toContainText('CutAgent')
    await expect(page.getByPlaceholder('给 CutAgent 发消息…')).toBeVisible()
    await expect(page.getByRole('button', { name: '目标', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: '计划', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: /对话权限/ })).toBeEnabled()
    await expect(page.getByLabel('对话模型')).toBeEnabled()
    await expect(page.locator('.session-item')).toHaveCount(1)

    await page.locator('.agent-item').filter({ hasText: 'HuiAgent' }).click()
    await cutAgent.click()
    await expect(page.locator('.session-item')).toHaveCount(1)
    await page.screenshot({ path: 'test-results/huiagent-cutagent-direct.png' })
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => mock.server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('groups multiple conversations by workspace folder', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-folders-e2e-'))
  const alphaFolder = join(dataDir, 'Alpha')
  const betaFolder = join(dataDir, 'Beta')
  await mkdir(alphaFolder, { recursive: true })
  await mkdir(betaFolder, { recursive: true })
  const db = new HuiDatabase(join(dataDir, 'huiagent.db'))
  db.saveSettings({ ...db.getSettings(), workspacePath: alphaFolder })
  db.createSession('Alpha 会话一', null, alphaFolder)
  db.createSession('Alpha 会话二', null, alphaFolder)
  db.createSession('Beta 会话一', null, betaFolder)
  db.close()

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
    const alpha = page.locator('.folder-group').filter({ hasText: 'Alpha' })
    const beta = page.locator('.folder-group').filter({ hasText: 'Beta' })
    await expect(alpha).toBeVisible()
    await expect(beta).toBeVisible()
    await expect(alpha.locator('.folder-count')).toHaveText('2')
    await expect(alpha.getByText('Alpha 会话一')).toBeVisible()
    await expect(alpha.getByText('Alpha 会话二')).toBeVisible()
    await expect(beta.getByText('Beta 会话一')).toBeVisible()
    await page.screenshot({ path: 'test-results/huiagent-folders.png' })
  } finally {
    await electronApp.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('creates and reuses a conversation folder chosen from the sidebar', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-folder-picker-e2e-'))
  const chosenFolder = join(dataDir, 'ChosenProject')
  await mkdir(chosenFolder, { recursive: true })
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
    await electronApp.evaluate(
      ({ dialog }, folder) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [folder]
        })) as typeof dialog.showOpenDialog
      },
      chosenFolder
    )

    await page.getByTitle('在新的文件夹中新建会话').click()
    const folder = page
      .locator('.folder-group')
      .filter({ hasText: 'ChosenProject' })
    await expect(folder).toBeVisible()
    await expect(page.locator('.workspace-chip')).toHaveAttribute(
      'title',
      chosenFolder
    )

    await folder.hover()
    await folder.getByTitle('在“ChosenProject”中新建会话').click()
    await expect(folder.locator('.folder-count')).toHaveText('2')
    await page.screenshot({ path: 'test-results/huiagent-folder-picker.png' })
  } finally {
    await electronApp.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('composer supports files, mentions, goal, plan, slash tools, export and feedback', async () => {
  const mock = await startMockModel()
  const dataDir = await mkdtemp(join(tmpdir(), 'huiagent-composer-e2e-'))
  const workspace = join(dataDir, 'Project')
  const notes = join(workspace, 'notes.txt')
  const readme = join(workspace, 'README.md')
  const zipPath = join(dataDir, 'conversation.zip')
  await mkdir(workspace, { recursive: true })
  await writeFile(notes, 'hello from notes', 'utf8')
  await writeFile(readme, '# Composer project', 'utf8')
  const db = new HuiDatabase(join(dataDir, 'huiagent.db'))
  db.saveSettings({ ...db.getSettings(), workspacePath: workspace })
  db.close()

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
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '添加配置' }).click()
    await page.getByLabel('配置名称').fill('Composer Mock')
    await page.getByLabel('模型名称').fill('mock-model')
    await page.getByLabel('Base URL').fill(mock.baseUrl)
    await page.getByLabel('API Key').fill('sk-test')
    await page.getByRole('button', { name: '保存配置' }).click()
    await expect(page.getByText('模型配置已保存')).toBeVisible()
    await page.getByTitle('关闭').click()

    await expect(
      page
        .locator('.composer-toolbar')
        .getByRole('button', { name: '对话权限：请求批准' })
    ).toBeVisible()
    await expect(
      page.locator('.composer-toolbar select[aria-label="对话模型"]')
    ).toBeVisible()

    await electronApp.evaluate(
      ({ dialog }, filePath) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [filePath]
        })) as typeof dialog.showOpenDialog
      },
      notes
    )
    await page.getByRole('button', { name: '更多功能' }).click()
    await page.getByRole('menuitem', { name: /添加文件/ }).click()
    const notesBadge = page
      .locator('.composer-attachments .attachment-badge')
      .filter({ hasText: 'notes.txt' })
    await expect(notesBadge).toBeVisible()
    await notesBadge.getByTitle('移除附件').click()
    await expect(notesBadge).toHaveCount(0)

    const clipboardPng = (
      await sharp({
        create: {
          width: 3,
          height: 2,
          channels: 4,
          background: { r: 47, g: 111, b: 237, alpha: 1 }
        }
      })
        .png()
        .toBuffer()
    ).toString('base64')
    await page.evaluate(
      `(() => {
        const bytes = Uint8Array.from(
          atob(${JSON.stringify(clipboardPng)}),
          (character) => character.charCodeAt(0)
        )
        const file = new File([bytes], 'clipboard-shot.png', {
          type: 'image/png'
        })
        const transfer = new DataTransfer()
        transfer.items.add(file)
        const textarea = document.querySelector('.composer textarea')
        if (!textarea) throw new Error('composer textarea not found')
        textarea.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: transfer,
            bubbles: true,
            cancelable: true
          })
        )
      })()`
    )
    const clipboardBadge = page.locator(
      '.composer-attachments .attachment-badge.image'
    )
    await expect(clipboardBadge).toBeVisible()
    await expect(
      clipboardBadge.locator('img.attachment-thumbnail')
    ).toBeVisible()
    await expect(clipboardBadge.getByText('clipboard-shot.png')).toHaveCount(0)
    await page.screenshot({
      path: 'test-results/huiagent-clipboard-image.png'
    })
    await clipboardBadge.getByTitle('移除附件').click()
    await expect(clipboardBadge).toHaveCount(0)

    const textarea = page.getByPlaceholder('给 HuiAgent 发消息…')
    await textarea.fill('@REA')
    const readmeMention = page
      .locator('.mention-item')
      .filter({ hasText: 'README.md' })
    await expect(readmeMention).toBeVisible()
    await readmeMention.click()
    await expect(
      page
        .locator('.composer-attachments .attachment-badge')
        .filter({ hasText: 'README.md' })
    ).toBeVisible()
    await textarea.fill('')

    await page.getByRole('button', { name: '更多功能' }).click()
    await page.getByRole('menuitem', { name: /设置目标/ }).click()
    const goalDialog = page.getByRole('dialog', { name: '当前会话目标' })
    await goalDialog.locator('textarea').fill('完成输入框增强')
    await goalDialog.getByRole('button', { name: '保存目标' }).click()
    await expect(page.locator('.composer-chip.goal')).toContainText(
      '完成输入框增强'
    )

    await page.getByRole('button', { name: '更多功能' }).click()
    await page.getByRole('menuitemcheckbox', { name: /进入计划模式/ }).click()
    await expect(page.locator('.composer-chip.plan')).toContainText('计划中')
    await expect(
      page.locator('.composer-toolbar .composer-mode-note')
    ).toHaveText('只读')
    await page.locator('.composer-chip.plan').click()
    await expect(page.locator('.composer-chip.plan')).toContainText('计划')

    await textarea.fill('/read_file')
    const readTool = page.locator('.slash-item').filter({ hasText: '读取文件' })
    await expect(readTool).toBeVisible()
    await readTool.click()
    const toolDialog = page.getByRole('dialog', { name: '读取文件' })
    await toolDialog.locator('.tool-field input').first().fill('notes.txt')
    await toolDialog.getByRole('button', { name: '执行工具' }).click()
    await page.locator('.activity-summary').last().click()
    await page.locator('.activity-item-head').last().click()
    await page.getByText('执行结果', { exact: true }).click()
    await expect(page.getByText('hello from notes', { exact: false })).toBeVisible()
    await expect(page.locator('.send-button.stop')).toHaveCount(0)

    await electronApp.evaluate(
      ({ dialog }, destination) => {
        dialog.showSaveDialog = (async () => ({
          canceled: false,
          filePath: destination
        })) as typeof dialog.showSaveDialog
      },
      zipPath
    )
    await page.getByRole('button', { name: '更多功能' }).click()
    await page.getByRole('menuitem', { name: /导出会话/ }).click()
    await expect(page.getByText(/会话已导出到/)).toBeVisible()
    expect((await stat(zipPath)).size).toBeGreaterThan(0)

    await page.getByRole('button', { name: '更多功能' }).click()
    await page.getByRole('menuitem', { name: /提交反馈/ }).click()
    const feedbackDialog = page.getByRole('dialog', { name: '提交反馈' })
    await feedbackDialog
      .locator('textarea')
      .fill('希望继续完善输入框快捷操作')
    await feedbackDialog.getByRole('button', { name: '保存反馈' }).click()
    await expect(page.getByText('反馈已保存到本地')).toBeVisible()
    expect(await readdir(join(dataDir, 'feedback'))).toHaveLength(1)
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => mock.server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  }
})
