import { Sequence, spring, useCurrentFrame, useVideoConfig } from 'remotion'
import { captions, type CaptionPage } from '../data'
import { colors } from '../theme'

const accents = [
  colors.orange,
  colors.red,
  colors.lime,
  colors.orange,
  colors.cyan,
  colors.amber,
  colors.cyan,
  colors.lime,
  colors.orange,
  colors.lime
]

const CaptionView: React.FC<{ page: CaptionPage; accent: string }> = ({
  page,
  accent
}) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const longest = Math.max(...page.lines.map((line) => line.length))
  const fontSize = longest >= 13 ? 38 : longest >= 11 ? 42 : 46

  return (
    <div className="caption-block">
      <div
        style={{
          width: 54,
          height: 5,
          borderRadius: 99,
          background: accent,
          marginBottom: 14,
          boxShadow: `0 0 18px ${accent}88`
        }}
      />
      {page.lines.map((line, index) => {
        const progress = spring({
          frame: frame - index * 3,
          fps,
          config: { damping: 18, stiffness: 130, mass: 0.8 }
        })
        const clamped = Math.max(0, Math.min(1, progress))
        const parts = page.emphasis ? line.split(page.emphasis) : [line]
        return (
          <div
            className="caption-line"
            key={`${line}-${index}`}
            style={{
              fontSize,
              opacity: 0.3 + 0.7 * clamped,
              transform: `translateY(${(1 - progress) * 22}px)`
            }}
          >
            {parts.map((part, partIndex) => (
              <span key={`${part}-${partIndex}`}>
                {part}
                {partIndex < parts.length - 1 ? (
                  <span className="em" style={{ color: accent }}>
                    {page.emphasis}
                  </span>
                ) : null}
              </span>
            ))}
          </div>
        )
      })}
    </div>
  )
}

export const Captions: React.FC = () => {
  const { fps } = useVideoConfig()

  return (
    <>
      {captions.map((page, index) => (
        <Sequence
          key={`${page.from}-${index}`}
          from={Math.round(page.from * fps)}
          durationInFrames={Math.max(1, Math.round((page.to - page.from) * fps))}
        >
          <CaptionView page={page} accent={accents[index] ?? colors.orange} />
        </Sequence>
      ))}
    </>
  )
}
