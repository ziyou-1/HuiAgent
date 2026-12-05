import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import type { HuiAgentPaths } from '../../src/main/app-paths'
import { CapabilityManager } from '../../src/main/capabilities/capability-manager'
import {
  assertBrowserNetworkUrl,
  BrowserManager
} from '../../src/main/browser/browser-manager'
import {
  BridgeClient,
  MAX_BRIDGE_RESPONSE_BYTES
} from '../../src/main/computer/bridge-client'
import { HuiDatabase } from '../../src/main/db/database'
import { GitManager } from '../../src/main/git/git-manager'
import { ImageManager } from '../../src/main/images/image-manager'
import { LspManager } from '../../src/main/lsp/lsp-manager'
import { OfficeManager } from '../../src/main/office/office-manager'
import { MemorySecretStore } from '../../src/main/security/secret-store'
import { TerminalManager } from '../../src/main/terminal/terminal-manager'
import { runProcess } from '../../src/main/runtime/process'
import { getLocalTools } from '../../src/main/tools/local-tools'
import { fetchNetworkResource } from '../../src/main/web/safe-fetch'
import { assertNetworkUrl } from '../../src/main/web/url-policy'
import { WebService } from '../../src/main/web/web-service'

const temporary: string[] = []
const databases: HuiDatabase[] = []
const terminals: TerminalManager[] = []
const lspManagers: LspManager[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(dir)
  return dir
}

function database(): HuiDatabase {
  const db = new HuiDatabase(':memory:')
  databases.push(db)
  return db
}

function paths(root: string): HuiAgentPaths {
  return {
    root,
    app: join(root, 'App'),
    data: join(root, 'Data'),
    vm: join(root, 'VM'),
    iso: join(root, 'ISO'),
    downloads: join(root, 'Downloads'),
    plugins: join(root, 'Plugins'),
    skills: join(root, 'Skills'),
    runtimes: join(root, 'Runtimes'),
    browser: join(root, 'Browser'),
    terminals: join(root, 'Terminal'),
    artifacts: join(root, 'Artifacts'),
    temp: join(root, 'Temp'),
    backups: join(root, 'Backups')
  }
}

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close()
  while (terminals.length > 0) await terminals.pop()?.closeAll()
  while (lspManagers.length > 0) await lspManagers.pop()?.closeAll()
  while (temporary.length > 0) {
    const path = temporary.pop()!
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rm(path, { recursive: true, force: true })
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EBUSY' || attempt >= 5) {
          throw error
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
  }
})

describe('capability runtime package manager', () => {
  it('reports bundled and runtime packs and persists installation status', async () => {
    const root = await tempDir('huiagent-capability-')
    const db = database()
    const manager = new CapabilityManager(db, paths(root))
    const initial = await manager.list()
    expect(initial.find((item) => item.id === 'lsp-typescript')?.status).toBe('bundled')
    expect(initial.find((item) => item.id === 'office-python')?.installed).toBe(false)
    db.saveCapabilityPack('office-python', {
      status: 'error',
      lastError: '模拟安装失败'
    })
    const updated = await manager.list()
    expect(updated.find((item) => item.id === 'office-python')?.lastError).toContain(
      '模拟安装失败'
    )
  })

  it('ignores a stale installing record after the previous app session exits', async () => {
    const root = await tempDir('huiagent-capability-')
    const db = database()
    const manager = new CapabilityManager(db, paths(root))
    db.saveCapabilityPack('office-python', {
      status: 'installing'
    })
    const pack = (await manager.list()).find((item) => item.id === 'office-python')
    expect(pack?.status).toBe('not-installed')
    expect(pack?.installed).toBe(false)
  })
})

describe('network policy and settings', () => {
  it('blocks loopback by default and permits it only with explicit configuration', async () => {
    await expect(assertNetworkUrl('http://127.0.0.1:8080', false)).rejects.toThrow(
      '私有'
    )
    await expect(assertNetworkUrl('http://127.0.0.1:8080', true)).resolves.toBeInstanceOf(
      URL
    )
  })

  it('blocks IPv4-mapped IPv6 and special-use IPv4 ranges', async () => {
    await expect(
      assertNetworkUrl('http://[::ffff:127.0.0.1]/', false)
    ).rejects.toThrow('私有')
    await expect(
      assertNetworkUrl('http://[::ffff:7f00:1]/', false)
    ).rejects.toThrow('私有')
    await expect(
      assertNetworkUrl('http://[::ffff:10.0.0.1]/', false)
    ).rejects.toThrow('私有')
    await expect(
      assertNetworkUrl('http://100.64.0.1/', false)
    ).rejects.toThrow('私有')
    await expect(
      assertNetworkUrl('http://[::ffff:8.8.8.8]/', false)
    ).resolves.toBeInstanceOf(URL)
  })

  it('stops reading a response as soon as the byte limit is exceeded', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/octet-stream' })
      response.end(Buffer.alloc(64 * 1024, 1))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server failed')
    try {
      await expect(
        fetchNetworkResource(`http://127.0.0.1:${address.port}/`, {
          allowPrivateNetwork: true,
          maxBytes: 1024,
          timeoutMs: 5_000
        })
      ).rejects.toThrow('上限')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('saves encrypted search credentials without exposing plaintext', () => {
    const db = database()
    const secrets = new MemorySecretStore()
    const web = new WebService(db, secrets)
    const settings = web.saveSettings({
      provider: 'brave',
      searxngUrl: '',
      braveApiKey: 'secret-brave-key',
      allowPrivateNetwork: false
    })
    expect(settings.hasBraveKey).toBe(true)
    expect(JSON.stringify(settings)).not.toContain('secret-brave-key')
    expect(web.getTools().map((tool) => tool.name)).toEqual([
      'web_search',
      'web_fetch'
    ])
  })

  it('fetches a permitted local page and converts HTML to text', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(
        '<html><head><title>Local Test</title></head><body><main>Private page body</main></body></html>'
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server failed')
    const web = new WebService(database(), new MemorySecretStore())
    web.saveSettings({
      provider: 'duckduckgo',
      searxngUrl: '',
      allowPrivateNetwork: true
    })
    try {
      const page = await web.fetchPage(`http://127.0.0.1:${address.port}/`)
      expect(page.title).toBe('Local Test')
      expect(page.text).toContain('Private page body')
      const fetchTool = web.getTools().find((tool) => tool.name === 'web_fetch')
      if (!fetchTool) throw new Error('web_fetch unavailable')
      expect(
        String(
          await fetchTool.execute({
            url: `http://127.0.0.1:${address.port}/`
          })
        )
      ).toContain('Private page body')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('decodes gzip responses and non-UTF-8 charsets', async () => {
    const chinese = Buffer.from([0xd6, 0xd0])
    const html = Buffer.concat([
      Buffer.from('<html><head><title>'),
      chinese,
      Buffer.from('</title></head><body><main>'),
      chinese,
      Buffer.from('</main></body></html>')
    ])
    const server = createServer((_request, response) => {
      response.writeHead(200, {
        'content-type': 'text/html; charset=gbk',
        'content-encoding': 'gzip'
      })
      response.end(gzipSync(html))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server failed')
    const web = new WebService(database(), new MemorySecretStore())
    web.saveSettings({
      provider: 'duckduckgo',
      searxngUrl: '',
      allowPrivateNetwork: true
    })
    try {
      const page = await web.fetchPage(`http://127.0.0.1:${address.port}/`)
      expect(page.title).toBe('中')
      expect(page.text).toContain('中')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('browser integration', () => {
  it('applies the network policy to HTTP, WebSocket and private targets', async () => {
    await expect(
      assertBrowserNetworkUrl('http://127.0.0.1:8080/', false)
    ).rejects.toThrow('私有')
    await expect(
      assertBrowserNetworkUrl('ws://[::ffff:127.0.0.1]:8080/socket', false)
    ).rejects.toThrow('私有')
    await expect(
      assertBrowserNetworkUrl('wss://8.8.8.8/socket', false)
    ).resolves.toBeUndefined()
  })

  it('navigates an isolated Edge session and interacts through snapshot refs', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html>
        <html><head><title>HuiAgent Browser Test</title></head>
        <body>
          <button id="test-button" onclick="console.log('huiagent-clicked'); document.getElementById('result').textContent='clicked'">Run action</button>
          <div id="result">waiting</div>
        </body></html>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server failed')
    const root = await tempDir('huiagent-browser-')
    const db = database()
    const web = new WebService(db, new MemorySecretStore())
    web.saveSettings({
      provider: 'duckduckgo',
      searxngUrl: '',
      allowPrivateNetwork: true
    })
    const manager = new BrowserManager(web, join(root, 'Browser'))
    try {
      const tools = manager.getTools(root)
      const navigate = tools.find((item) => item.name === 'browser_navigate')
      const snapshot = tools.find((item) => item.name === 'browser_snapshot')
      const act = tools.find((item) => item.name === 'browser_act')
      const consoleTool = tools.find((item) => item.name === 'browser_console')
      if (!navigate || !snapshot || !act || !consoleTool) {
        throw new Error('browser tools unavailable')
      }
      const initial = JSON.parse(
        String(
          await navigate.execute({
            url: `http://127.0.0.1:${address.port}/`
          })
        )
      ) as { elements: Array<{ ref: string; name: string }> }
      const button = initial.elements.find((element) => element.name.includes('Run action'))
      expect(button).toBeTruthy()
      await act.execute({ action: 'click', ref: button?.ref })
      expect(String(await consoleTool.execute({}))).toContain('huiagent-clicked')
      expect(String(await snapshot.execute({}))).toContain('HuiAgent Browser Test')
    } finally {
      await manager.closeAll()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 45_000)
})

describe('desktop bridge client limits', () => {
  it('rejects oversized bridge responses before reading the body', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, {
        'content-type': 'application/json',
        'content-length': String(MAX_BRIDGE_RESPONSE_BYTES + 1)
      })
      response.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server failed')
    try {
      const client = new BridgeClient()
      await expect(
        client.frame({
          target: 'agent',
          baseUrl: `http://127.0.0.1:${address.port}`,
          token: 'test-token'
        })
      ).rejects.toThrow('32 MiB')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('image and office tools', () => {
  it('returns a multimodal image attachment and hides the internal path from input metadata', async () => {
    const root = await tempDir('huiagent-image-')
    const workspace = join(root, 'workspace')
    await mkdir(workspace, { recursive: true })
    const imagePath = join(workspace, 'sample.png')
    await sharp({
      create: { width: 20, height: 12, channels: 4, background: '#3366ff' }
    })
      .png()
      .toFile(imagePath)
    const manager = new ImageManager(
      database(),
      new MemorySecretStore(),
      join(root, 'Artifacts')
    )
    const tool = manager.getTools(workspace, 'ask').find((item) => item.name === 'read_image')
    if (!tool) throw new Error('read_image unavailable')
    const result = await tool.execute({ path: 'sample.png' })
    expect(typeof result).toBe('object')
    if (typeof result === 'string') throw new Error('expected attachment result')
    expect(result.attachments?.[0]?.type).toBe('image')
    expect(result.attachments?.[0]?.width).toBe(20)
  })

  it('generates an image through an OpenAI-compatible endpoint', async () => {
    let received: Record<string, unknown> | null = null
    const source = await sharp({
      create: { width: 8, height: 8, channels: 4, background: '#22aa66' }
    })
      .png()
      .toBuffer()
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        if (request.url !== '/v1/images/generations') {
          response.writeHead(404).end()
          return
        }
        received = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
          string,
          unknown
        >
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            data: [{ b64_json: source.toString('base64') }]
          })
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server failed')
    const root = await tempDir('huiagent-image-generation-')
    const manager = new ImageManager(
      database(),
      new MemorySecretStore(),
      join(root, 'Artifacts')
    )
    manager.saveSettings({
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      model: 'mock-image-model',
      defaultSize: '8x8',
      apiKey: 'image-test-key'
    })
    try {
      const tool = manager
        .getTools(root, 'ask')
        .find((item) => item.name === 'generate_image')
      if (!tool) throw new Error('generate_image unavailable')
      const result = await tool.execute({ prompt: 'a green square' })
      expect(typeof result).toBe('object')
      if (typeof result === 'string') throw new Error('expected attachment result')
      expect(result.attachments?.[0]?.type).toBe('image')
      expect(result.attachments?.[0]?.width).toBe(8)
      expect(received).toMatchObject({
        model: 'mock-image-model',
        prompt: 'a green square',
        size: '8x8'
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('fails Office actions clearly when the managed runtime is not installed', async () => {
    const root = await tempDir('huiagent-office-')
    const workspace = join(root, 'workspace')
    await mkdir(workspace, { recursive: true })
    await writeFile(join(workspace, 'memo.docx'), 'not a real document')
    const manager = new OfficeManager(
      join(root, 'Runtimes', 'office-python'),
      join(root, 'office_bridge.py'),
      join(root, 'Artifacts')
    )
    const tool = manager
      .getTools(workspace, 'ask')
      .find((item) => item.name === 'office_inspect')
    if (!tool) throw new Error('office_inspect unavailable')
    await expect(tool.execute({ path: 'memo.docx' })).rejects.toThrow(
      'Office 运行时尚未安装'
    )
  })

  it('rejects a provider image URL that targets a private address', async () => {
    let port = 0
    const server = createServer((request, response) => {
      if (request.method === 'POST') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            data: [{ url: `http://127.0.0.1:${port}/image` }]
          })
        )
        return
      }
      response.writeHead(200, { 'content-type': 'image/png' })
      response.end(Buffer.alloc(16, 1))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server failed')
    port = address.port
    const root = await tempDir('huiagent-image-url-')
    const db = database()
    const manager = new ImageManager(db, new MemorySecretStore(), join(root, 'images'))
    manager.saveSettings({
      baseUrl: `http://127.0.0.1:${address.port}`,
      model: 'test-image',
      defaultSize: '1024x1024',
      apiKey: 'test-key'
    })
    try {
      const tool = manager
        .getTools(null, 'full')
        .find((item) => item.name === 'generate_image')
      if (!tool) throw new Error('generate_image unavailable')
      await expect(tool.execute({ prompt: 'test' })).rejects.toThrow('私有')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('LSP integration', () => {
  it('starts the bundled TypeScript language server and returns symbols', async () => {
    const root = await tempDir('huiagent-lsp-')
    const workspace = join(root, 'workspace')
    await mkdir(workspace, { recursive: true })
    await writeFile(
      join(workspace, 'index.ts'),
      'export const answer: number = 42\n'
    )
    const manager = new LspManager(database(), join(root, 'Runtimes'))
    lspManagers.push(manager)
    const tool = manager
      .getTools(workspace)
      .find((item) => item.name === 'lsp_symbols')
    if (!tool) throw new Error('lsp_symbols unavailable')
    const output = await tool.execute({ path: 'index.ts' })
    expect(output).toContain('answer')
  }, 30_000)
})

describe('terminal jobs', () => {
  it('starts, reads, and terminates a background process', async () => {
    const root = await tempDir('huiagent-terminal-')
    const workspace = join(root, 'workspace')
    await mkdir(workspace, { recursive: true })
    const manager = new TerminalManager(join(root, 'Terminal'))
    terminals.push(manager)
    await manager.initialize()
    const tools = manager.getTools(workspace, 'ask', 'session-a')
    const start = tools.find((item) => item.name === 'job_start')
    const output = tools.find((item) => item.name === 'job_output')
    const stop = tools.find((item) => item.name === 'job_stop')
    if (!start || !output || !stop) throw new Error('terminal tools unavailable')
    const started = JSON.parse(
      String(
        await start.execute({
          command: process.execPath,
          args: ['-e', "console.log('huiagent-job-ok')"]
        })
      )
    ) as { id: string }
    await new Promise((resolve) => setTimeout(resolve, 300))
    const read = JSON.parse(
      String(await output.execute({ id: started.id, waitMs: 1_000 }))
    ) as { output: string }
    expect(read.output).toContain('huiagent-job-ok')
    await stop.execute({ id: started.id })
  })

  it('keeps terminals and jobs scoped to their owning session', async () => {
    const root = await tempDir('huiagent-terminal-')
    const workspace = join(root, 'workspace')
    await mkdir(workspace, { recursive: true })
    const manager = new TerminalManager(join(root, 'Terminal'))
    terminals.push(manager)
    await manager.initialize()
    const toolsA = manager.getTools(workspace, 'ask', 'session-a')
    const toolsB = manager.getTools(workspace, 'ask', 'session-b')
    const start = toolsA.find((item) => item.name === 'job_start')
    const listB = toolsB.find((item) => item.name === 'terminal_list')
    const outputB = toolsB.find((item) => item.name === 'job_output')
    const stopB = toolsB.find((item) => item.name === 'job_stop')
    const stopA = toolsA.find((item) => item.name === 'job_stop')
    if (!start || !listB || !outputB || !stopB || !stopA) {
      throw new Error('terminal tools unavailable')
    }

    const started = JSON.parse(
      String(
        await start.execute({
          command: process.execPath,
          args: ['-e', 'setTimeout(() => {}, 5000)']
        })
      )
    ) as { id: string }

    expect(JSON.parse(String(await listB.execute({})))).toEqual([])
    await expect(outputB.execute({ id: started.id })).rejects.toThrow(
      /不属于当前会话/
    )
    await expect(stopB.execute({ id: started.id })).rejects.toThrow(
      /不属于当前会话/
    )
    await stopA.execute({ id: started.id })
    await new Promise((resolve) => setTimeout(resolve, 300))
  })

  it('cancels a blocking terminal read when the run is aborted', async () => {
    const root = await tempDir('huiagent-terminal-abort-')
    const workspace = join(root, 'workspace')
    await mkdir(workspace, { recursive: true })
    const manager = new TerminalManager(join(root, 'Terminal'))
    terminals.push(manager)
    await manager.initialize()
    const tools = manager.getTools(workspace, 'ask', 'session-a')
    const start = tools.find((item) => item.name === 'job_start')
    const output = tools.find((item) => item.name === 'job_output')
    const stop = tools.find((item) => item.name === 'job_stop')
    if (!start || !output || !stop) throw new Error('terminal tools unavailable')
    const started = JSON.parse(
      String(
        await start.execute({
          command: process.execPath,
          args: ['-e', 'setTimeout(() => {}, 10000)']
        })
      )
    ) as { id: string }
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 100)
      const before = Date.now()
      await expect(
        output.execute(
          { id: started.id, waitMs: 5_000 },
          { signal: controller.signal }
        )
      ).rejects.toMatchObject({ name: 'AbortError' })
      clearTimeout(timer)
      expect(Date.now() - before).toBeLessThan(2_000)
    } finally {
      await stop.execute({ id: started.id })
    }
  })
})

describe('process cancellation', () => {
  it('kills a process tree when its abort signal fires', async () => {
    const controller = new AbortController()
    const started = Date.now()
    const pending = runProcess(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 10000)'],
      { signal: controller.signal }
    )
    setTimeout(() => controller.abort(), 100)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('cancels run_command through the tool execution signal', async () => {
    const workspace = await tempDir('huiagent-cancel-')
    const tool = getLocalTools(workspace, 'ask').find(
      (item) => item.name === 'run_command'
    )
    if (!tool) throw new Error('run_command unavailable')
    const controller = new AbortController()
    const started = Date.now()
    const pending = tool.execute(
      { command: 'Start-Sleep -Seconds 10' },
      { signal: controller.signal, approved: true }
    )
    setTimeout(() => controller.abort(), 500)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(Date.now() - started).toBeLessThan(8_000)
    await new Promise((resolve) => setTimeout(resolve, 300))
  })
})

describe('git tools', () => {
  it('reads status, stages files, and creates a commit', async () => {
    const root = await tempDir('huiagent-git-')
    await runProcess('git', ['init'], { cwd: root })
    await runProcess('git', ['config', 'user.email', 'test@example.com'], {
      cwd: root
    })
    await runProcess('git', ['config', 'user.name', 'HuiAgent Test'], { cwd: root })
    await writeFile(join(root, 'file.txt'), 'hello\n')
    const manager = new GitManager()
    const tools = manager.getTools(root, 'ask')
    const status = tools.find((item) => item.name === 'git_status')
    const stage = tools.find((item) => item.name === 'git_stage')
    const commit = tools.find((item) => item.name === 'git_commit')
    if (!status || !stage || !commit) throw new Error('git tools unavailable')
    expect(String(await status.execute({}))).toContain('file.txt')
    await stage.execute({ paths: ['file.txt'] })
    expect(String(await commit.execute({ message: 'test commit' }))).toContain(
      'test commit'
    )
  })
})
