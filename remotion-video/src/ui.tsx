import type { CSSProperties, ReactNode } from 'react'
import { AbsoluteFill, spring, useCurrentFrame, useVideoConfig } from 'remotion'
import { colors } from './theme'

export function useEnter(delay = 0, stiffness = 120): CSSProperties {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const progress = spring({
    frame: frame - delay,
    fps,
    config: { damping: 18, stiffness, mass: 0.85 }
  })
  const clamped = Math.max(0, Math.min(1, progress))
  return {
    opacity: frame >= delay ? 0.35 + 0.65 * clamped : 0,
    transform: `translateY(${(1 - progress) * 38}px)`
  }
}

export const SceneShell: React.FC<{
  index: number
  accent?: string
  children: ReactNode
}> = ({ index, accent = colors.orange, children }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const enter = spring({
    frame,
    fps,
    config: { damping: 24, stiffness: 130, mass: 0.8 }
  })
  const push = 1 + (frame / (fps * 70)) * 0.025

  return (
    <AbsoluteFill
      style={{
        opacity: 1,
        transform: `translateY(${(1 - enter) * 18}px) scale(${push})`
      }}
    >
      <AbsoluteFill className="scene">{children}</AbsoluteFill>
      <div
        style={{
          position: 'absolute',
          top: 132,
          left: 64,
          display: 'flex',
          alignItems: 'center',
          gap: 12
        }}
      >
        <span style={{ width: 36, height: 2, background: accent }} />
        <span
          style={{
            fontSize: 18,
            fontWeight: 700,
            letterSpacing: 5,
            color: 'rgba(246,243,236,0.34)'
          }}
        >
          SCENE {String(index + 1).padStart(2, '0')} / 10
        </span>
      </div>
    </AbsoluteFill>
  )
}

export const Panel: React.FC<{
  style?: CSSProperties
  children: ReactNode
}> = ({ style, children }) => (
  <div className="panel" style={style}>
    {children}
  </div>
)

export const Check: React.FC<{ color?: string; size?: number }> = ({
  color = colors.green,
  size = 54
}) => (
  <span
    style={{
      width: size,
      height: size,
      borderRadius: '50%',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: color,
      color: '#08090D',
      fontSize: size * 0.58,
      fontWeight: 900,
      flex: 'none'
    }}
  >
    ✓
  </span>
)

export const EmojiTile: React.FC<{
  emoji: string
  color: string
  size?: number
}> = ({ emoji, color, size = 92 }) => (
  <span
    style={{
      width: size,
      height: size,
      borderRadius: size * 0.28,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: `${color}18`,
      border: `1px solid ${color}44`,
      fontSize: size * 0.52,
      flex: 'none'
    }}
  >
    {emoji}
  </span>
)
