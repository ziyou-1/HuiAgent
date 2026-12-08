import type { FC } from 'react'
import {
  AbsoluteFill,
  Audio,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig
} from 'remotion'
import { Background } from './components/Background'
import { Captions } from './components/Captions'
import { Header, ProgressBar } from './components/Chrome'
import { Pip } from './components/Pip'
import { scenes, type SceneId } from './data'
import {
  AskHelpScene,
  AudienceScene,
  CommentScene,
  DropActScene,
  ExecuteScene,
  IntroScene,
  OutroScene,
  QuestionScene,
  RealityScene,
  TraitsScene
} from './scenes'

const sceneComponents: Record<SceneId, FC> = {
  intro: IntroScene,
  reality: RealityScene,
  traits: TraitsScene,
  'drop-act': DropActScene,
  'ask-help': AskHelpScene,
  audience: AudienceScene,
  comment: CommentScene,
  question: QuestionScene,
  execute: ExecuteScene,
  outro: OutroScene
}

const CutFlash: FC = () => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const seconds = frame / fps
  const sinceCut = Math.min(
    ...scenes
      .map((scene) => seconds - scene.from)
      .filter((delta) => delta >= 0)
  )
  const opacity =
    sinceCut < 3 / fps ? interpolate(sinceCut, [0, 3 / fps], [0.16, 0]) : 0

  return (
    <AbsoluteFill
      style={{
        background: '#FFFFFF',
        opacity,
        pointerEvents: 'none',
        mixBlendMode: 'screen'
      }}
    />
  )
}

export const TalkRemix: FC = () => {
  const { fps, durationInFrames } = useVideoConfig()

  return (
    <AbsoluteFill style={{ backgroundColor: '#08090D', color: '#F6F3EC' }}>
      <Background />
      {scenes.map((scene) => {
        const Component = sceneComponents[scene.id]
        const from = Math.round(scene.from * fps)
        const to = Math.min(durationInFrames, Math.round(scene.to * fps))
        return (
          <Sequence
            key={scene.id}
            from={from}
            durationInFrames={Math.max(1, to - from)}
            name={scene.id}
          >
            <Component />
          </Sequence>
        )
      })}
      <CutFlash />
      <Header />
      <Captions />
      <Pip />
      <ProgressBar />
      <Audio
        src={staticFile('voice.m4a')}
        volume={(frame) =>
          interpolate(
            frame,
            [0, 6, durationInFrames - 16, durationInFrames],
            [0, 1, 1, 0],
            { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
          )
        }
      />
    </AbsoluteFill>
  )
}
