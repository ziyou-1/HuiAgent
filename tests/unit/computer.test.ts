import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComputerObservation } from '../../src/shared/contracts'
import { HuiDatabase } from '../../src/main/db/database'
import { ComputerManager } from '../../src/main/computer/computer-manager'
import {
  MAX_COMPUTER_ACTIONS,
  classifyComputerRisk,
  countEffectiveComputerActions,
  evaluateExpectations,
  normalizeCoordinate,
  requiresComputerApproval,
  summarizeComputerActions,
  validateComputerActInput,
  validateComputerActions
} from '../../src/main/computer/computer-actions'
import { MemorySecretStore } from '../../src/main/security/secret-store'
import { getComputerTools } from '../../src/main/tools/computer-tools'
import type { HuiAgentPaths } from '../../src/main/app-paths'
import { mapZoomCoordinate } from '../../src/main/computer/cua-driver-client'

const temporary: string[] = []

afterEach(async () => {
  while (temporary.length > 0) {
    await rm(temporary.pop()!, { recursive: true, force: true })
  }
})

function actions(count: number): Array<{ type: 'wait'; ms: number }> {
  return Array.from({ length: count }, () => ({ type: 'wait', ms: 10 }))
}

describe('computer actions', () => {
  it('accepts a bounded action group and rejects more than five steps', () => {
    expect(validateComputerActions(actions(MAX_COMPUTER_ACTIONS))).toHaveLength(5)
    expect(() => validateComputerActions(actions(6))).toThrow()
  })

  it('accepts the tool input object used by computer_act', () => {
    expect(
      validateComputerActInput({
        actions: [{ type: 'focus', title: '微信' }]
      })
    ).toEqual([{ type: 'focus', title: '微信' }])
    expect(() =>
      validateComputerActInput({ type: 'focus', title: '微信' })
    ).toThrow(/电脑动作无效/)
  })

  it('normalizes single action objects and null optional fields from models', () => {
    expect(
      validateComputerActInput({
        snapshotId: null,
        actions: { type: 'focus', title: '微信', windowId: null }
      })
    ).toEqual([{ type: 'focus', title: '微信' }])
    expect(
      validateComputerActions({
        type: 'click',
        elementId: 's00000001:4',
        x: null,
        y: null
      })
    ).toEqual([{ type: 'click', elementId: 's00000001:4' }])
  })

  it('parses snapshot ids and only auto-approves wait-only batches', () => {
    expect(
      validateComputerActions([
        { type: 'wait_for_window', title: '微信', timeoutMs: 5000 }
      ])
    ).toHaveLength(1)
    expect(
      requiresComputerApproval({
        snapshotId: 'snap-1234',
        actions: [{ type: 'wait', ms: 800 }]
      })
    ).toBe(false)
    expect(
      requiresComputerApproval({
        snapshotId: 'snap-1234',
        actions: [{ type: 'click', elementId: 'uia-1' }]
      })
    ).toBe(true)
    expect(
      requiresComputerApproval({
        actions: { type: 'click', elementId: 's00000001:4' }
      })
    ).toBe(true)
    expect(requiresComputerApproval({ actions: [] })).toBe(false)
    expect(() => validateComputerActInput({ actions: [] })).toThrow(/actions/)
  })

  it('rejects invalid normalized coordinates and incomplete click targets', () => {
    expect(() =>
      validateComputerActions([{ type: 'click', x: 1.2, y: 0.4 }])
    ).toThrow(/电脑动作无效/)
    expect(() => validateComputerActions([{ type: 'click' }])).toThrow(/elementId/)
    expect(() =>
      validateComputerActions([{ type: 'focus' }])
    ).toThrow(/elementId/)
    expect(() =>
      validateComputerActInput({
        actions: [{ type: 'type', text: '冰消珊瑚' }]
      })
    ).toThrow(/先点击或聚焦/)
    expect(
      validateComputerActInput({
        actions: [
          { type: 'click', x: 0.2, y: 0.1, targetLabel: '搜索框' },
          { type: 'wait', ms: 350 },
          { type: 'type', text: '冰消珊瑚' }
        ]
      })
    ).toHaveLength(3)
    expect(() =>
      validateComputerActInput({
        actions: [
          { type: 'wait', ms: 350 },
          { type: 'type', text: '冰消珊瑚' }
        ]
      })
    ).toThrow(/先点击或聚焦/)
    expect(
      validateComputerActions([{ type: 'type', text: '手动输入' }])
    ).toHaveLength(1)
  })

  it('normalizes coordinates and produces readable approval summaries', () => {
    expect(normalizeCoordinate(0.5, 1920)).toBe(960)
    expect(normalizeCoordinate(-1, 1920)).toBe(0)
    expect(normalizeCoordinate(2, 1920)).toBe(1919)
    const summary = summarizeComputerActions([
      { type: 'click', elementId: 'uia-42' },
      { type: 'type', text: '你好 HuiAgent' },
      { type: 'key', key: 's', modifiers: ['ctrl'] }
    ])
    expect(summary).toContain('控件 uia-42')
    expect(summary).toContain('输入文本')
    expect(summary).toContain('ctrl+s')
  })

  it('does not count passive waits as extra risky actions', () => {
    expect(
      countEffectiveComputerActions([
        { type: 'key', key: 'Return' },
        { type: 'wait', ms: 1500 }
      ])
    ).toBe(1)
    expect(
      countEffectiveComputerActions([
        { type: 'click', elementId: 'send-1' },
        { type: 'wait', ms: 300 },
        { type: 'wait', ms: 300 }
      ])
    ).toBe(1)
    expect(
      countEffectiveComputerActions([
        { type: 'click', elementId: 'search-1' },
        { type: 'type', text: '冰消珊瑚' }
      ])
    ).toBe(2)
  })

  it('classifies sensitive actions on the server instead of trusting intent', () => {
    const elements = [
      {
        elementId: 'send-1',
        role: 'Button',
        name: '发送',
        value: '',
        automationId: 'send',
        className: 'Button',
        patterns: [],
        enabled: true,
        offscreen: false,
        focused: false,
        bounds: { x: 0.8, y: 0.9, width: 0.1, height: 0.05 }
      }
    ]
    const risk = classifyComputerRisk(
      {
        intent: 'normal',
        actions: [{ type: 'click', elementId: 'send-1' }]
      },
      { elements }
    )
    expect(risk.risk).toBe('submit')
    expect(risk.reasons.join(' ')).toContain('敏感动作')

    expect(
      classifyComputerRisk({
        actions: [{ type: 'click', x: 0.2, y: 0.3 }]
      }).risk
    ).toBe('unknown')
  })

  it('returns unknown instead of success when UIA cannot verify a self-drawn area', () => {
    const observation = {
      target: 'host' as const,
      snapshotId: 's1',
      scope: 'window' as const,
      capturedAt: new Date().toISOString(),
      width: 100,
      height: 100,
      activeWindow: 'Canvas',
      window: null,
      windows: [],
      elementCount: 0,
      elementsTruncated: false,
      elements: [],
      screenshot: {
        type: 'screenshot' as const,
        mimeType: 'image/png' as const,
        data: 'abc',
        width: 100,
        height: 100
      }
    }
    const results = evaluateExpectations(observation, [
      { textContains: '你好' }
    ])
    expect(results[0]?.state).toBe('unknown')
  })

  it('maps normalized zoom coordinates back into the original window screenshot', () => {
    const point = mapZoomCoordinate(
      {
        id: 'zoom-1',
        snapshotId: 'snap-1',
        pid: 10,
        windowId: '20',
        region: { x: 400, y: 200, width: 200, height: 100 },
        zoomWidth: 400,
        zoomHeight: 200,
        snapshotWidth: 1920,
        snapshotHeight: 1080
      },
      0.5,
      0.5
    )
    expect(point.x).toBe(500)
    expect(point.y).toBe(250)
  })
})

describe('computer tools', () => {
  it('marks observation as approval-free and GUI actions as always approved', async () => {
    const observation: ComputerObservation = {
      target: 'agent',
      snapshotId: 'snap-1234',
      scope: 'window',
      capturedAt: new Date().toISOString(),
      width: 1280,
      height: 720,
      activeWindow: 'Notepad',
      window: null,
      windows: [],
      elementCount: 0,
      elementsTruncated: false,
      elements: [],
      screenshot: {
        type: 'screenshot',
        mimeType: 'image/jpeg',
        data: 'base64',
        width: 1280,
        height: 720
      }
    }
    const manager = {
      getTarget: () => 'agent',
      describeActorTarget: () => 'HuiAgent 虚拟机',
      actionSummary: () => '1. 点击控件',
      riskSummary: () => '风险：普通',
      observe: vi.fn().mockResolvedValue(observation),
      act: vi.fn()
    } as unknown as ComputerManager

    const tools = getComputerTools(manager, 'session-1')
    expect(tools.find((tool) => tool.name === 'computer_observe')?.approval).toBe('never')
    expect(tools.find((tool) => tool.name === 'computer_act')?.approval).toBe('dynamic')
    expect(
      tools
        .find((tool) => tool.name === 'computer_act')
        ?.requiresApproval?.({ actions: [{ type: 'wait', ms: 100 }] })
    ).toBe(false)
    const result = await tools[0]!.execute({})
    expect(typeof result).not.toBe('string')
    if (typeof result !== 'string') {
      expect(result.attachments?.[0]?.data).toBe('base64')
      expect(result.target).toBe('agent')
    }
  })

  it('requires an explicit confirmation before the host target can be selected', async () => {
    const root = await mkdtemp(join(tmpdir(), 'huiagent-computer-'))
    temporary.push(root)
    const paths: HuiAgentPaths = {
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
    const db = new HuiDatabase(':memory:')
    const session = db.createSession()
    const manager = new ComputerManager(
      db,
      new MemorySecretStore(),
      paths,
      join(root, 'missing-scripts')
    )
    try {
      expect(
        manager.actionSummary({ actions: [{ type: 'focus', title: '微信' }] })
      ).toContain('聚焦 微信')
      manager.setSessionActiveGuard((id) => id === session.id)
      await expect(manager.setTarget(session.id, 'agent', '')).rejects.toThrow(
        /正在运行/
      )
      manager.setSessionActiveGuard(() => false)
      await expect(manager.setTarget(session.id, 'host', '')).rejects.toThrow(/明确确认/)
      expect(db.getSession(session.id)?.computerTarget).toBe('agent')
    } finally {
      db.close()
    }
  })

  it('stops observation and preview immediately after an emergency stop', async () => {
    const root = await mkdtemp(join(tmpdir(), 'huiagent-computer-stop-'))
    temporary.push(root)
    const paths: HuiAgentPaths = {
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
    const db = new HuiDatabase(':memory:')
    const session = db.createSession()
    const manager = new ComputerManager(
      db,
      new MemorySecretStore(),
      paths,
      join(root, 'missing-scripts')
    )
    try {
      await manager.emergencyStop()
      expect(await manager.frame(session.id)).toBeNull()
      await expect(manager.observe(session.id)).rejects.toThrow('紧急停止')
      await expect(
        manager.regions(session.id, 'snapshot-1')
      ).rejects.toThrow('紧急停止')
    } finally {
      db.close()
    }
  })
})
