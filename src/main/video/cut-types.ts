import type {
  VideoArtifactView,
  VideoJobStatus
} from '@shared/contracts'

export type { CutSpeechCatalog, CutWorkflowCatalog, CutWorkflowOption } from '@shared/contracts'

export interface CutCostItem {
  item: string
  qty: number
  unitCost: number
  subtotal: number
}

export type CutCostConfidence = 'known-free' | 'estimated' | 'unknown'

export interface CutCostEstimate {
  currency: 'CNY'
  total: number
  breakdown: CutCostItem[]
  samples: number
  basis: 'history' | 'default'
  confidence: CutCostConfidence
  note?: string
  requiresConfirmation?: boolean
}

export interface CutPreviewFrame {
  index: number
  atMs: number
  url: string
}

export interface CutPreview {
  previewId: string
  videoUrl: string
  durationMs: number
  width: number
  height: number
  frames: CutPreviewFrame[]
  warnings: string[]
}

export interface CutPlan {
  id: string
  action: 'submit' | 'rework'
  externalSessionId: string
  title: string | null
  paramsHash: string
  estimate: CutCostEstimate & { requiresConfirmation: boolean }
  requiresConfirmation: boolean
  preview: CutPreview | null
  status: 'PENDING' | 'EXECUTING' | 'EXECUTED' | 'FAILED' | 'EXPIRED'
  jobId: string | null
  expiresAt: number
  createdAt: number
}

export type CutArtifact = VideoArtifactView

export interface CutJob {
  id: string
  platformJobId?: string
  title: string | null
  status: VideoJobStatus
  progress: number
  totalScenes?: number
  completedScenes?: number
  costTotal?: number
  errorCode?: string | null
  errorMessage?: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
  artifacts: CutArtifact[]
  sceneTasks?: unknown[]
}

export interface CutPlanExecution {
  plan: CutPlan
  job: CutJob
}

export interface CutAsset {
  id: string
  name: string
  kind: 'image' | 'video' | 'audio' | 'subtitle'
  storageKey: string
  storage_key?: string
  mime_type?: string
  bytes?: number
  duration_ms?: number | null
  width?: number | null
  height?: number | null
}

export interface CutHealth {
  service: 'autovideo'
  pid?: number
  cutApiVersion: number
  enabled: boolean
  configured: boolean
  queueDriver: string
  providerMode: string
  previewEnabled: boolean
  mediaRenderEnabled: boolean
  planTtlMs: number
  maxUploadBytes: number
}

export interface CutEvaluation {
  jobId: string
  evaluatedAt: number
  status: 'pass' | 'warn' | 'fail'
  summary: string
  artifact: Record<string, unknown> | null
  frames: Array<Record<string, unknown>>
  issues: Array<Record<string, unknown>>
  suggestedRework: Array<{
    sceneNo: number
    step: 'IMAGE' | 'VIDEO' | 'VOICE' | 'TRANSLATE'
  }>
  needsHuman: boolean
}
