import {
  Clapperboard,
  ExternalLink,
  LoaderCircle,
  RefreshCcw,
  RefreshCw,
  X
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { TrendlumeSessionTask } from '@shared/contracts'
import { errorMessage } from '../lib/format'

export function TrendlumePreviewPanel({
  sessionId,
  refreshKey,
  onReload,
  onClose
}: {
  sessionId: string
  refreshKey: number
  onReload: () => void
  onClose: () => void
}): React.JSX.Element {
  const [tasks, setTasks] = useState<TrendlumeSessionTask[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [frameLoading, setFrameLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  const [error, setError] = useState('')

  const selectedTask =
    tasks.find((task) => task.id === selectedTaskId) ?? tasks[0] ?? null
  const selectedTaskKey = selectedTask?.id ?? null

  const loadTasks = useCallback(
    async (silent = false): Promise<void> => {
      if (!silent) setLoading(true)
      try {
        const next = await window.hui.trendlume.listSessionTasks(sessionId)
        const active = next.filter(isActiveTrendlumeTask)
        setTasks(active)
        setSelectedTaskId((current) =>
          active.some((task) => task.id === current)
            ? current
            : (active[0]?.id ?? null)
        )
        setError('')
      } catch (loadError) {
        setError(errorMessage(loadError))
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [sessionId]
  )

  useEffect(() => {
    if (loading || error || tasks.length > 0) return
    onClose()
  }, [error, loading, onClose, tasks.length])

  useEffect(() => {
    setSelectedTaskId(null)
    setFrameLoading(true)
    void loadTasks()
  }, [loadTasks, refreshKey])

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadTasks(true)
    }, 5_000)
    return () => window.clearInterval(timer)
  }, [loadTasks])

  useEffect(() => {
    setFrameLoading(Boolean(selectedTaskKey))
  }, [selectedTaskKey, reloadKey])

  const reload = (): void => {
    setReloadKey((current) => current + 1)
    onReload()
  }

  return (
    <aside className="trendlume-preview-panel" aria-label="VideoCreatorAgent 任务">
      <header className="trendlume-preview-head">
        <div className="trendlume-preview-title">
          <span className="trendlume-preview-mark">
            <Clapperboard size={16} />
          </span>
          <div>
            <strong>VideoCreatorAgent 任务</strong>
            <span>
              {tasks.length > 0
                ? `当前会话有 ${tasks.length} 个任务进行中`
                : '有任务进行时才显示'}
            </span>
          </div>
        </div>
        <div className="trendlume-preview-actions">
          <button
            type="button"
            className="icon-button"
            title="刷新任务"
            onClick={reload}
          >
            <RefreshCw size={15} />
          </button>
          <button
            type="button"
            className="icon-button"
            title={
              selectedTask ? '在系统浏览器中打开当前任务' : '没有可打开的任务'
            }
            disabled={!selectedTask}
            onClick={() => {
              if (selectedTask) {
                void window.hui.app.openExternal(selectedTask.url)
              }
            }}
          >
            <ExternalLink size={15} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="收起工作台"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </header>
      {tasks.length > 0 && (
        <div className="trendlume-preview-toolbar">
          <select
            value={selectedTask?.id ?? ''}
            aria-label="选择当前会话任务"
            onChange={(event) => setSelectedTaskId(event.target.value)}
          >
            {tasks.map((task) => (
              <option key={task.id} value={task.id}>
                {task.title} · {taskStatusLabel(task)}
              </option>
            ))}
          </select>
          {selectedTask && (
            <span
              className={`trendlume-task-status ${taskStatusTone(selectedTask)}`}
              title={`任务 ${selectedTask.taskId}`}
            >
              {taskStatusLabel(selectedTask)}
            </span>
          )}
        </div>
      )}
      <div className="trendlume-preview-body">
        {loading && (
          <div className="trendlume-preview-loading">
            <LoaderCircle size={16} className="spin" />
            <span>正在读取当前会话任务...</span>
          </div>
        )}
        {!loading && error && (
          <div className="trendlume-preview-state error">
            <RefreshCcw size={18} />
            <strong>无法读取任务</strong>
            <span>{error}</span>
            <button type="button" className="button subtle small" onClick={() => void loadTasks()}>
              重试
            </button>
          </div>
        )}
        {!loading && !error && !selectedTask && (
          <div className="trendlume-preview-state">
            <Clapperboard size={22} />
            <strong>当前没有进行中的视频任务</strong>
            <span>
              面板仅在有任务排队或生产时显示，任务结束后会自动收起。
            </span>
          </div>
        )}
        {!loading && !error && selectedTask && (
          <>
            {frameLoading && (
              <div className="trendlume-preview-loading">
                <LoaderCircle size={16} className="spin" />
                <span>正在加载任务详情...</span>
              </div>
            )}
            <iframe
              key={`${selectedTask.id}:${reloadKey}`}
              src={selectedTask.url}
              title={`Trendlume 任务：${selectedTask.title}`}
              sandbox="allow-forms allow-modals allow-popups allow-same-origin allow-scripts allow-downloads"
              referrerPolicy="no-referrer"
              onLoad={() => setFrameLoading(false)}
            />
          </>
        )}
      </div>
    </aside>
  )
}

const ACTIVE_TASK_STATUSES = new Set([
  'queued',
  'pending',
  'retrying',
  'running',
  'generating',
  'needs_review'
])

export function isActiveTrendlumeTask(task: TrendlumeSessionTask): boolean {
  return [task.latestJobStatus, task.productionStatus].some(
    (status) => status !== null && ACTIVE_TASK_STATUSES.has(status)
  )
}

function taskStatusLabel(task: TrendlumeSessionTask): string {
  const status = task.latestJobStatus ?? task.productionStatus
  const labels: Record<string, string> = {
    queued: '排队中',
    pending: '等待中',
    retrying: '重试中',
    running: '生产中',
    completed: '已完成',
    succeeded: '已完成',
    failed: '失败',
    cancelled: '已取消',
    draft: '草稿',
    generating: '生成中',
    needs_review: '待审核',
    ready: '可生产'
  }
  return labels[status] ?? status ?? '未知'
}

function taskStatusTone(task: TrendlumeSessionTask): string {
  const status = task.latestJobStatus ?? task.productionStatus
  if (status === 'completed' || status === 'succeeded') return 'success'
  if (status === 'failed' || status === 'cancelled') return 'error'
  if (
    status === 'running' ||
    status === 'retrying' ||
    status === 'queued' ||
    status === 'pending'
  ) {
    return 'active'
  }
  return 'idle'
}
