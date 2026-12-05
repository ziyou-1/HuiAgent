import { execFile } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { checkArtifactTechnical } from '../../src/main/trendlume/trendlume-quality'

const run = promisify(execFile)
const directories: string[] = []

afterEach(async () => {
  while (directories.length > 0) {
    await rm(directories.pop()!, { recursive: true, force: true })
  }
})

describe('Trendlume technical checks', () => {
  it('probes a real video and extracts three keyframes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'huiagent-quality-'))
    directories.push(directory)
    const filePath = join(directory, 'sample.mp4')
    await run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=180x320:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      filePath
    ])
    const info = await stat(filePath)
    const result = await checkArtifactTechnical({
      filePath,
      expectedAspectRatio: '9:16',
      artifact: {
        id: 'artifact-1',
        job_id: 'job-1',
        task_id: 'task-1',
        step_run_id: 'step-1',
        kind: 'final_video',
        relative_path: 'sample.mp4',
        size_bytes: info.size,
        sha256: '',
        source: 'rendered',
        created_at: ''
      }
    })

    expect(result.status).toBe('passed')
    expect(result.probe).toMatchObject({
      width: 180,
      height: 320,
      hasVideo: true,
      hasAudio: true
    })
    expect(result.frameCount).toBe(3)
    expect(result.attachments).toHaveLength(3)
  }, 30_000)

  it('fails when the actual aspect ratio does not match the project', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'huiagent-quality-'))
    directories.push(directory)
    const filePath = join(directory, 'sample.mp4')
    await run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=160x90:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      filePath
    ])
    const info = await stat(filePath)
    const result = await checkArtifactTechnical({
      filePath,
      expectedAspectRatio: '9:16',
      artifact: {
        id: 'artifact-1',
        job_id: 'job-1',
        task_id: 'task-1',
        step_run_id: 'step-1',
        kind: 'final_video',
        relative_path: 'sample.mp4',
        size_bytes: info.size,
        sha256: '',
        source: 'rendered',
        created_at: ''
      }
    })

    expect(result.status).toBe('failed')
    expect(result.checks.find((check) => check.key === 'aspect-ratio')).toMatchObject({
      status: 'fail'
    })
  }, 30_000)

  it('fails when the audio track is silent', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'huiagent-quality-'))
    directories.push(directory)
    const filePath = join(directory, 'silent.mp4')
    await run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=180x320:d=1',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=mono',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      filePath
    ])
    const info = await stat(filePath)
    const result = await checkArtifactTechnical({
      filePath,
      expectedAspectRatio: '9:16',
      artifact: {
        id: 'artifact-1',
        job_id: 'job-1',
        task_id: 'task-1',
        step_run_id: 'step-1',
        kind: 'final_video',
        relative_path: 'silent.mp4',
        size_bytes: info.size,
        sha256: '',
        source: 'rendered',
        created_at: ''
      }
    })

    expect(result.status).toBe('failed')
    expect(
      result.checks.find((check) => check.key === 'audio-signal')
    ).toMatchObject({
      status: 'fail',
      message: expect.stringContaining('静音')
    })
  }, 30_000)
})
