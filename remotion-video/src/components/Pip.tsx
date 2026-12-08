import { OffthreadVideo, staticFile, useCurrentFrame, useVideoConfig, spring } from 'remotion'

export const Pip: React.FC = () => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const enter = spring({
    frame: frame - 8,
    fps,
    config: { damping: 16, stiffness: 90, mass: 0.9 }
  })
  const float = Math.sin(frame / 42) * 3.5

  return (
    <div
      className="pip"
      style={{
        opacity: Math.min(1, enter),
        transform: `translateY(${float + (1 - enter) * 46}px) scale(${0.86 + 0.14 * enter})`
      }}
    >
      <OffthreadVideo
        src={staticFile('source-pip.mp4')}
        muted
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
      />
      <div className="pip-tag">
        <span className="pip-rec" />
        原片 · 竖屏
      </div>
    </div>
  )
}
