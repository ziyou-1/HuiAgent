export type ShotCategory =
  | 'hook'
  | 'context'
  | 'reveal'
  | 'proof'
  | 'detail'
  | 'transition'
  | 'cta'
  | 'ui'

export type ShotTarget = 'cut' | 'creator'

export interface ShotRecipe {
  id: string
  name: string
  category: ShotCategory
  targets: ShotTarget[]
  intent: string
  description: string
  durationMs: {
    min: number
    typical: number
    max: number
  }
  camera: string
  transitionIn: string
  transitionOut: string
  cutMotion: 'none' | 'zoom_in' | 'zoom_out' | 'pan_left' | 'pan_right'
  sound: string
  cutHint: string
  creatorPrompt: string
  keywords: string[]
}

export interface ShotPlanScene {
  no: number
  recipeId: string
  name: string
  category: ShotCategory
  purpose: string
  durationMs: number
  camera: string
  transitionIn: string
  transitionOut: string
  motion: ShotRecipe['cutMotion']
  sound: string
  cutHint: string
  creatorPrompt: string
  textGuide: string
}

export interface ShotPlan {
  title: string
  brief: string
  platform: string
  mode: ShotTarget
  totalDurationMs: number
  shotCount: number
  pacing: 'fast' | 'medium' | 'slow'
  scenes: ShotPlanScene[]
  notes: string[]
}

export interface ShotCut {
  atMs: number
  fromMs: number
  durationMs: number
}

export interface MediaSegment {
  startMs: number
  endMs: number
  durationMs: number
}

export interface ReferenceAnalysis {
  probe: {
    durationMs: number
    width: number
    height: number
    fps: number
    hasAudio: boolean
    videoCodec: string | null
    audioCodec: string | null
  }
  shots: ShotCut[]
  cutCount: number
  averageShotMs: number
  shortestShotMs: number
  longestShotMs: number
  cadenceVariation: number
  stillnessRatio: number
  motionIntensity: number
  blackSegments: MediaSegment[]
  freezeSegments: MediaSegment[]
  loudness: {
    meanDbfs: number | null
    maxDbfs: number | null
  } | null
  silenceRatio: number
  estimatedBpm: number | null
  beatConfidence: number | null
  styleBrief: string
  recommendations: string[]
}

export type AuditStatus = 'pass' | 'warn' | 'fail'

export interface VideoAuditCheck {
  key: string
  label: string
  status: AuditStatus
  message: string
}

export interface VideoAuditMetrics {
  durationMs: number
  width: number
  height: number
  fps: number
  sampledFrames: number
  blackFrameRatio: number
  frozenFrameRatio: number
  flickerCount: number
  motionIntensity: number
  sceneCutCount: number
  cadenceVariation: number | null
  meanDbfs: number | null
  maxDbfs: number | null
  silenceRatio: number
}

export interface VideoAuditResult {
  status: AuditStatus
  score: number
  checks: VideoAuditCheck[]
  metrics: VideoAuditMetrics
  suggestions: string[]
  frames: Array<{
    atMs: number
    buffer: Buffer
    width: number
    height: number
  }>
}
