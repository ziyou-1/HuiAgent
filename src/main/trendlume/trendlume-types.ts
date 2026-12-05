import type { TrendlumeSettings } from '@shared/contracts'

export type TrendlumeMode = 'knowledge' | 'commerce' | 'drama'

export interface TrendlumeVoice {
  id: string
  name: string
  gender: string
  language: string
  locale: string
}

export interface TrendlumeProvider {
  id: string
  provider_type: string
  provider_name: string
  display_name: string
  enabled: boolean
  is_default: boolean
  config: Record<string, unknown>
}

export interface TrendlumeWorkflow {
  id: string
  name: string
  type: string
  subfolder?: string
  file_name?: string
}

export interface TrendlumeProject {
  id: string
  name: string
  description: string
  mode: TrendlumeMode | string
  status: string
  aspect_ratio: string
  default_production_settings: Record<string, unknown>
  profile: Record<string, unknown>
  created_at: string
  updated_at: string
  tasks?: TrendlumeTask[]
}

export interface TrendlumeScene {
  id: string
  task_id: string
  sequence_index: number
  narration_text: string
  visual_prompt: string
  duration_seconds: number
  source_refs: string[]
  claim_refs: string[]
  media_asset_id?: string | null
  audio_asset_id?: string | null
  rendered_segment_asset_id?: string | null
  [key: string]: unknown
}

export interface TrendlumeTask {
  id: string
  project_id: string
  title: string
  description: string
  editorial_status: string
  production_status: string
  generation_settings: Record<string, unknown>
  publishing_settings: Record<string, unknown>
  detail: Record<string, unknown>
  created_at: string
  updated_at: string
  latest_job?: TrendlumeJob | null
  scenes?: TrendlumeScene[]
}

export interface TrendlumeArtifact {
  id: string
  job_id: string
  task_id: string
  step_run_id: string
  asset_id?: string | null
  kind: string
  relative_path: string
  size_bytes: number
  sha256: string
  media_info?: Record<string, unknown> | null
  source: string
  created_at: string
}

export interface TrendlumeJob {
  id: string
  task_id: string
  job_type: string
  status: string
  current_stage: string
  progress: number
  result?: Record<string, unknown> | null
  error_message?: string | null
  checkpoint?: Record<string, unknown>
  stages?: Array<Record<string, unknown>>
  artifacts?: TrendlumeArtifact[]
  created_at: string
  updated_at: string
}

export interface TrendlumeReadinessCheck {
  key: string
  label: string
  status: 'pass' | 'error' | string
  message: string
}

export interface TrendlumeReadiness {
  task_id: string
  mode: TrendlumeMode | string
  ready: boolean
  checks: TrendlumeReadinessCheck[]
}

export interface TrendlumeHealth {
  app?: string
  version?: string
  status?: string
  [key: string]: unknown
}

export interface TrendlumeProductAsset {
  id: string
  asset_id?: string | null
  asset_type: string
  role: string
  alt_text?: string
}

export interface TrendlumeProduct {
  id: string
  title: string
  brand: string
  description: string
  price: string
  currency: string
  specifications: Record<string, unknown>
  source_url?: string | null
  truth_sheet: {
    facts?: Array<Record<string, unknown>>
    selling_points?: Array<Record<string, unknown>>
    numerical_claims?: Array<Record<string, unknown>>
    unresolved_fields?: string[]
    [key: string]: unknown
  }
  status: string
  assets?: TrendlumeProductAsset[]
  [key: string]: unknown
}

export interface TrendlumeProductDraft {
  title: string
  brand?: string
  description?: string
  price?: string
  currency?: string
  sourceUrl?: string
  sellingPoints?: string[]
}

export interface CreateTrendlumeVideoInput {
  mode: TrendlumeMode
  title: string
  description?: string
  topic: string
  aspectRatio?: string
  contentMode?: string
  stylePreset?: string
  promptPrefix?: string
  recipeId?: string
  audience?: string
  genre?: string
  seriesTitle?: string
  creativeAngle?: string
  episodeNumber?: number
  product?: TrendlumeProductDraft
  llmProviderId?: string
  searchProviderId?: string
  ttsProviderId?: string
  imageProviderId?: string
  videoProviderId?: string
  materialProviderId?: string
  imageWorkflowId?: string
  videoWorkflowId?: string
  voiceId?: string
  speed?: number
  subtitleHighlightColor?: string
  subtitleHighlightKeywords?: string[]
}

export interface TrendlumeVideoSetup {
  project: TrendlumeProject
  task: TrendlumeTask
  readiness: TrendlumeReadiness
  recipes: Array<Record<string, unknown>>
}

export interface TrendlumeSettingsInput {
  settings: TrendlumeSettings
}

export const DEFAULT_RECIPES: Record<TrendlumeMode, string> = {
  knowledge: 'knowledge_quick',
  commerce: 'commerce_product_showcase',
  drama: 'drama_animatic'
}
