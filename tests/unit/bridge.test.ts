import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const token = 'huiagent-test-token-0123456789abcdef'
const port = 47839

describe.runIf(process.platform === 'win32')('desktop bridge', () => {
  it('starts its authenticated HTTP endpoint and rejects missing tokens', async () => {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        resolve('resources/computer/HuiAgentBridge.ps1'),
        '-Port',
        String(port)
      ],
      {
        windowsHide: true,
        env: {
          ...process.env,
          HUIAGENT_BRIDGE_TOKEN: token
        },
        stdio: ['ignore', 'ignore', 'pipe']
      }
    )
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    try {
      let authenticated: Response | null = null
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        try {
          authenticated = await fetch(`http://127.0.0.1:${port}/health`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(1_500)
          })
          if (authenticated.ok) break
        } catch {
          // The listener and .NET type compilation may still be starting.
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 300))
      }
      expect(authenticated?.status, stderr).toBe(200)
      const unauthenticated = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(2_000)
      })
      expect(unauthenticated.status).toBe(401)

      const observedResponse = await fetch(
        `http://127.0.0.1:${port}/observe?scope=window&includeElements=true`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(20_000)
        }
      )
      expect(observedResponse.status, stderr).toBe(200)
      const observed = (await observedResponse.json()) as {
        ok: boolean
        snapshotId: string
        elementCount: number
        elements: unknown[]
        width: number
        height: number
      }
      expect(observed.ok, JSON.stringify(observed)).toBe(true)
      expect(observed.snapshotId).toMatch(/^snap-/)
      expect(observed.elementCount).toBeGreaterThan(0)
      expect(Array.isArray(observed.elements)).toBe(true)
      expect(observed.width).toBeGreaterThan(0)
      expect(observed.height).toBeGreaterThan(0)

      const actedResponse = await fetch(`http://127.0.0.1:${port}/act`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          snapshotId: observed.snapshotId,
          actions: [{ type: 'wait', ms: 20 }]
        }),
        signal: AbortSignal.timeout(25_000)
      })
      const acted = (await actedResponse.json()) as {
        ok: boolean
        snapshotId: string
        verification?: { detail?: string }
      }
      expect(acted.ok, JSON.stringify(acted)).toBe(true)
      expect(acted.snapshotId).not.toBe(observed.snapshotId)
      expect(acted.verification?.detail).toContain('post-action snapshot')
    } finally {
      child.kill()
    }
  }, 45_000)
})
