export const VIDEO_ARTIFACT_SCHEME = 'hui-video'

export interface VideoArtifactLocation {
  jobId: string
  variant: string
}

export function videoArtifactUrl(
  jobId: string,
  variant = 'final'
): string {
  const safeJobId = jobId.trim()
  if (!safeJobId) throw new Error('视频任务 ID 不能为空')
  const safeVariant = variant.trim() || 'final'
  return `${VIDEO_ARTIFACT_SCHEME}://artifact/${encodeURIComponent(
    safeJobId
  )}/${encodeURIComponent(safeVariant)}`
}

export function parseVideoArtifactUrl(
  value: string
): VideoArtifactLocation | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (
    url.protocol !== `${VIDEO_ARTIFACT_SCHEME}:` ||
    url.hostname !== 'artifact'
  ) {
    return null
  }
  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length !== 2) return null
  try {
    const jobId = decodeURIComponent(segments[0]!).trim()
    const variant = decodeURIComponent(segments[1]!).trim()
    if (!jobId || !variant) return null
    return { jobId, variant }
  } catch {
    return null
  }
}
