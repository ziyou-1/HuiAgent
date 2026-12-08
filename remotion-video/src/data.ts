import { SPEED } from './theme'

export type SceneId =
  | 'intro'
  | 'reality'
  | 'traits'
  | 'drop-act'
  | 'ask-help'
  | 'audience'
  | 'comment'
  | 'question'
  | 'execute'
  | 'outro'

export interface SceneDef {
  id: SceneId
  from: number
  to: number
}

const sceneDefs: SceneDef[] = [
  { id: 'intro', from: 0, to: 5.9 },
  { id: 'reality', from: 5.9, to: 11.7 },
  { id: 'traits', from: 11.7, to: 16.9 },
  { id: 'drop-act', from: 16.9, to: 21.0 },
  { id: 'ask-help', from: 21.0, to: 24.1 },
  { id: 'audience', from: 24.1, to: 30.8 },
  { id: 'comment', from: 30.8, to: 32.8 },
  { id: 'question', from: 32.8, to: 38.0 },
  { id: 'execute', from: 38.0, to: 43.2 },
  { id: 'outro', from: 43.2, to: 48.2 }
]

export const scenes: SceneDef[] = sceneDefs.map((scene) => ({
  ...scene,
  from: scene.from / SPEED,
  to: scene.to / SPEED
}))

export interface CaptionPage {
  from: number
  to: number
  lines: string[]
  emphasis?: string
}

const captionPages: CaptionPage[] = [
  {
    from: 0,
    to: 5.9,
    lines: ['大家好', '我注册了一家', '网络科技公司'],
    emphasis: '网络科技公司'
  },
  {
    from: 5.9,
    to: 11.7,
    lines: ['但是现实是', '公司开好了', '客户一个没有'],
    emphasis: '客户一个没有'
  },
  {
    from: 11.7,
    to: 16.9,
    lines: ['野心 · 执行力 · 坚持', '这三样东西', '我一直都相信'],
    emphasis: '执行力'
  },
  {
    from: 16.9,
    to: 21.0,
    lines: ['所以', '我不装了'],
    emphasis: '不装了'
  },
  {
    from: 21.0,
    to: 24.1,
    lines: ['直接来求大家', '给我支支招'],
    emphasis: '支支招'
  },
  {
    from: 24.1,
    to: 30.8,
    lines: ['看笑话的', '想看我翻车的', '想看我做成的', '都留下来'],
    emphasis: '都留下来'
  },
  {
    from: 30.8,
    to: 32.8,
    lines: ['评论区告诉我'],
    emphasis: '评论区'
  },
  {
    from: 32.8,
    to: 38.0,
    lines: ['如果这家公司是你们开的', '第一步你们会做什么'],
    emphasis: '第一步'
  },
  {
    from: 38.0,
    to: 43.2,
    lines: ['我会在里面挑几条', '就去干'],
    emphasis: '就去干'
  },
  {
    from: 43.2,
    to: 48.2,
    lines: ['以后下条视频', '给大家汇报工作'],
    emphasis: '汇报工作'
  }
]

export const captions: CaptionPage[] = captionPages.map((page) => ({
  ...page,
  from: page.from / SPEED,
  to: page.to / SPEED
}))
