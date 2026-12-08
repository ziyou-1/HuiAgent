import { AbsoluteFill, useCurrentFrame } from 'remotion'
import { colors } from '../theme'

export const Background: React.FC = () => {
  const frame = useCurrentFrame()
  const drift = (frame * 0.45) % 120
  const blobAX = Math.sin(frame / 110) * 60
  const blobAY = Math.cos(frame / 140) * 46
  const blobBX = Math.cos(frame / 95) * 54
  const blobBY = Math.sin(frame / 125) * 40

  return (
    <AbsoluteFill style={{ backgroundColor: colors.bg }}>
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(circle at 18% 12%, rgba(255,92,53,0.16), transparent 38%), radial-gradient(circle at 88% 62%, rgba(87,230,255,0.12), transparent 42%), radial-gradient(circle at 40% 92%, rgba(198,255,61,0.08), transparent 36%)'
        }}
      />
      <div
        className="bg-grid"
        style={{ backgroundPosition: `0 ${drift}px, ${drift * 0.35}px 0` }}
      />
      <div
        className="blob"
        style={{
          width: 660,
          height: 660,
          left: -200,
          top: -140,
          background: 'rgba(255,92,53,0.32)',
          transform: `translate(${blobAX}px, ${blobAY}px)`
        }}
      />
      <div
        className="blob"
        style={{
          width: 560,
          height: 560,
          right: -160,
          top: 760,
          background: 'rgba(87,230,255,0.2)',
          opacity: 0.38,
          transform: `translate(${blobBX}px, ${blobBY}px)`
        }}
      />
      <div
        className="blob"
        style={{
          width: 520,
          height: 520,
          left: -160,
          bottom: 60,
          background: 'rgba(198,255,61,0.15)',
          opacity: 0.34,
          transform: `translate(${blobBY}px, ${-blobBX}px)`
        }}
      />
      <div className="vignette" />
      <div className="grain" />
      <div className="scanlines" />
    </AbsoluteFill>
  )
}
