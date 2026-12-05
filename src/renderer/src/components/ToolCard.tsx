import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock3,
  Film,
  FolderOpen,
  Image as ImageIcon,
  LoaderCircle,
  ShieldAlert,
  X
} from 'lucide-react'
import { useState } from 'react'
import type {
  ToolAttachment,
  ToolPart,
  VideoJobStatus
} from '@shared/contracts'
import { videoArtifactUrl } from '@shared/video-preview'
import { formatJson } from '../lib/format'
import { LinkifiedText } from './LinkifiedText'

export const toolStatusLabels: Record<ToolPart['status'], string> = {
  pending: '准备执行',
  running: '正在执行',
  completed: '已完成',
  denied: '已拒绝',
  error: '执行失败',
  cancelled: '已取消'
}

export function toolStatusLabel(
  part: Pick<ToolPart, 'status' | 'awaitingApproval'>
): string {
  if (part.status === 'pending' && part.awaitingApproval) return '等待批准'
  return toolStatusLabels[part.status]
}

export const toolSourceLabels: Record<ToolPart['source'], string> = {
  local: '本地工具',
  memory: '长期记忆',
  mcp: 'MCP',
  computer: 'Agent 电脑',
  agent: '子 Agent',
  plugin: '插件',
  skill: '技能',
  browser: '浏览器',
  web: '联网',
  lsp: 'LSP',
  office: 'Office',
  image: '图像',
  terminal: '终端',
  git: 'Git',
  video: '视频',
  trendlume: 'Trendlume'
}

export function ToolStatusIcon({
  status
}: {
  status: ToolPart['status']
}): React.JSX.Element {
  if (status === 'running') return <LoaderCircle size={15} className="spin" />
  if (status === 'completed') return <Check size={15} />
  if (status === 'error') return <AlertTriangle size={15} />
  if (status === 'denied' || status === 'cancelled') return <X size={15} />
  return <Clock3 size={15} />
}

const videoJobStatusLabels: Record<VideoJobStatus, string> = {
  PENDING: '等待中',
  QUEUED: '排队中',
  RUNNING: '生成中',
  RETRYING: '重试中',
  SUCCEEDED: '已完成',
  FAILED: '生成失败',
  CANCELED: '已取消',
  TIMEOUT: '已超时',
  UNKNOWN: '状态未知'
}

function videoJobToolStatus(status: VideoJobStatus): ToolPart['status'] {
  if (status === 'SUCCEEDED') return 'completed'
  if (status === 'FAILED' || status === 'TIMEOUT') return 'error'
  if (status === 'CANCELED') return 'cancelled'
  if (status === 'RUNNING' || status === 'RETRYING') return 'running'
  return 'pending'
}

export function ToolAttachments({
  toolCallId,
  attachments,
  compact = false
}: {
  toolCallId: string
  attachments: ToolAttachment[]
  compact?: boolean
}): React.JSX.Element {
  const [active, setActive] = useState<ToolAttachment | null>(null)
  const thumbnails = (
    <div
      className={`tool-thumbnails${compact ? ' compact' : ''}`}
      aria-label="工具图片"
    >
      {attachments.map((attachment, index) => (
        <button
          type="button"
          className="tool-thumbnail"
          key={`${toolCallId}-attachment-${index}`}
          aria-label={`查看${attachment.type === 'screenshot' ? '截图' : '图片'} ${index + 1}`}
          onClick={() => setActive(attachment)}
        >
          <img
            src={`data:${attachment.mimeType};base64,${attachment.data}`}
            alt={
              attachment.type === 'screenshot'
                ? `电脑截图 ${index + 1}`
                : `图片结果 ${index + 1}`
            }
          />
          <span>
            {attachment.type === 'screenshot' ? '截图' : '图片'} {index + 1}
          </span>
        </button>
      ))}
    </div>
  )
  const overlay = active && (
    <div
      className="tool-image-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      onPointerDown={() => setActive(null)}
    >
      <button
        type="button"
        className="tool-image-close"
        aria-label="关闭图片预览"
        onClick={() => setActive(null)}
      >
        <X size={18} />
      </button>
      <img
        className="tool-image-full"
        src={`data:${active.mimeType};base64,${active.data}`}
        alt={active.type === 'screenshot' ? '电脑截图预览' : '图片结果预览'}
        onPointerDown={(event) => event.stopPropagation()}
      />
    </div>
  )

  if (compact) {
    return (
      <>
        {thumbnails}
        {overlay}
      </>
    )
  }

  return (
    <>
      <details className="tool-media">
        <summary className="tool-media-summary">
          <span>
            <ImageIcon size={13} />
            已查看 {attachments.length} 张图像
          </span>
          <ChevronDown size={13} />
        </summary>
        {thumbnails}
      </details>
      {overlay}
    </>
  )
}

export function ToolCard({
  part,
  canApprove = false,
  onApprove,
  showApprovalActions = true,
  defaultOpen = false,
  videoUpdateCount = 0
}: {
  part: ToolPart
  canApprove?: boolean
  onApprove?: (decision: 'allow' | 'allow-task' | 'deny') => void
  showApprovalActions?: boolean
  defaultOpen?: boolean
  videoUpdateCount?: number
}): React.JSX.Element {
  const canGrantTask =
    part.approvalRisk === 'safe' &&
    part.toolName === 'computer_act'
  const videoJob = part.videoJob
  const videoStatus = videoJob?.status
  const videoStatusText = videoStatus
    ? videoJobStatusLabels[videoStatus]
    : ''
  const videoProgress = videoJob
    ? Math.max(0, Math.min(100, videoJob.progress))
    : 0
  const playableArtifact =
    videoJob?.status === 'SUCCEEDED' && videoJob.localOutputPath
      ? videoJob.artifacts.find(
          (artifact) => artifact.variant === 'final' && artifact.localPath
        ) ??
        videoJob.artifacts.find((artifact) => artifact.localPath)
      : undefined
  const videoPreviewUrl =
    videoJob?.status === 'SUCCEEDED' && videoJob.localOutputPath
      ? videoArtifactUrl(
          videoJob.autovideoJobId,
          playableArtifact?.variant || 'final'
        )
      : null
  return (
    <details
      className={`tool-card tool-${part.status}${
        videoStatus ? ` tool-video-${videoStatus.toLowerCase()}` : ''
      }`}
      open={defaultOpen || undefined}
    >
      <summary className="tool-topline">
        <div className="tool-title">
          <span className="tool-icon">
            <ShieldAlert size={16} />
          </span>
          <div>
            <strong>{videoJob?.title || part.displayName}</strong>
            <span>
              {videoJob
                ? `${part.displayName}${
                    videoUpdateCount > 1
                      ? ` · 已更新 ${videoUpdateCount} 次`
                      : ''
                  }`
                : `${toolSourceLabels[part.source]} · ${
                    part.target === 'host'
                      ? '当前 Windows（高风险）'
                      : part.target === 'agent'
                        ? '隔离虚拟机'
                        : part.risk === 'execute'
                          ? '高权限'
                          : part.risk
                  }`}
            </span>
          </div>
        </div>
        <span className="tool-topline-end">
          {videoJob && (
            <span className="tool-video-inline-progress" aria-hidden="true">
              <span style={{ width: `${videoProgress}%` }} />
            </span>
          )}
          <span className="tool-status">
            <ToolStatusIcon
              status={
                videoStatus
                  ? videoJobToolStatus(videoStatus)
                  : part.status
              }
            />
            {videoStatus
              ? `${videoStatusText} ${Math.round(videoProgress)}%`
              : toolStatusLabel(part)}
          </span>
          <ChevronDown size={14} className="tool-card-chevron" />
        </span>
      </summary>

      <div className="tool-card-body">
        {part.summary && <pre className="tool-summary">{part.summary}</pre>}

        {part.approvalRisk && (
          <div className={`tool-risk risk-${part.approvalRisk}`}>
            {part.approvalRisk === 'safe'
              ? '风险分类：普通操作'
              : part.approvalRisk === 'submit'
                ? '风险分类：提交/发送。该动作不能授权整个任务，必须逐次确认。'
                : '风险分类：无法确认目标。该动作不能授权整个任务，必须逐次确认。'}
          </div>
        )}

        {part.approvalScope === 'task' && (
          <div className="tool-risk risk-safe">已使用本任务授权执行此动作。</div>
        )}

        {part.videoJob && (
          <div className="tool-video-job">
            <div className="tool-video-head">
              <Film size={15} />
              <strong>{part.videoJob.title || part.videoJob.autovideoJobId}</strong>
              <span>{part.videoJob.status}</span>
            </div>
            {videoPreviewUrl ? (
              <div className="tool-video-preview">
                <video
                  className="tool-video-player"
                  controls
                  playsInline
                  preload="metadata"
                  src={videoPreviewUrl}
                >
                  当前系统不支持内嵌视频播放。
                </video>
              </div>
            ) : (
              <div
                className="tool-progress"
                aria-label={`视频进度 ${Math.round(part.videoJob.progress)}%`}
              >
                <span
                  style={{
                    width: `${Math.max(0, Math.min(100, part.videoJob.progress))}%`
                  }}
                />
              </div>
            )}
            <div className="tool-video-meta">
              <span>{Math.round(part.videoJob.progress)}%</span>
              {part.videoJob.error && (
                <span className="error-text">{part.videoJob.error}</span>
              )}
            </div>
            {part.videoJob.artifacts.length > 0 && (
              <div className="tool-video-artifacts">
                {part.videoJob.artifacts.map((artifact) => (
                  <button
                    type="button"
                    className="button subtle small"
                    key={`${part.toolCallId}-${artifact.variant}`}
                    disabled={!artifact.localPath}
                    onClick={() => {
                      void window.hui.video.openOutput(artifact.localPath)
                    }}
                  >
                    <FolderOpen size={13} />
                    打开 {artifact.variant || '成片'}
                  </button>
                ))}
              </div>
            )}
            {part.videoJob.localOutputPath && (
              <code className="tool-video-path">{part.videoJob.localOutputPath}</code>
            )}
          </div>
        )}

        {part.attachments && part.attachments.length > 0 && (
          <ToolAttachments
            toolCallId={part.toolCallId}
            attachments={part.attachments}
          />
        )}

        <details className="tool-details">
          <summary>
            查看调用参数
            <ChevronDown size={14} />
          </summary>
          <pre>{formatJson(part.input)}</pre>
        </details>

        {showApprovalActions &&
          part.status === 'pending' &&
          part.awaitingApproval &&
          onApprove && (
          <div className="tool-actions">
            <div className="tool-note">
              {part.target === 'host'
                ? '这组动作将直接控制你的当前 Windows。请确认参数和影响范围。'
                : '执行前请确认参数和影响范围。'}
            </div>
            <button
              type="button"
              className="button subtle"
              disabled={!canApprove}
              onClick={() => onApprove('deny')}
            >
              拒绝
            </button>
            {canGrantTask && (
              <button
                type="button"
                className="button subtle"
                disabled={!canApprove}
                onClick={() => onApprove('allow-task')}
              >
                允许本任务
              </button>
            )}
            <button
              type="button"
              className="button primary small"
              disabled={!canApprove}
              onClick={() => onApprove('allow')}
            >
              允许本次
            </button>
          </div>
        )}

        {(part.output || part.error) && (
          <details className="tool-output">
            <summary>查看执行结果</summary>
            <pre className={part.error ? 'error-text' : ''}>
              <LinkifiedText text={part.error || part.output || ''} />
            </pre>
          </details>
        )}
      </div>
    </details>
  )
}
