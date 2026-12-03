import type {
  ComputerObservation,
  ComputerObserveInput,
  ComputerRegion,
  ComputerZoom
} from '@shared/contracts'
import type { ComputerManager } from '../computer/computer-manager'
import { ComputerActionError } from '../computer/computer-manager'
import { requiresComputerApproval } from '../computer/computer-actions'
import { ToolExecutionError } from './errors'
import type { ToolExecutionResult, ToolSpec } from './types'

function observationResult(observation: ComputerObservation): ToolExecutionResult {
  const payload = {
    target: observation.target,
    snapshotId: observation.snapshotId,
    captureId: observation.captureId,
    scope: observation.scope,
    capturedAt: observation.capturedAt,
    coordinateSpace: observation.coordinateSpace,
    captureQuality: observation.captureQuality,
    notes: observation.notes,
    screen: {
      width: observation.width,
      height: observation.height
    },
    activeWindow: observation.activeWindow,
    window: observation.window,
    windows: observation.windows,
    elementCount: observation.elementCount,
    elementsTruncated: observation.elementsTruncated,
    elements: observation.elements,
    actionResults: observation.actionResults,
    verification: observation.verification
  }
  return {
    output: JSON.stringify(payload, null, 2),
    attachments: [observation.screenshot],
    target: observation.target,
    summary:
      observation.target === 'agent'
        ? `观察 HuiAgent 独立电脑${observation.window ? ` · ${observation.window.title}` : ''}`
        : `观察当前 Windows${observation.window ? ` · ${observation.window.title}` : ''}`
  }
}

function observeInput(input: unknown): ComputerObserveInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const value = input as Record<string, unknown>
  return {
    scope: value.scope === 'screen' ? 'screen' : 'window',
    windowTitle:
      typeof value.windowTitle === 'string' && value.windowTitle.trim()
        ? value.windowTitle.trim()
        : undefined,
    windowId:
      typeof value.windowId === 'string' && value.windowId.trim()
        ? value.windowId.trim()
        : undefined,
    includeElements: value.includeElements !== false
  }
}

const actionItemSchema = {
  type: 'object',
  properties: {
    type: {
      type: 'string',
      enum: [
        'launch',
        'focus',
        'bring_to_front',
        'click',
        'move',
        'type',
        'key',
        'scroll',
        'drag',
        'wait',
        'wait_for_window',
        'open_url',
        'read_clipboard',
        'write_clipboard',
        'window'
      ]
    },
    path: { type: 'string' },
    args: { type: 'array', items: { type: 'string' }, maxItems: 20 },
    waitForWindow: { type: 'string' },
    timeoutMs: { type: 'integer', minimum: 0, maximum: 60000 },
    elementId: { type: 'string' },
    windowId: { type: 'string' },
    title: { type: 'string' },
    x: { type: 'number', minimum: 0, maximum: 1 },
    y: { type: 'number', minimum: 0, maximum: 1 },
    button: { type: 'string', enum: ['left', 'right', 'middle'] },
    clickCount: { type: 'integer', minimum: 1, maximum: 3 },
    text: { type: 'string' },
    method: { type: 'string', enum: ['auto', 'uia', 'clipboard', 'sendinput'] },
    key: { type: 'string' },
    modifiers: {
      type: 'array',
      items: { type: 'string', enum: ['ctrl', 'alt', 'shift', 'win'] },
      maxItems: 4
    },
    amount: { type: 'number', minimum: -20, maximum: 20 },
    direction: { type: 'string', enum: ['vertical', 'horizontal'] },
    fromX: { type: 'number', minimum: 0, maximum: 1 },
    fromY: { type: 'number', minimum: 0, maximum: 1 },
    toX: { type: 'number', minimum: 0, maximum: 1 },
    toY: { type: 'number', minimum: 0, maximum: 1 },
    ms: { type: 'integer', minimum: 0, maximum: 30000 },
    url: { type: 'string' },
    targetLabel: { type: 'string' },
    action: { type: 'string', enum: ['close', 'minimize', 'maximize', 'restore'] }
  },
  required: ['type'],
  additionalProperties: false
}

const expectationSchema = {
  type: 'object',
  properties: {
    activeWindowContains: { type: 'string' },
    textContains: { type: 'string' },
    elementPresent: {
      type: 'object',
      properties: {
        role: { type: 'string' },
        name: { type: 'string' }
      },
      additionalProperties: false
    },
    elementGone: {
      type: 'object',
      properties: {
        role: { type: 'string' },
        name: { type: 'string' }
      },
      additionalProperties: false
    },
    valueContains: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        value: { type: 'string' }
      },
      required: ['name', 'value'],
      additionalProperties: false
    }
  },
  additionalProperties: false
}

export function getComputerTools(
  computer: ComputerManager,
  sessionId: string
): ToolSpec[] {
  const target = computer.getTarget(sessionId)
  return [
    {
      name: 'computer_observe',
      displayName: '观察 Agent 电脑',
      description:
        '观察目标电脑当前前景窗口，或按 windowTitle/windowId 观察指定窗口。返回窗口截图、可见窗口列表、活动窗口、captureId、captureQuality，以及最多 700 个 Windows UI Automation 控件和稳定快照 snapshotId。默认只截取一个窗口，scope=screen 才截取整个桌面；需要原生像素时设置 nativeResolution=true。观察操作无需审批。',
      source: 'computer',
      risk: 'read',
      approval: 'never',
      target,
      inputSchema: {
        type: 'object',
        properties: {
          scope: {
            type: 'string',
            enum: ['window', 'screen'],
            description: 'window 截取单个窗口；screen 截取整个虚拟桌面'
          },
          windowTitle: {
            type: 'string',
            description: '可选：按标题片段选择窗口；省略时观察当前前景窗口'
          },
          windowId: {
            type: 'string',
            description: '可选：使用 windows 列表中的 windowId 精确选择窗口'
          },
          includeElements: {
            type: 'boolean',
            description: '是否返回 UI Automation 元素树，默认 true'
          },
          nativeResolution: {
            type: 'boolean',
            description: '是否按原生分辨率截取窗口，默认 false（长边 1920）'
          }
        },
        additionalProperties: false
      },
      async execute(input) {
        const observation = await computer.observe(sessionId, observeInput(input))
        return observationResult(observation)
      }
    },
    {
      name: 'computer_act',
      displayName: '操作 Agent 电脑',
      description:
        '在目标电脑上执行最多 5 个连续 GUI 动作。先调用 computer_observe，并把返回的 snapshotId 原样传入；坐标动作优先使用 elementId，其次使用同一快照或 computer_zoom 返回的归一化坐标。发送、提交、删除、支付等动作必须设置 intent="submit"；坐标点击必须带 targetLabel。用 expect 声明可验证结果；动作后返回新截图、snapshotId 和 verification。verification.state=unknown 时不得宣称成功。模型不能切换目标电脑。',
      source: 'computer',
      risk: 'execute',
      approval: 'dynamic',
      target,
      requiresApproval: requiresComputerApproval,
      describeInput(input) {
        const snapshot =
          input &&
          typeof input === 'object' &&
          typeof (input as Record<string, unknown>).snapshotId === 'string'
            ? `快照 ${String((input as Record<string, unknown>).snapshotId)}\n`
            : '未提供快照 ID\n'
        return `${computer.describeActorTarget(sessionId)}\n${snapshot}${computer.actionSummary(input)}\n${computer.riskSummary(input, sessionId)}`
      },
      inputSchema: {
        type: 'object',
        properties: {
          snapshotId: {
            type: 'string',
            description: 'computer_observe 返回的快照 ID；用于防止在过期画面上执行动作'
          },
          zoomId: {
            type: 'string',
            description: 'computer_zoom 返回的放大区域 ID；坐标将相对于该放大图'
          },
          actions: {
            type: 'array',
            minItems: 1,
            maxItems: 5,
            description: '按顺序执行的动作组，失败后立即停止',
            items: actionItemSchema
          },
          expect: {
            type: 'array',
            maxItems: 4,
            description: '动作后的可验证结果；UIA 不可读时应返回 unknown，改用 computer_zoom 目视确认',
            items: expectationSchema
          },
          intent: {
            type: 'string',
            enum: ['normal', 'submit'],
            description: '发送、提交、删除、支付、确认类动作必须设为 submit'
          }
        },
        required: ['actions'],
        additionalProperties: false
      },
      async execute(input) {
        try {
          const observation = await computer.act(sessionId, input)
          return observationResult(observation)
        } catch (error) {
          if (error instanceof ComputerActionError) {
            const latest = observationResult(error.observation).output
            throw new ToolExecutionError(
              `${error.message}\n\n最新观察：\n${latest}`,
              [error.observation.screenshot]
            )
          }
          throw error
        }
      }
    },
    ...(computer.getTarget(sessionId) === 'host'
      ? ([
          {
            name: 'computer_zoom',
            displayName: '放大电脑画面',
            description:
              '放大当前窗口的一个局部并返回原生分辨率截图。用于读取小字、联系人名、按钮和验证结果。区域使用相对当前快照的归一化坐标；宽度超过 500px 时设置 tile=true 自动分块（最多 4 块）。',
            source: 'computer',
            risk: 'read',
            approval: 'never',
            target: 'host',
            inputSchema: {
              type: 'object',
              properties: {
                snapshotId: { type: 'string' },
                x1: { type: 'number', minimum: 0, maximum: 1 },
                y1: { type: 'number', minimum: 0, maximum: 1 },
                x2: { type: 'number', minimum: 0, maximum: 1 },
                y2: { type: 'number', minimum: 0, maximum: 1 },
                tile: { type: 'boolean' }
              },
              required: ['snapshotId', 'x1', 'y1', 'x2', 'y2'],
              additionalProperties: false
            },
            async execute(input) {
              const value = input as Record<string, unknown>
              const zooms: ComputerZoom[] = await computer.zoom(sessionId, {
                snapshotId: String(value.snapshotId ?? ''),
                x1: Number(value.x1),
                y1: Number(value.y1),
                x2: Number(value.x2),
                y2: Number(value.y2),
                tile: value.tile === true
              })
              return {
                output: JSON.stringify(
                  {
                    zooms: zooms.map(({ screenshot: _screenshot, ...rest }) => rest)
                  },
                  null,
                  2
                ),
                attachments: zooms.map((zoom) => zoom.screenshot),
                summary: `放大 ${zooms.length} 个区域`
              }
            }
          },
          {
            name: 'computer_regions',
            displayName: '解析电脑文字区域',
            description:
              '解析当前快照中的文字和图标区域，返回文本、置信度和归一化边界。自绘界面（Qt/Canvas）没有 UIA 时，用它定位可点击文字；点击时把区域中心作为坐标并带 targetLabel。',
            source: 'computer',
            risk: 'read',
            approval: 'never',
            target: 'host',
            inputSchema: {
              type: 'object',
              properties: {
                snapshotId: { type: 'string' }
              },
              required: ['snapshotId'],
              additionalProperties: false
            },
            async execute(input) {
              const value = input as Record<string, unknown>
              const regions: ComputerRegion[] = await computer.regions(
                sessionId,
                String(value.snapshotId ?? '')
              )
              return {
                output: JSON.stringify({ regions }, null, 2),
                summary: `识别到 ${regions.length} 个区域`
              }
            }
          },
          {
            name: 'computer_note',
            displayName: '记录电脑任务草稿',
            description:
              '读取、写入或清空当前会话的电脑任务草稿（最多 4KB）。记录窗口 ID、已确认对象、关键坐标和下一步；computer_observe 会带回草稿。',
            source: 'computer',
            risk: 'read',
            approval: 'never',
            target: 'host',
            inputSchema: {
              type: 'object',
              properties: {
                action: { type: 'string', enum: ['get', 'set', 'clear'] },
                text: { type: 'string' }
              },
              required: ['action'],
              additionalProperties: false
            },
            async execute(input) {
              const value = input as Record<string, unknown>
              const note = computer.note(sessionId, {
                action: (value.action === 'set' || value.action === 'clear'
                  ? value.action
                  : 'get') as 'get' | 'set' | 'clear',
                text: typeof value.text === 'string' ? value.text : undefined
              })
              return {
                output: JSON.stringify(note, null, 2),
                summary: note.text ? `草稿 ${note.text.length} 字符` : '草稿为空'
              }
            }
          }
        ] as ToolSpec[])
      : [])
  ]
}
