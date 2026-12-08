import { Composition } from 'remotion'
import { TalkRemix } from './TalkRemix'
import { TalkPip, defaultTalkPipProps, type TalkPipProps } from './TalkPip'
import { DURATION_IN_FRAMES, FPS, HEIGHT, WIDTH } from './theme'
import './styles.css'

export const RemotionRoot: React.FC = () => {
  return (
    <><Composition
      id="TalkRemix"
      component={TalkRemix}
      durationInFrames={DURATION_IN_FRAMES}
      fps={FPS}
      width={WIDTH}
      height={HEIGHT}
    />
    <Composition
      id="TalkPip"
      component={TalkPip as unknown as React.FC<Record<string, unknown>>}
      defaultProps={defaultTalkPipProps}
      calculateMetadata={({ props }) => {
        const input = props as unknown as TalkPipProps
        return {
          durationInFrames: Math.max(1, Math.ceil(input.durationMs * input.fps / 1000)),
          fps: input.fps,
          width: input.width,
          height: input.height
        }
      }}
    /></>
  )
}
