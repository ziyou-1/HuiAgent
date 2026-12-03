import { z } from 'zod'
import type {
  ComputerActInput,
  ComputerAction,
  ComputerElement,
  ComputerExpectation,
  ComputerExpectationResult,
  ComputerObservation,
  ComputerRegion,
  ComputerVerificationState,
  RiskClass
} from '@shared/contracts'

export const MAX_COMPUTER_ACTIONS = 5
export const MAX_COMPUTER_EXPECTATIONS = 4
export const MAX_COMPUTER_NOTE_CHARS = 4_096

const normalized = z.number().finite().min(0).max(1)
const button = z.enum(['left', 'right', 'middle']).optional()
const textMethod = z.enum(['auto', 'uia', 'clipboard', 'sendinput']).optional()

const actionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('launch'),
    path: z.string().trim().min(1).max(2_000),
    args: z.array(z.string().max(2_000)).max(20).optional(),
    waitForWindow: z.string().trim().min(1).max(300).optional(),
    timeoutMs: z.number().int().min(0).max(60_000).optional()
  }),
  z.object({
    type: z.literal('focus'),
    elementId: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(300).optional(),
    windowId: z.string().trim().min(1).max(200).optional()
  }),
  z.object({
    type: z.literal('bring_to_front'),
    title: z.string().trim().min(1).max(300).optional(),
    windowId: z.string().trim().min(1).max(200).optional()
  }),
  z.object({
    type: z.literal('click'),
    elementId: z.string().trim().min(1).max(200).optional(),
    x: normalized.optional(),
    y: normalized.optional(),
    targetLabel: z.string().trim().min(1).max(300).optional(),
    button,
    clickCount: z.number().int().min(1).max(3).optional()
  }),
  z.object({
    type: z.literal('move'),
    x: normalized,
    y: normalized
  }),
  z.object({
    type: z.literal('type'),
    text: z.string().max(20_000),
    method: textMethod,
    elementId: z.string().trim().min(1).max(200).optional()
  }),
  z.object({
    type: z.literal('key'),
    key: z.string().trim().min(1).max(100),
    modifiers: z.array(z.enum(['ctrl', 'alt', 'shift', 'win'])).max(4).optional()
  }),
  z.object({
    type: z.literal('scroll'),
    amount: z.number().finite().min(-20).max(20),
    x: normalized.optional(),
    y: normalized.optional(),
    direction: z.enum(['vertical', 'horizontal']).optional()
  }),
  z.object({
    type: z.literal('drag'),
    fromX: normalized,
    fromY: normalized,
    toX: normalized,
    toY: normalized,
    button
  }),
  z.object({
    type: z.literal('wait'),
    ms: z.number().int().min(0).max(30_000)
  }),
  z.object({
    type: z.literal('wait_for_window'),
    title: z.string().trim().min(1).max(300),
    timeoutMs: z.number().int().min(0).max(60_000).optional()
  }),
  z.object({
    type: z.literal('open_url'),
    url: z
      .string()
      .trim()
      .max(4_000)
      .refine((value) => /^https?:\/\//i.test(value), '只允许 http 或 https 地址')
  }),
  z.object({
    type: z.literal('read_clipboard')
  }),
  z.object({
    type: z.literal('write_clipboard'),
    text: z.string().max(100_000)
  }),
  z.object({
    type: z.literal('window'),
    action: z.enum(['close', 'minimize', 'maximize', 'restore'])
  })
])

const expectationSchema = z
  .object({
    activeWindowContains: z.string().trim().min(1).max(300).optional(),
    textContains: z.string().trim().min(1).max(300).optional(),
    elementPresent: z
      .object({
        role: z.string().trim().min(1).max(120).optional(),
        name: z.string().trim().min(1).max(300).optional()
      })
      .optional(),
    elementGone: z
      .object({
        role: z.string().trim().min(1).max(120).optional(),
        name: z.string().trim().min(1).max(300).optional()
      })
      .optional(),
    valueContains: z
      .object({
        name: z.string().trim().min(1).max(300),
        value: z.string().trim().min(1).max(1_000)
      })
      .optional()
  })
  .strict()

const actionGroupSchema = z.array(actionSchema).min(1).max(MAX_COMPUTER_ACTIONS)
const actInputSchema = z
  .object({
    snapshotId: z.string().trim().min(1).max(200).optional(),
    zoomId: z.string().trim().min(1).max(200).optional(),
    actions: actionGroupSchema,
    expect: z.array(expectationSchema).max(MAX_COMPUTER_EXPECTATIONS).optional(),
    intent: z.enum(['normal', 'submit']).optional()
  })
  .strict()

const SENSITIVE_TEXT =
  /发送|提交|确认|删除|移除|支付|付款|购买|下单|转账|允许|授权|同意|\bsend\b|\bsubmit\b|\bconfirm\b|\bdelete\b|\bremove\b|\bpay\b|\bpurchase\b|\bbuy\b|\btransfer\b|\ballow\b|\bauthorize\b/i

function hasPoint(action: { x?: number; y?: number }): boolean {
  return action.x !== undefined && action.y !== undefined
}

function validateAction(action: ComputerAction): ComputerAction {
  if (
    action.type === 'focus' &&
    !action.elementId &&
    !action.title &&
    !action.windowId
  ) {
    throw new Error('focus 动作必须提供 elementId、windowId 或窗口标题')
  }
  if (action.type === 'bring_to_front' && !action.title && !action.windowId) {
    throw new Error('bring_to_front 动作必须提供 windowId 或窗口标题')
  }
  if (action.type === 'click' && !action.elementId && !hasPoint(action)) {
    throw new Error('click 动作必须提供 elementId，或同时提供归一化 x/y 坐标')
  }
  if (action.type === 'scroll' && (action.x === undefined) !== (action.y === undefined)) {
    throw new Error('scroll 的 x 与 y 必须同时提供')
  }
  if (action.type === 'type' && action.method === 'uia' && !action.elementId) {
    throw new Error('type method=uia 时必须提供 elementId')
  }
  return action
}

function validationError(error: z.ZodError): Error {
  const details = error.issues
    .slice(0, 4)
    .map((issue) => `${issue.path.join('.') || 'actions'} ${issue.message}`)
    .join('；')
  return new Error(
    details
      ? `电脑动作无效：${details}`
      : `电脑动作无效，最多允许 ${MAX_COMPUTER_ACTIONS} 项`
  )
}

function finalizeActions(actions: z.infer<typeof actionGroupSchema>): ComputerAction[] {
  return (actions as ComputerAction[]).map(validateAction)
}

function assertTypedInputHasTarget(actions: ComputerAction[]): void {
  actions.forEach((action, index) => {
    if (action.type !== 'type' || action.elementId) return
    let targetIndex = index - 1
    while (targetIndex >= 0 && actions[targetIndex]?.type === 'wait') {
      targetIndex -= 1
    }
    const previous = actions[targetIndex]
    if (previous?.type !== 'click' && previous?.type !== 'focus') {
      throw new Error(
        '输入文字前必须在同一批动作中先点击或聚焦目标输入框（中间可以等待），避免文字进入错误位置'
      )
    }
  })
}

function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null && item !== undefined)
      .map(([key, item]) => [key, normalizeValue(item)])
  )
}

function normalizeActionsInput(input: unknown): unknown {
  const normalized = normalizeValue(input)
  if (Array.isArray(normalized)) return normalized
  if (normalized && typeof normalized === 'object' && 'type' in normalized) {
    return [normalized]
  }
  return normalized
}

export function validateComputerActions(input: unknown): ComputerAction[] {
  const parsed = actionGroupSchema.safeParse(normalizeActionsInput(input))
  if (!parsed.success) throw validationError(parsed.error)
  return finalizeActions(parsed.data)
}

export function validateComputerActInput(input: unknown): ComputerAction[] {
  return parseComputerActInput(input).actions
}

export function parseComputerActInput(input: unknown): ComputerActInput {
  const normalized = normalizeValue(input)
  const candidate =
    normalized &&
    typeof normalized === 'object' &&
    !Array.isArray(normalized) &&
    'actions' in normalized &&
    normalized.actions &&
    typeof normalized.actions === 'object' &&
    !Array.isArray(normalized.actions)
      ? { ...normalized, actions: [normalized.actions] }
      : normalized
  const parsed = actInputSchema.safeParse(candidate)
  if (!parsed.success) throw validationError(parsed.error)
  const actions = finalizeActions(parsed.data.actions)
  assertTypedInputHasTarget(actions)
  return {
    snapshotId: parsed.data.snapshotId,
    zoomId: parsed.data.zoomId,
    actions,
    expect: parsed.data.expect as ComputerExpectation[] | undefined,
    intent: parsed.data.intent
  }
}

export function countEffectiveComputerActions(actions: ComputerAction[]): number {
  return actions.filter((action) => action.type !== 'wait').length
}

export function requiresComputerApproval(input: unknown): boolean {
  try {
    return !validateComputerActInput(input).every((action) => action.type === 'wait')
  } catch {
    return false
  }
}

export function normalizeCoordinate(value: number, pixelSize: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(pixelSize) || pixelSize <= 0) {
    throw new Error('坐标或屏幕尺寸无效')
  }
  const clamped = Math.min(1, Math.max(0, value))
  return Math.round(clamped * (pixelSize - 1))
}

function elementMatches(
  element: ComputerElement,
  target: { role?: string; name?: string }
): boolean {
  if (target.role && element.role.toLowerCase() !== target.role.toLowerCase()) {
    return false
  }
  if (target.name) {
    const needle = target.name.toLowerCase()
    const haystack = `${element.name} ${element.value} ${element.automationId}`.toLowerCase()
    if (!haystack.includes(needle)) return false
  }
  return true
}

function regionAt(
  regions: ComputerRegion[] | undefined,
  x: number | undefined,
  y: number | undefined
): ComputerRegion | undefined {
  if (!regions || x === undefined || y === undefined) return undefined
  return regions.find(
    (region) =>
      x >= region.bounds.x &&
      x <= region.bounds.x + region.bounds.width &&
      y >= region.bounds.y &&
      y <= region.bounds.y + region.bounds.height
  )
}

export function classifyComputerRisk(
  input: unknown,
  context: {
    elements?: ComputerElement[]
    regions?: ComputerRegion[]
  } = {}
): { risk: RiskClass; reasons: string[] } {
  let parsed: ComputerActInput
  try {
    parsed = parseComputerActInput(input)
  } catch (error) {
    return {
      risk: 'unknown',
      reasons: [error instanceof Error ? error.message : '电脑动作参数无效']
    }
  }
  const reasons: string[] = []
  let risk: RiskClass = 'safe'
  if (parsed.intent === 'submit') {
    risk = 'submit'
    reasons.push('模型标记为提交/发送动作')
  }
  for (const action of parsed.actions) {
    if (action.type === 'click') {
      if (action.elementId) {
        const element = context.elements?.find(
          (item) => item.elementId === action.elementId
        )
        if (!element) {
          risk = 'unknown'
          reasons.push('点击控件不在当前快照中')
          continue
        }
        const label = `${element.name} ${element.automationId} ${element.role}`
        if (SENSITIVE_TEXT.test(label)) {
          risk = 'submit'
          reasons.push(`控件文本包含敏感动作：${element.name || element.automationId}`)
        }
        continue
      }
      if (action.targetLabel) {
        const region = regionAt(context.regions, action.x, action.y)
        if (region && region.text && !region.text.includes(action.targetLabel)) {
          risk = 'unknown'
          reasons.push('坐标点击的目标标签与区域文本不一致')
        } else if (SENSITIVE_TEXT.test(action.targetLabel)) {
          risk = 'submit'
          reasons.push(`坐标点击目标包含敏感动作：${action.targetLabel}`)
        } else if (!region && context.regions && context.regions.length > 0) {
          risk = 'unknown'
          reasons.push('坐标点击未落在已知可读区域')
        }
        continue
      }
      risk = 'unknown'
      reasons.push('坐标点击缺少 targetLabel，无法确认目标')
      continue
    }
    if (action.type === 'key') {
      const key = action.key.toLowerCase()
      if (key === 'enter' || key === 'return') {
        if (risk === 'safe') risk = 'unknown'
        reasons.push('Enter 可能触发发送或提交')
      }
      continue
    }
    if (action.type === 'window' && action.action === 'close') {
      if (risk === 'safe') risk = 'unknown'
      reasons.push('关闭窗口可能丢失未保存内容')
    }
  }
  return { risk, reasons: [...new Set(reasons)].slice(0, 6) }
}

export function evaluateExpectations(
  observation: ComputerObservation,
  expectations: ComputerExpectation[] | undefined
): ComputerExpectationResult[] {
  if (!expectations || expectations.length === 0) return []
  const elements = observation.elements
  const canFailOnMissing = elements.length > 0 && !observation.elementsTruncated
  const hasUiaText = elements.some((element) => element.name || element.value)
  const results: ComputerExpectationResult[] = []
  for (const expectation of expectations) {
    if (expectation.activeWindowContains) {
      const title = `${observation.activeWindow} ${observation.window?.title ?? ''}`
      const ok = title.includes(expectation.activeWindowContains)
      results.push({
        expectation,
        state: ok ? 'pass' : 'fail',
        confidence: 1,
        detail: ok
          ? `活动窗口包含 ${expectation.activeWindowContains}`
          : `活动窗口为 ${observation.activeWindow}`
      })
      continue
    }
    if (expectation.textContains) {
      const needle = expectation.textContains.toLowerCase()
      const found = elements.some((element) =>
        `${element.name} ${element.value} ${element.automationId}`
          .toLowerCase()
          .includes(needle)
      )
      if (found) {
        results.push({
          expectation,
          state: 'pass',
          confidence: 0.95,
          detail: `UI 树包含文本 ${expectation.textContains}`
        })
      } else if (!hasUiaText || !canFailOnMissing) {
        results.push({
          expectation,
          state: 'unknown',
          confidence: 0.2,
          detail: 'UI 树为空或被截断，无法确认文本'
        })
      } else {
        results.push({
          expectation,
          state: 'fail',
          confidence: 0.8,
          detail: `UI 树未包含文本 ${expectation.textContains}`
        })
      }
      continue
    }
    if (expectation.elementPresent || expectation.elementGone) {
      const target = expectation.elementPresent ?? expectation.elementGone!
      const found = elements.some((element) => elementMatches(element, target))
      const wantPresent = Boolean(expectation.elementPresent)
      if (found === wantPresent) {
        results.push({
          expectation,
          state: 'pass',
          confidence: 0.9,
          detail: wantPresent ? '目标控件已出现' : '目标控件已消失'
        })
      } else if (!canFailOnMissing) {
        results.push({
          expectation,
          state: 'unknown',
          confidence: 0.2,
          detail: 'UI 树为空或被截断，无法确认控件状态'
        })
      } else {
        results.push({
          expectation,
          state: 'fail',
          confidence: 0.8,
          detail: wantPresent ? '目标控件未出现' : '目标控件仍然存在'
        })
      }
      continue
    }
    if (expectation.valueContains) {
      const element = elements.find((item) =>
        elementMatches(item, { name: expectation.valueContains!.name })
      )
      if (element?.value.includes(expectation.valueContains.value)) {
        results.push({
          expectation,
          state: 'pass',
          confidence: 0.95,
          detail: '控件值包含预期文本'
        })
      } else if (!element || !canFailOnMissing) {
        results.push({
          expectation,
          state: 'unknown',
          confidence: 0.2,
          detail: '未找到可读取值的控件'
        })
      } else {
        results.push({
          expectation,
          state: 'fail',
          confidence: 0.8,
          detail: '控件值不包含预期文本'
        })
      }
      continue
    }
    results.push({
      expectation,
      state: 'unknown',
      confidence: 0,
      detail: '期望条件为空'
    })
  }
  return results
}

export function overallVerificationState(
  results: ComputerExpectationResult[]
): ComputerVerificationState {
  if (results.some((result) => result.state === 'fail')) return 'fail'
  if (results.some((result) => result.state === 'unknown')) return 'unknown'
  return 'pass'
}

export function summarizeComputerAction(action: ComputerAction): string {
  switch (action.type) {
    case 'launch':
      return `启动 ${action.path}${action.args?.length ? ` ${action.args.join(' ')}` : ''}${
        action.waitForWindow ? `，等待窗口 ${action.waitForWindow}` : ''
      }`
    case 'focus':
      return `聚焦 ${action.elementId ?? action.windowId ?? action.title}`
    case 'bring_to_front':
      return `置顶窗口 ${action.windowId ?? action.title}`
    case 'click': {
      const target = action.elementId
        ? `控件 ${action.elementId}`
        : `${action.targetLabel ? `“${action.targetLabel}” ` : ''}坐标 (${action.x?.toFixed(3)}, ${action.y?.toFixed(3)})`
      return `点击 ${target}${action.clickCount && action.clickCount > 1 ? ` ×${action.clickCount}` : ''}`
    }
    case 'move':
      return `移动鼠标到 (${action.x.toFixed(3)}, ${action.y.toFixed(3)})`
    case 'type': {
      const preview = action.text.replace(/\s+/g, ' ').slice(0, 80)
      const method = action.method && action.method !== 'auto' ? ` [${action.method}]` : ''
      return `输入文本${method}：${preview}${action.text.length > 80 ? '…' : ''}`
    }
    case 'key':
      return `按键 ${action.modifiers?.length ? `${action.modifiers.join('+')}+` : ''}${action.key}`
    case 'scroll':
      return `滚动 ${action.direction === 'horizontal' ? '水平' : '垂直'} ${action.amount}`
    case 'drag':
      return `拖拽 (${action.fromX.toFixed(3)}, ${action.fromY.toFixed(3)}) → (${action.toX.toFixed(3)}, ${action.toY.toFixed(3)})`
    case 'wait':
      return `等待 ${action.ms} 毫秒`
    case 'wait_for_window':
      return `等待窗口 ${action.title}（最多 ${action.timeoutMs ?? 10_000} 毫秒）`
    case 'open_url':
      return `打开网址 ${action.url}`
    case 'read_clipboard':
      return '读取剪贴板'
    case 'write_clipboard':
      return `写入剪贴板：${action.text.replace(/\s+/g, ' ').slice(0, 80)}${
        action.text.length > 80 ? '…' : ''
      }`
    case 'window':
      return `窗口${action.action}`
  }
}

export function summarizeComputerActions(actions: ComputerAction[]): string {
  return actions.map((action, index) => `${index + 1}. ${summarizeComputerAction(action)}`).join('\n')
}
