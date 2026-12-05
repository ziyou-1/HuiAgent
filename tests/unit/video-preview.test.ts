import { describe, expect, it } from 'vitest'
import {
  parseVideoArtifactUrl,
  videoArtifactUrl
} from '@shared/video-preview'

describe('video artifact preview URLs', () => {
  it('round-trips a job and variant through the local media scheme', () => {
    const url = videoArtifactUrl('job_123 abc', 'final render')
    expect(url).toBe(
      'hui-video://artifact/job_123%20abc/final%20render'
    )
    expect(parseVideoArtifactUrl(url)).toEqual({
      jobId: 'job_123 abc',
      variant: 'final render'
    })
  })

  it('defaults an empty variant to final', () => {
    expect(videoArtifactUrl('job-1', '  ')).toBe(
      'hui-video://artifact/job-1/final'
    )
  })

  it('rejects other schemes, hosts and malformed paths', () => {
    expect(parseVideoArtifactUrl('https://artifact/job-1/final')).toBeNull()
    expect(parseVideoArtifactUrl('hui-video://other/job-1/final')).toBeNull()
    expect(parseVideoArtifactUrl('hui-video://artifact/job-1')).toBeNull()
    expect(
      parseVideoArtifactUrl('hui-video://artifact/job-1/final/extra')
    ).toBeNull()
  })
})
