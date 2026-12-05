import { spawn, type ChildProcess } from 'node:child_process'

export interface ProcessResult {
  code: number | null
  stdout: string
  stderr: string
  output: string
}

export interface ProcessOptions {
  cwd?: string
  timeoutMs?: number
  maxOutputChars?: number
  env?: NodeJS.ProcessEnv
  input?: string
  signal?: AbortSignal
}

export function abortError(): DOMException {
  return new DOMException('操作已取消', 'AbortError')
}

export function terminateProcessTree(child: ChildProcess): void {
  if (!child.pid) {
    child.kill()
    return
  }
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore'
    })
    return
  }
  child.kill()
}

export async function runProcess(
  command: string,
  args: string[],
  options: ProcessOptions = {}
): Promise<ProcessResult> {
  const timeoutMs = options.timeoutMs ?? 120_000
  const maxOutputChars = options.maxOutputChars ?? 50 * 1024

  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(abortError())
      return
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let abortListener: (() => void) | null = null

    const append = (current: string, chunk: Buffer): string => {
      const next = current + chunk.toString('utf8')
      return next.length > maxOutputChars ? next.slice(0, maxOutputChars) : next
    }
    const timer = setTimeout(() => {
      if (settled) return
      terminateProcessTree(child)
    }, timeoutMs)

    const cleanup = (): void => {
      clearTimeout(timer)
      if (abortListener && options.signal) {
        options.signal.removeEventListener('abort', abortListener)
      }
    }
    abortListener = () => {
      if (settled) return
      settled = true
      cleanup()
      terminateProcessTree(child)
      reject(abortError())
    }
    options.signal?.addEventListener('abort', abortListener, { once: true })

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk)
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      resolve({
        code,
        stdout,
        stderr,
        output: `${stdout}${stderr}`.trim()
      })
    })

    if (options.input !== undefined) child.stdin.end(options.input, 'utf8')
    else child.stdin.end()
  })
}

export async function commandExists(command: string): Promise<boolean> {
  try {
    const result = await runProcess('where.exe', [command], {
      timeoutMs: 5_000,
      maxOutputChars: 4_000
    })
    return result.code === 0
  } catch {
    return false
  }
}
