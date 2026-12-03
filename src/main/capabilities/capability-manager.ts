import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { CapabilityPackInfo } from '@shared/contracts'
import type { HuiDatabase } from '../db/database'
import type { HuiAgentPaths } from '../app-paths'
import { commandExists, runProcess } from '../runtime/process'

interface PackDefinition {
  id: string
  name: string
  description: string
  version: string
  requirements: string[]
  bundled?: boolean
  installed: () => Promise<boolean>
  install: () => Promise<void>
  remove: () => Promise<void>
}

const OFFICE_PACKAGES = [
  'python-docx==1.2.0',
  'openpyxl==3.1.5',
  'python-pptx==1.0.2',
  'pypdf==6.6.0',
  'pdfplumber==0.11.9',
  'Pillow==12.1.1',
  'pypdfium2==5.4.0'
]

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class CapabilityManager {
  private readonly activeInstalls = new Map<string, Promise<CapabilityPackInfo>>()

  constructor(
    private readonly db: HuiDatabase,
    private readonly paths: HuiAgentPaths
  ) {}

  getRuntimeRoot(id: string): string {
    return join(this.paths.runtimes, id)
  }

  async list(): Promise<CapabilityPackInfo[]> {
    const result: CapabilityPackInfo[] = []
    for (const definition of this.definitions()) {
      const record = this.db.getCapabilityPack(definition.id)
      let status: CapabilityPackInfo['status'] = 'not-installed'
      let installed = false
      let lastError = record?.lastError ?? null
      try {
        if (definition.bundled) {
          installed = true
          status = 'bundled'
        } else if (this.activeInstalls.has(definition.id)) {
          status = 'installing'
        } else {
          installed = await definition.installed()
          if (installed) status = 'ready'
          else if (record?.status === 'error') status = 'error'
        }
      } catch (error) {
        status = 'error'
        lastError = errorMessage(error)
      }
      result.push({
        id: definition.id,
        name: definition.name,
        description: definition.description,
        kind: definition.bundled ? 'bundled' : 'runtime',
        status,
        version: record?.version || definition.version,
        installed,
        requirements: definition.requirements,
        lastError,
        updatedAt: record?.updatedAt ?? null
      })
    }
    return result
  }

  async install(id: string): Promise<CapabilityPackInfo> {
    const active = this.activeInstalls.get(id)
    if (active) return active
    const task = this.installPack(id)
    this.activeInstalls.set(id, task)
    try {
      return await task
    } finally {
      this.activeInstalls.delete(id)
    }
  }

  private async installPack(id: string): Promise<CapabilityPackInfo> {
    const definition = this.definition(id)
    if (definition.bundled) return (await this.list()).find((item) => item.id === id)!
    const root = this.getRuntimeRoot(id)
    await mkdir(root, { recursive: true })
    this.db.saveCapabilityPack(id, {
      version: definition.version,
      rootPath: root,
      status: 'installing',
      lastError: null
    })
    try {
      await definition.install()
      this.db.saveCapabilityPack(id, {
        version: definition.version,
        rootPath: root,
        status: 'ready',
        lastError: null
      })
    } catch (error) {
      this.db.saveCapabilityPack(id, {
        version: definition.version,
        rootPath: root,
        status: 'error',
        lastError: errorMessage(error)
      })
      throw error
    }
    return (await this.list()).find((item) => item.id === id)!
  }

  async repair(id: string): Promise<CapabilityPackInfo> {
    const active = this.activeInstalls.get(id)
    if (active) return active
    const task = this.repairPack(id)
    this.activeInstalls.set(id, task)
    try {
      return await task
    } finally {
      this.activeInstalls.delete(id)
    }
  }

  private async repairPack(id: string): Promise<CapabilityPackInfo> {
    await this.removePack(id)
    return this.installPack(id)
  }

  async remove(id: string): Promise<void> {
    if (this.activeInstalls.has(id)) {
      throw new Error('该能力正在安装，请等待完成后再卸载')
    }
    await this.removePack(id)
  }

  private async removePack(id: string): Promise<void> {
    const definition = this.definition(id)
    if (definition.bundled) throw new Error('内置能力不能卸载')
    await definition.remove()
    await rm(this.getRuntimeRoot(id), { recursive: true, force: true })
    this.db.deleteCapabilityPack(id)
  }

  private definition(id: string): PackDefinition {
    const found = this.definitions().find((item) => item.id === id)
    if (!found) throw new Error(`未知能力包：${id}`)
    return found
  }

  private definitions(): PackDefinition[] {
    const officeRoot = this.getRuntimeRoot('office-python')
    const officePython = join(officeRoot, 'venv', 'Scripts', 'python.exe')
    const lspPythonRoot = this.getRuntimeRoot('lsp-python')
    const lspPythonRuntime = join(lspPythonRoot, 'venv', 'Scripts', 'python.exe')
    const lspPython = join(lspPythonRoot, 'venv', 'Scripts', 'pylsp.exe')
    const lspGoRoot = this.getRuntimeRoot('lsp-go')
    const lspGo = join(lspGoRoot, 'bin', 'gopls.exe')
    const lspRustRoot = this.getRuntimeRoot('lsp-rust')
    const lspRust = join(lspRustRoot, 'bin', 'rust-analyzer.exe')

    return [
      {
        id: 'lsp-typescript',
        name: 'TypeScript / JavaScript LSP',
        description: '随应用提供 TypeScript 语言服务器，无需额外下载。',
        version: 'bundled',
        requirements: ['Node.js'],
        bundled: true,
        installed: async () => true,
        install: async () => undefined,
        remove: async () => undefined
      },
      {
        id: 'lsp-python',
        name: 'Python LSP',
        description: '在受控 Python 虚拟环境中安装 python-lsp-server。',
        version: '1.13.0',
        requirements: ['Python 3.10+'],
        installed: async () =>
          existsSync(lspPython) &&
          (await this.pythonHasModules(lspPythonRuntime, ['pylsp'])),
        install: async () => {
          const python = await this.requirePython()
          const venv = join(lspPythonRoot, 'venv')
          const venvPython = await this.createPythonVenv(
            python,
            venv,
            lspPythonRoot
          )
          await this.installPythonPackages(
            venvPython,
            ['python-lsp-server==1.13.0'],
            lspPythonRoot,
            300_000
          )
        },
        remove: async () => undefined
      },
      {
        id: 'lsp-go',
        name: 'Go LSP',
        description: '通过本机 Go 工具链安装 gopls。',
        version: 'latest',
        requirements: ['Go 1.22+'],
        installed: async () => existsSync(lspGo),
        install: async () => {
          if (!(await commandExists('go'))) throw new Error('未找到 Go 工具链')
          await mkdir(join(lspGoRoot, 'bin'), { recursive: true })
          await this.runChecked(
            'go',
            ['install', 'golang.org/x/tools/gopls@latest'],
            lspGoRoot,
            300_000,
            { ...process.env, GOBIN: join(lspGoRoot, 'bin') }
          )
        },
        remove: async () => undefined
      },
      {
        id: 'lsp-rust',
        name: 'Rust LSP',
        description: '通过 rustup 安装 rust-analyzer，并复制到 HuiAgent 运行时目录。',
        version: 'latest',
        requirements: ['Rustup'],
        installed: async () => existsSync(lspRust),
        install: async () => {
          if (!(await commandExists('rustup'))) throw new Error('未找到 rustup')
          await this.runChecked(
            'rustup',
            ['component', 'add', 'rust-analyzer'],
            lspRustRoot,
            300_000
          )
          const home = process.env.USERPROFILE ?? ''
          const source = join(home, '.rustup', 'toolchains')
          if (!existsSync(source)) {
            throw new Error('rust-analyzer 已安装，但无法定位工具链目录')
          }
          const { readdir, copyFile } = await import('node:fs/promises')
          const toolchains = await readdir(source)
          let copied = false
          await mkdir(join(lspRustRoot, 'bin'), { recursive: true })
          for (const toolchain of toolchains) {
            const candidate = join(source, toolchain, 'bin', 'rust-analyzer.exe')
            if (!existsSync(candidate)) continue
            await copyFile(candidate, lspRust)
            copied = true
            break
          }
          if (!copied) throw new Error('未找到 rust-analyzer.exe')
        },
        remove: async () => undefined
      },
      {
        id: 'office-python',
        name: 'Office 文档运行时',
        description:
          '安装 docx、xlsx、pptx、PDF 的读写与页面渲染依赖；LibreOffice 仍需用户自行安装。',
        version: '2026.12',
        requirements: ['Python 3.10+'],
        installed: async () =>
          await this.pythonHasModules(officePython, [
            'docx',
            'openpyxl',
            'pptx',
            'pypdf',
            'pdfplumber',
            'pypdfium2',
            'PIL'
          ]),
        install: async () => {
          const python = await this.requirePython()
          const venv = join(officeRoot, 'venv')
          const venvPython = await this.createPythonVenv(python, venv, officeRoot)
          await this.installPythonPackages(
            venvPython,
            OFFICE_PACKAGES,
            officeRoot,
            600_000
          )
        },
        remove: async () => undefined
      }
    ]
  }

  private async requirePython(): Promise<string> {
    for (const candidate of ['python', 'py']) {
      if (await commandExists(candidate)) return candidate
    }
    throw new Error('未找到 Python 3.10+')
  }

  private async pythonHasModules(
    python: string,
    modules: string[]
  ): Promise<boolean> {
    if (!existsSync(python)) return false
    try {
      const result = await runProcess(python, ['-c', `import ${modules.join(', ')}`], {
        timeoutMs: 15_000,
        maxOutputChars: 4_000
      })
      return result.code === 0
    } catch {
      return false
    }
  }

  private async createPythonVenv(
    python: string,
    venv: string,
    cwd: string
  ): Promise<string> {
    await this.runChecked(python, ['-m', 'venv', venv], cwd, 180_000)
    return join(venv, 'Scripts', 'python.exe')
  }

  private async installPythonPackages(
    venvPython: string,
    packages: string[],
    cwd: string,
    timeoutMs: number
  ): Promise<void> {
    await this.runChecked(
      venvPython,
      ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', ...packages],
      cwd,
      timeoutMs
    )
  }

  private async runChecked(
    command: string,
    args: string[],
    cwd: string,
    timeoutMs = 120_000,
    env = process.env
  ): Promise<void> {
    const result = await runProcess(command, args, {
      cwd,
      timeoutMs,
      maxOutputChars: 12_000,
      env
    })
    if (result.code !== 0) {
      throw new Error(
        `${command} 安装失败（退出码 ${result.code}）\n${result.output.slice(-4_000)}`
      )
    }
  }
}
