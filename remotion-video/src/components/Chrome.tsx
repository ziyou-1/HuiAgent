import { useCurrentFrame, useVideoConfig } from 'remotion'

export const Header: React.FC = () => {
  const frame = useCurrentFrame()
  const blink = 0.55 + Math.sin(frame / 9) * 0.35

  return (
    <div className="header">
      <div className="brand">
        <span className="brand-dot" />
        创业实录
        <span className="brand-sub">/ DAY 01</span>
      </div>
      <div className="header-right">
        <span className="live-dot" style={{ opacity: blink }} />
        真实记录
      </div>
    </div>
  )
}

export const ProgressBar: React.FC = () => {
  const frame = useCurrentFrame()
  const { durationInFrames } = useVideoConfig()
  const ratio = Math.min(1, frame / (durationInFrames - 1))

  return (
    <div className="progress">
      <div className="progress-fill" style={{ width: `${ratio * 100}%` }} />
    </div>
  )
}
