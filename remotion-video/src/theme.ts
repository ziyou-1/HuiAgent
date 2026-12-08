export const WIDTH = 1080
export const HEIGHT = 1920
export const FPS = 30
export const SPEED = 1.25
export const SOURCE_DURATION_SECONDS = 47.935 / SPEED
export const DURATION_IN_FRAMES = Math.ceil(SOURCE_DURATION_SECONDS * FPS)

export const colors = {
  bg: '#08090D',
  panel: '#13151C',
  panelSoft: '#191C25',
  text: '#F6F3EC',
  muted: '#8C92A1',
  line: 'rgba(255,255,255,0.10)',
  orange: '#FF5C35',
  amber: '#FFB020',
  lime: '#C6FF3D',
  cyan: '#57E6FF',
  red: '#FF3B30',
  green: '#35D07F'
} as const

export const fontFamily =
  '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Source Han Sans SC", sans-serif'

export const displayFont =
  '"Arial Black", "Microsoft YaHei", "PingFang SC", sans-serif'
