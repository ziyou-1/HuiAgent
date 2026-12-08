import type { FC } from 'react'
import {
  AbsoluteFill,
  Audio,
  OffthreadVideo,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig
} from 'remotion'
import { colors, fontFamily } from './theme'

export interface TalkPipScene {
  fromMs: number
  toMs: number
  title: string
  lines: string[]
  emphasis?: string
}

export interface TalkPipProps {
  durationMs: number
  fps: number
  width: number
  height: number
  mediaBase: string
  scenes: TalkPipScene[]
  pip: { right: number; bottom: number; width: number; height: number }
}

export const defaultTalkPipProps: TalkPipProps = {
  durationMs: 38_400,
  fps: 30,
  width: 1080,
  height: 1920,
  mediaBase: '',
  scenes: [{ fromMs: 0, toMs: 38_400, title: '口播重点', lines: ['在这里写入视频文案'] }],
  pip: { right: 44, bottom: 48, width: 300, height: 533 }
}

const StoryCard: FC<{ scene: TalkPipScene; index: number; scale: number }> = ({ scene, index, scale }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const enter = spring({ frame, fps, config: { damping: 20, stiffness: 105 } })
  const opacity = Math.max(0, Math.min(1, enter))
  return (
    <AbsoluteFill style={{ padding: `${290 * scale}px ${60 * scale}px`, fontFamily }}>
      <div style={{ color: colors.orange, fontSize: 24 * scale, letterSpacing: 5 * scale, opacity }}>
        口播重点 · {String(index + 1).padStart(2, '0')}
      </div>
      <div style={{ marginTop: 42 * scale, fontSize: 78 * scale, fontWeight: 900, lineHeight: 1.18, opacity,
        transform: `translateY(${(1 - opacity) * 40 * scale}px)` }}>
        {scene.title}
      </div>
      <div style={{ marginTop: 100 * scale, maxWidth: 920 * scale, display: 'grid', gap: 24 * scale }}>
        {scene.lines.map((line, lineIndex) => {
          const progress = spring({ frame: frame - 5 - lineIndex * 5, fps, config: { damping: 18, stiffness: 115 } })
          const visible = Math.max(0, Math.min(1, progress))
          const pieces = scene.emphasis ? line.split(scene.emphasis) : [line]
          return (
            <div key={`${lineIndex}-${line}`} style={{ fontSize: 48 * scale, fontWeight: 750, lineHeight: 1.35,
              opacity: visible, transform: `translateX(${(1 - visible) * -35 * scale}px)` }}>
              {pieces.map((piece, pieceIndex) => (
                <span key={pieceIndex}>{piece}{pieceIndex < pieces.length - 1 && (
                  <span style={{ color: colors.orange, fontWeight: 900 }}>{scene.emphasis}</span>
                )}</span>
              ))}
            </div>
          )
        })}
      </div>
    </AbsoluteFill>
  )
}

export const TalkPip: FC<TalkPipProps> = ({ durationMs, width, mediaBase, scenes, pip }) => {
  const frame = useCurrentFrame()
  const { fps, durationInFrames } = useVideoConfig()
  const scale = width / 1080
  return (
    <AbsoluteFill style={{ background: colors.bg, color: colors.text, fontFamily }}>
      <AbsoluteFill style={{ background: 'radial-gradient(circle at 18% 12%, rgba(255,92,53,.18), transparent 42%), radial-gradient(circle at 88% 62%, rgba(87,230,255,.11), transparent 45%)' }} />
      <div className="bg-grid" />
      <div style={{ position: 'absolute', top: 58 * scale, left: 56 * scale, fontSize: 26 * scale, fontWeight: 800 }}>
        <span style={{ color: colors.orange }}>●</span> 真实口播
      </div>
      {scenes.map((scene, index) => {
        const from = Math.round(scene.fromMs * fps / 1000)
        const to = Math.min(durationInFrames, Math.round(scene.toMs * fps / 1000))
        return <Sequence key={`${index}-${from}`} from={from} durationInFrames={Math.max(1, to - from)}>
          <StoryCard scene={scene} index={index} scale={scale} />
        </Sequence>
      })}
      {mediaBase && <div style={{ position: 'absolute', right: pip.right, bottom: pip.bottom,
        width: pip.width, height: pip.height, borderRadius: 24 * scale, overflow: 'hidden',
        border: '2px solid rgba(255,255,255,.28)', boxShadow: '0 28px 80px rgba(0,0,0,.6)', background: '#000' }}>
        <OffthreadVideo src={staticFile(`${mediaBase}/source-pip.mp4`)} muted
          style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      </div>}
      {mediaBase && <Audio src={staticFile(`${mediaBase}/voice.m4a`)} volume={(currentFrame) =>
        interpolate(currentFrame, [0, 6, durationInFrames - 12, durationInFrames], [0, 1, 1, 0],
          { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })} />}
      <div className="progress" style={{ height: 8 * scale }}>
        <div className="progress-fill" style={{ width: `${Math.min(100, frame / Math.max(1, durationMs * fps / 1000 - 1) * 100)}%` }} />
      </div>
    </AbsoluteFill>
  )
}
