import {
  AlertTriangle,
  CircleStop,
  History,
  LockKeyhole,
  Monitor,
  MousePointer2,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Square
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ComputerAction,
  ComputerFrame,
  ComputerStatus,
  ComputerTarget,
  Session
} from '@shared/contracts'
import { errorMessage, formatRelativeTime } from '../lib/format'

function targetName(target: ComputerTarget): string {
  return target === 'host' ? '当前 Windows' : 'Agent 虚拟机'
}

function phaseLabel(status: ComputerStatus | null): string {
  if (!status) return '正在检查'
  switch (status.phase) {
    case 'unsupported':
      return '不支持'
    case 'hyperv-missing':
      return '需要 Hyper-V'
    case 'reboot-required':
      return '需要重启'
    case 'vm-missing':
      return '尚未创建'
    case 'vm-stopped':
      return '已保存'
    case 'bridge-offline':
      return '桌面桥离线'
    case 'ready':
      return '已就绪'
    default:
      return '异常'
  }
}

export function ComputerView({
  session,
  status,
  onStatus,
  onTargetChange,
  onToast
}: {
  session: Session | null
  status: ComputerStatus | null
  onStatus: (status: ComputerStatus) => void
  onTargetChange: (target: ComputerTarget) => void
  onToast: (type: 'error' | 'info', text: string) => void
}): React.JSX.Element {
  const [frame, setFrame] = useState<ComputerFrame | null>(null)
  const [busy, setBusy] = useState('')
  const [adminUser, setAdminUser] = useState('')
  const [adminPassword, setAdminPassword] = useState('')
  const takeoverRef = useRef<HTMLDivElement>(null)
  const pollingRef = useRef(false)
  const sessionId = session?.id ?? null

  const refreshStatus = useCallback(async (): Promise<void> => {
    if (!sessionId) return
    try {
      onStatus(await window.hui.computer.status(sessionId))
    } catch (error) {
      onToast('error', errorMessage(error))
    }
  }, [onStatus, onToast, sessionId])

  useEffect(() => {
    if (!sessionId) return
    void refreshStatus()
    const timer = window.setInterval(() => void refreshStatus(), 2_500)
    const unsubscribe = window.hui.computer.onStatus((next) => {
      if (!sessionId || next.target !== (session?.computerTarget ?? 'agent')) return
      onStatus(next)
    })
    return () => {
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [onStatus, refreshStatus, session?.computerTarget, sessionId])

  useEffect(() => {
    if (!sessionId || status?.phase !== 'ready') {
      setFrame(null)
      return
    }
    let cancelled = false
    let timer = 0
    const poll = async (): Promise<void> => {
      if (cancelled || pollingRef.current) return
      pollingRef.current = true
      try {
        const next = await window.hui.computer.frame(sessionId)
        if (!cancelled) setFrame(next)
      } finally {
        pollingRef.current = false
        if (!cancelled) timer = window.setTimeout(() => void poll(), 200)
      }
    }
    void poll()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [sessionId, status?.phase])

  useEffect(() => {
    if (status?.manualTakeover) {
      window.setTimeout(() => takeoverRef.current?.focus(), 50)
    }
  }, [status?.manualTakeover])

  useEffect(() => {
    if (session?.computerTarget !== 'host') return
    const key = 'huiagent.host-privacy-notice.v1'
    if (window.localStorage.getItem(key)) return
    window.localStorage.setItem(key, 'shown')
    onToast(
      'info',
      '隐私提示：控制当前 Windows 时，桌面截图会发送给当前模型提供方。密码管理器、银行、支付和 Windows 安全中心窗口默认禁止操作。'
    )
  }, [onToast, session?.computerTarget])

  const run = async <T,>(
    label: string,
    action: () => Promise<T>,
    after?: (result: T) => void
  ): Promise<void> => {
    setBusy(label)
    try {
      const result = await action()
      after?.(result)
      await refreshStatus()
    } catch (error) {
      onToast('error', errorMessage(error))
    } finally {
      setBusy('')
    }
  }

  const sendInput = useCallback(
    async (action: ComputerAction): Promise<void> => {
      if (!sessionId || !status?.manualTakeover) return
      try {
        const next = await window.hui.computer.input(sessionId, action)
        if (next) setFrame(next)
      } catch (error) {
        onToast('error', errorMessage(error))
      }
    },
    [onToast, sessionId, status?.manualTakeover]
  )

  const pointerPoint = (
    event: React.MouseEvent<HTMLDivElement>
  ): { x: number; y: number } => {
    const bounds = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
      y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height))
    }
  }

  const toggleTakeover = async (): Promise<void> => {
    if (!sessionId || !status) return
    await run(
      status.manualTakeover ? '退出手动接管' : '进入手动接管',
      () => window.hui.computer.setManualTakeover(sessionId, !status.manualTakeover),
      onStatus
    )
  }

  if (!session) {
    return (
      <section className="computer-shell">
        <div className="computer-empty">请先创建一个会话，再配置 Agent 电脑。</div>
      </section>
    )
  }

  return (
    <section className="computer-shell">
      <header className="computer-header">
        <div>
          <div className="eyebrow">PERSISTENT AGENT COMPUTER</div>
          <h1>Agent 电脑</h1>
          <p>
            {session.computerTarget === 'agent'
              ? '独立 Windows 虚拟机，默认与你的当前桌面隔离。'
              : status?.backend === 'cua'
                ? '当前目标是你的 Windows 桌面，由原生 CUA Driver 直接控制，不经过 PowerShell 脚本。'
                : '当前目标是你的 Windows 桌面；正在检查原生 CUA Driver。'}
            所有 HuiAgent 文件均位于
            <code>{status?.dataRoot ?? 'D:\\HuiAgent'}</code>。
          </p>
        </div>
        <div className="computer-header-actions">
          <span className={`computer-phase phase-${status?.phase ?? 'unknown'}`}>
            {phaseLabel(status)}
          </span>
          <button
            type="button"
            className="button subtle small"
            onClick={() => void refreshStatus()}
          >
            <RefreshCw size={14} />
            刷新
          </button>
          <button
            type="button"
            className="button danger-button small"
            onClick={() =>
              void run('紧急停止', () => window.hui.computer.emergencyStop(), onStatus)
            }
          >
            <CircleStop size={14} />
            紧急停止
          </button>
        </div>
      </header>

      <div className="computer-target-bar">
        <span>当前会话目标</span>
        <button
          type="button"
          className={session.computerTarget === 'agent' ? 'active' : ''}
          onClick={() => onTargetChange('agent')}
        >
          <ShieldCheck size={14} />
          Agent 虚拟机
        </button>
        <button
          type="button"
          className={session.computerTarget === 'host' ? 'active danger' : 'danger'}
          onClick={() => onTargetChange('host')}
        >
          <Monitor size={14} />
          当前 Windows
        </button>
        <span className="computer-target-note">
          {session.computerTarget === 'host'
            ? '当前 Windows 使用原生 CUA Driver；模型无权更改目标。'
            : '模型无权更改目标，只有你能确认切换。'}
        </span>
      </div>

      {session.computerTarget === 'host' && (
        <div className="host-warning computer-host-warning">
          <AlertTriangle size={16} />
          <strong>高风险：目标是你的当前 Windows</strong>
          <span>按 Ctrl+Alt+Shift+H 可取消任务、退出手动接管并阻止后续自动输入。</span>
        </div>
      )}

      {status?.emergencyStopped && (
        <div className="computer-alert emergency">
          <CircleStop size={16} />
          <span>紧急停止已生效，自动电脑输入被阻止。</span>
          <button
            type="button"
            className="button small"
            onClick={() =>
              void run(
                '恢复自动输入',
                () => window.hui.computer.resume(session.id),
                onStatus
              )
            }
          >
            恢复自动输入
          </button>
        </div>
      )}

      {status?.message && (
        <div className={`computer-alert phase-${status.phase}`}>
          <span>{status.message}</span>
        </div>
      )}

      {status?.captureQuality && !status.captureQuality.ok && (
        <div className="computer-alert emergency">
          <AlertTriangle size={16} />
          <span>
            capture_failed：{status.captureQuality.detail}
            {status.captureQuality.blackFrame
              ? '（疑似黑帧，不会把黑图交给模型猜测）'
              : ''}
          </span>
        </div>
      )}

      <div className="computer-layout">
        <div className="computer-screen-column">
          <div
            ref={takeoverRef}
            className={`computer-screen ${status?.manualTakeover ? 'takeover' : ''}`}
            style={
              frame
                ? { aspectRatio: `${Math.max(1, frame.width)} / ${Math.max(1, frame.height)}` }
                : undefined
            }
            tabIndex={0}
            onPointerDown={(event) => {
              if (!status?.manualTakeover || event.button !== 0) return
              const point = pointerPoint(event)
              void sendInput({
                type: 'click',
                x: point.x,
                y: point.y,
                button: 'left',
                clickCount: 1
              })
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              if (!status?.manualTakeover) return
              const point = pointerPoint(event)
              void sendInput({
                type: 'click',
                x: point.x,
                y: point.y,
                button: 'right',
                clickCount: 1
              })
            }}
            onWheel={(event) => {
              if (!status?.manualTakeover) return
              event.preventDefault()
              const amount = Math.max(-20, Math.min(20, Math.round(-event.deltaY / 120) || -1))
              void sendInput({ type: 'scroll', amount })
            }}
            onKeyDown={(event) => {
              if (!status?.manualTakeover) return
              const named = /^(Enter|Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/
              if (named.test(event.key)) {
                event.preventDefault()
                const keyMap: Record<string, string> = {
                  ArrowUp: 'Up',
                  ArrowDown: 'Down',
                  ArrowLeft: 'Left',
                  ArrowRight: 'Right',
                  Escape: 'Esc',
                  PageUp: 'PageUp',
                  PageDown: 'PageDown'
                }
                void sendInput({
                  type: 'key',
                  key: keyMap[event.key] ?? event.key,
                  modifiers: [
                    ...(event.ctrlKey ? (['ctrl'] as const) : []),
                    ...(event.altKey ? (['alt'] as const) : []),
                    ...(event.shiftKey ? (['shift'] as const) : []),
                    ...(event.metaKey ? (['win'] as const) : [])
                  ]
                })
                return
              }
              if (event.ctrlKey || event.altKey || event.metaKey) {
                if (event.key.length === 1) {
                  event.preventDefault()
                  void sendInput({
                    type: 'key',
                    key: event.key,
                    modifiers: [
                      ...(event.ctrlKey ? (['ctrl'] as const) : []),
                      ...(event.altKey ? (['alt'] as const) : []),
                      ...(event.shiftKey ? (['shift'] as const) : []),
                      ...(event.metaKey ? (['win'] as const) : [])
                    ]
                  })
                }
                return
              }
              if (event.key.length === 1) {
                event.preventDefault()
                void sendInput({ type: 'type', text: event.key })
              }
            }}
          >
            {frame ? (
              <img
                src={`data:${frame.mimeType};base64,${frame.data}`}
                alt="Agent 电脑实时画面"
                draggable={false}
              />
            ) : (
              <div className="computer-placeholder">
                <Monitor size={42} />
                <strong>暂无画面</strong>
                <span>
                  {status?.phase === 'ready'
                    ? '正在等待桌面桥第一帧'
                    : '完成左侧安装步骤后，这里会显示约 5 FPS 的内嵌桌面'}
                </span>
              </div>
            )}
            {status?.manualTakeover && (
              <div className="takeover-banner">
                <MousePointer2 size={15} />
                手动接管中 · HuiAgent 自动输入已暂停
              </div>
            )}
          </div>
          <div className="computer-screen-meta">
            <span>{status?.backend === 'cua' ? 'CUA 原生驱动' : 'Hyper-V 桌面桥'}</span>
            <span>{frame ? `${frame.width} × ${frame.height}` : '—'}</span>
            <span>{frame ? `更新于 ${formatRelativeTime(frame.capturedAt)}` : '未连接'}</span>
            {status?.freeDiskGb !== null && status?.freeDiskGb !== undefined && (
              <span>D 盘可用 {status.freeDiskGb.toFixed(1)} GB</span>
            )}
          </div>
        </div>

        <aside className="computer-side-panel">
          <div className="computer-section-head">
            <div>
              <strong>电脑控制</strong>
              <span>{targetName(session.computerTarget)}</span>
            </div>
            <LockKeyhole size={16} />
          </div>

          {session.computerTarget === 'host' && (
            <div className="computer-alert">
              <AlertTriangle size={15} />
              <span>下方虚拟机按钮仍操作隔离的 HuiAgent VM，不会控制当前 Windows。</span>
            </div>
          )}

          <div className="computer-control-grid">
            <button
              type="button"
              disabled={Boolean(busy) || !status?.vmConfigured}
              onClick={() =>
                void run('启动', () => window.hui.computer.start(session.id), onStatus)
              }
            >
              <Play size={15} />
              启动
            </button>
            <button
              type="button"
              disabled={Boolean(busy) || !status?.vmConfigured}
              onClick={() =>
                void run('重启', () => window.hui.computer.restart(session.id), onStatus)
              }
            >
              <RotateCcw size={15} />
              重启
            </button>
            <button
              type="button"
              disabled={Boolean(busy) || !status?.vmConfigured}
              onClick={() =>
                void run('保存', () => window.hui.computer.save(session.id), onStatus)
              }
            >
              <Save size={15} />
              保存
            </button>
            <button
              type="button"
              disabled={Boolean(busy) || !status?.vmConfigured}
              onClick={() => {
                if (
                  window.confirm(
                    '恢复 HuiAgent-Clean 会丢弃虚拟机当前状态。确定继续吗？'
                  )
                ) {
                  void run(
                    '恢复快照',
                    () => window.hui.computer.restoreSnapshot(session.id),
                    onStatus
                  )
                }
              }}
              title="恢复 HuiAgent-Clean 初始检查点"
            >
              <History size={15} />
              初始快照
            </button>
            <button
              type="button"
              disabled={Boolean(busy) || !status?.vmConfigured}
              onClick={() => {
                if (window.confirm('确定强制关闭 HuiAgent 虚拟机吗？')) {
                  void run(
                    '关机',
                    () => window.hui.computer.shutdown(session.id),
                    onStatus
                  )
                }
              }}
            >
              <Power size={15} />
              关机
            </button>
            <button
              type="button"
              className={status?.manualTakeover ? 'active' : ''}
              disabled={Boolean(busy) || status?.phase !== 'ready'}
              onClick={() => void toggleTakeover()}
            >
              <MousePointer2 size={15} />
              {status?.manualTakeover ? '结束接管' : '手动接管'}
            </button>
          </div>

          <div className="computer-setup">
            <strong>安装与网络</strong>
            <div className="setup-step">
              <span className={status?.hypervEnabled ? 'step-ok' : ''}>1</span>
              <div>
                <b>启用 Hyper-V</b>
                <small>
                  {status?.hypervEnabled
                    ? '系统组件已启用'
                    : '需要一次管理员提权；若要求重启，请重启后回到这里'}
                </small>
              </div>
              {!status?.hypervEnabled && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void run(
                      '启用 Hyper-V',
                      () => window.hui.computer.install(),
                      onStatus
                    )
                  }
                >
                  启用
                </button>
              )}
            </div>
            <div className="setup-step">
              <span className={status?.isoPath ? 'step-ok' : ''}>2</span>
              <div>
                <b>选择 Windows ISO</b>
                <small>{status?.isoPath ?? '文件选择器默认打开 D:\\HuiAgent\\ISO'}</small>
              </div>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void run('选择 ISO', () => window.hui.computer.chooseIso())}
              >
                选择
              </button>
            </div>
            <div className="setup-step">
              <span className={status?.vmConfigured ? 'step-ok' : ''}>3</span>
              <div>
                <b>创建并安装虚拟机</b>
                <small>Gen 2 · 4 vCPU · 8 GB · 80 GB · 1920×1080 · 内网 192.168.240.2</small>
              </div>
              <button
                type="button"
                disabled={Boolean(busy) || !status?.isoPath || status?.vmConfigured}
                onClick={() =>
                  void run('创建虚拟机', () => window.hui.computer.createVm(), onStatus)
                }
              >
                创建
              </button>
            </div>

            {status?.vmConfigured && !status.guestConfigured && (
              <form
                className="bridge-setup-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void run(
                    '配置桌面桥',
                    () =>
                      window.hui.computer.configureBridge(
                        session.id,
                        adminUser,
                        adminPassword
                      ),
                    (next) => {
                      setAdminPassword('')
                      onStatus(next)
                    }
                  )
                }}
              >
                <b>4. 配置桌面桥</b>
                <p>
                  在 VMConnect 中完成 Windows 安装并创建管理员后，在这里输入一次管理员凭据。
                </p>
                <input
                  aria-label="虚拟机管理员用户名"
                  placeholder="虚拟机管理员用户名"
                  value={adminUser}
                  onChange={(event) => setAdminUser(event.target.value)}
                />
                <input
                  aria-label="虚拟机管理员密码"
                  type="password"
                  placeholder="虚拟机管理员密码"
                  value={adminPassword}
                  onChange={(event) => setAdminPassword(event.target.value)}
                />
                <button
                  type="submit"
                  className="button primary small"
                  disabled={Boolean(busy) || !adminUser.trim() || adminPassword.length < 4}
                >
                  配置 HuiAgent 用户与桌面桥
                </button>
              </form>
            )}
          </div>

          <div className="computer-security-note">
            <Square size={14} />
            <span>
              截图观察不需要审批；真实鼠标、键盘和启动应用动作最多 10 个一组，执行前必须由你批准。纯等待会自动执行。
            </span>
          </div>
        </aside>
      </div>
    </section>
  )
}
