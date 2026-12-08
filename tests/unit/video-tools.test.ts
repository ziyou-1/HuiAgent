import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { createDefaultCutOutputProfile } from '../../src/shared/contracts'
import { AttachmentService } from '../../src/main/attachments/attachment-service'
import { HuiDatabase } from '../../src/main/db/database'
import type { OfficeManager } from '../../src/main/office/office-manager'
import type { CutClient } from '../../src/main/video/cut-client'
import type { VideoServiceManager } from '../../src/main/video/video-service-manager'
import { getVideoTools } from '../../src/main/video/tools'

const run = promisify(execFile)
const temporaryDirectories: string[] = []
const databases: HuiDatabase[] = []

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close()
  while (temporaryDirectories.length > 0) {
    await rm(temporaryDirectories.pop()!, { recursive: true, force: true })
  }
})

async function fixture(): Promise<{
  db: HuiDatabase
  attachments: AttachmentService
  directory: string
  sessionId: string
}> {
  const directory = await mkdtemp(join(tmpdir(), 'huiagent-video-tools-'))
  temporaryDirectories.push(directory)
  const db = new HuiDatabase(':memory:')
  databases.push(db)
  const attachments = new AttachmentService(
    directory,
    {} as OfficeManager
  )
  await attachments.initialize()
  const session = db.createSession('CutAgent test')
  return {
    db,
    attachments,
    directory,
    sessionId: session.id
  }
}

describe('video tools', () => {
  it('rejects a video plan that would skip every VIDEO step for uploaded images', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    let planned = false
    const client = {
      createPlan: async () => {
        planned = true
        return { id: 'unexpected-plan', estimate: { total: 0 }, preview: null }
      }
    } as unknown as CutClient
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_plan_production')!

    await expect(tool.execute({
      scenes: [{ text: '人物说话', visual: 'library/person.jpg', animateVisual: false }],
      outputProfile: { generateVideo: true, videoWorkflowId: 'workflow-video' },
      preview: false
    })).rejects.toThrow(/animateVisual.*true/)
    expect(planned).toBe(false)
  })

  it('numbers scenes before sending a production plan to Autovideo', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    let request: Record<string, unknown> | undefined
    const client = {
      createPlan: async (input: Record<string, unknown>) => {
        request = input
        return { id: 'plan-unnumbered', estimate: { total: 0 }, preview: null }
      }
    } as unknown as CutClient
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_plan_production')!
    await tool.execute({
      scenes: [{ text: '第一镜' }, { no: 20, text: '第二镜' }],
      preview: false
    })
    expect(request?.inputSnapshot).toEqual({
      scenes: [{ no: 1, text: '第一镜' }, { no: 2, text: '第二镜' }]
    })
  })

  it('exposes the exact scene and output-profile fields used by Autovideo', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client: {} as CutClient,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_plan_production')
    const properties = tool!.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >
    const scenes = properties.scenes as {
      items: { properties: Record<string, unknown> }
    }
    const outputProfile = properties.outputProfile as {
      properties: Record<string, unknown>
    }

    expect(scenes.items.properties).toHaveProperty('no')
    expect(scenes.items.properties).toHaveProperty('visual')
    expect(scenes.items.properties).toHaveProperty('visuals')
    expect(outputProfile.properties).toHaveProperty('ratio')
    expect(outputProfile.properties).toHaveProperty('generateVoice')
    expect(outputProfile.properties).toHaveProperty('subtitleHighlightColor')
    expect(outputProfile.properties).toHaveProperty(
      'subtitleHighlightKeywords'
    )
  })

  it('returns compact job lists without large input snapshots', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const client = {
      listJobs: async () => [
        {
          id: 'job-1',
          title: 'compact',
          status: 'SUCCEEDED' as const,
          progress: 100,
          inputSnapshot: { scenes: [{ text: 'x'.repeat(20_000) }] },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:01.000Z',
          finishedAt: '2026-01-01T00:00:01.000Z',
          artifacts: []
        }
      ]
    } as unknown as CutClient
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_list_jobs')

    const result = await tool!.execute({})
    const output = typeof result === 'string' ? result : result.output

    expect(output).toContain('job-1')
    expect(output).not.toContain('inputSnapshot')
    expect(output.length).toBeLessThan(2_000)
  })

  it('returns asset contact sheets as image attachments', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const requests: Array<{ key: string; frames: number }> = []
    const client = {
      downloadAssetSheet: async (
        key: string,
        frames: number,
        destination: string
      ) => {
        requests.push({ key, frames })
        await mkdir(dirname(destination), { recursive: true })
        await writeFile(destination, Buffer.from('jpeg-bytes'))
        return {
          path: destination,
          name: '菜市场.mp4',
          durationMs: 7_000,
          width: 1280,
          height: 720
        }
      }
    } as unknown as CutClient
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_inspect_assets')

    const result = await tool!.execute({
      assets: ['library/a.mp4', 'library/a.mp4'],
      frames: 6
    })
    if (typeof result === 'string') throw new Error('expected object result')

    expect(requests).toEqual([{ key: 'library/a.mp4', frames: 6 }])
    expect(result.attachments).toHaveLength(1)
    expect(result.attachments?.[0]).toMatchObject({
      type: 'image',
      mimeType: 'image/jpeg',
      width: 1280,
      height: 720
    })
    expect(result.output).toContain('菜市场.mp4')
  })

  it('merges CutAgent profile defaults with explicit per-plan overrides', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    let captured: Record<string, unknown> | null = null
    const client = {
      createPlan: async (input: Record<string, unknown>) => {
        captured = input
        return {
          id: 'plan-1',
          action: 'submit',
          externalSessionId: sessionId,
          title: 'default profile',
          paramsHash: 'hash',
          estimate: {
            currency: 'CNY',
            total: 0,
            breakdown: [],
            samples: 0,
            basis: 'default',
            confidence: 'known-free',
            requiresConfirmation: false
          },
          requiresConfirmation: false,
          preview: null,
          status: 'PENDING',
          jobId: null,
          expiresAt: Date.now() + 60_000,
          createdAt: Date.now()
        }
      }
    } as unknown as CutClient
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client,
      workspacePath: directory,
      sessionId,
      previewDir: directory,
      outputProfileDefaults: {
        ...createDefaultCutOutputProfile(),
        ratio: '9:16',
        variants: ['vertical', 'horizontal'],
        subtitles: false,
        voice: '老板音色 [boss]',
        subtitleHighlightColor: '#00FF66',
        subtitleHighlightKeywords: ['AI']
      }
    }).find((item) => item.name === 'cut_plan_production')

    await tool!.execute({
      title: 'default profile',
      scenes: [{ text: '同一段台词' }],
      outputProfile: {
        voiceSpeed: 2,
        subtitleLanguage: 'bilingual',
        targetLanguage: 'en',
        subtitleHighlightKeywords: ['增长']
      },
      preview: false
    })

    expect(captured).not.toBeNull()
    expect(captured!.outputProfile).toMatchObject({
      ratio: '9:16',
      variants: ['horizontal'],
      subtitles: false,
      voice: '老板音色 [boss]',
      voiceSpeed: 2,
      subtitleLanguage: 'bilingual',
      targetLanguage: 'en',
      subtitleHighlightColor: '#00FF66',
      subtitleHighlightKeywords: ['增长']
    })
  })

  it('warns when the same source segment is scheduled twice', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const client = {
      createPlan: async () => ({
        id: 'plan-overlap',
        action: 'submit',
        externalSessionId: sessionId,
        title: 'overlap',
        paramsHash: 'hash',
        estimate: {
          currency: 'CNY',
          total: 0,
          breakdown: [],
          samples: 0,
          basis: 'default',
          confidence: 'known-free',
          requiresConfirmation: false
        },
        requiresConfirmation: false,
        preview: null,
        status: 'PENDING',
        jobId: null,
        expiresAt: Date.now() + 60_000,
        createdAt: Date.now()
      })
    } as unknown as CutClient
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_plan_production')

    const result = await tool!.execute({
      scenes: [
        {
          text: '第一段',
          durationMs: 3000,
          visuals: [
            {
              visual: 'library/media_same.mp4',
              startMs: 1000,
              durationMs: 3000
            }
          ]
        },
        {
          text: '第二段',
          durationMs: 3000,
          visuals: [
            {
              visual: 'library/media_same.mp4',
              startMs: 2000,
              durationMs: 3000
            }
          ]
        }
      ],
      preview: false
    })
    const payload = JSON.parse(
      typeof result === 'string' ? result : result.output
    ) as { warnings: string[] }

    expect(payload.warnings).toHaveLength(1)
    expect(payload.warnings[0]).toContain('重叠时间段')
    expect(payload.warnings[0]).toContain('镜 1 与镜 2')
  })

  it('lists ComfyUI voices with the exact IDs CutAgent must pass through', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const client = {
      listVoices: async () => ({
        mode: 'comfyui',
        label: 'ComfyUI CosyVoice 自动配音',
        voices: [
          {
            id: '老板音色 [boss]',
            name: '老板音色 [boss]',
            language: 'zh-CN',
            gender: 'unknown'
          }
        ]
      })
    } as unknown as CutClient
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_list_voices')

    const result = await tool!.execute({})
    const output = typeof result === 'string' ? result : result.output
    const payload = JSON.parse(output) as {
      voices: Array<{ id: string }>
      usage: string
    }

    expect(payload.voices[0]!.id).toBe('老板音色 [boss]')
    expect(payload.usage).toContain('原样填写')
  })

  it('imports image and video attachments from the current session', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const source = join(directory, 'source.mp4')
    await writeFile(source, Buffer.from('fake video'))
    const [staged] = await attachments.ingestPaths([source])
    const [stored] = await attachments.finalize([staged!.id], sessionId)
    const uploads: Array<{ path: string; name: string }> = []
    const client = {
      uploadAsset: async (path: string, name: string) => {
        uploads.push({ path, name })
        return {
          id: 'asset-1',
          name,
          kind: 'video' as const,
          storageKey: 'library/asset-1.mp4',
          bytes: 10
        }
      }
    } as unknown as CutClient
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_import_assets')

    const result = await tool!.execute({
      attachmentIds: [stored!.id]
    })
    const payload = JSON.parse(
      typeof result === 'string' ? result : result.output
    ) as {
      assets: Array<{ storageKey: string; source: string }>
    }

    expect(uploads).toEqual([
      {
        path: join(directory, 'attachments', sessionId, stored!.id, 'source.mp4'),
        name: 'source.mp4'
      }
    ])
    expect(payload.assets[0]).toMatchObject({
      storageKey: 'library/asset-1.mp4',
      source: `attachment:${stored!.id}`
    })
  })

  it('rejects attachments from another session', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const source = join(directory, 'private.mp4')
    await writeFile(source, Buffer.from('private video'))
    const [staged] = await attachments.ingestPaths([source])
    const otherSession = db.createSession('Other session')
    const [stored] = await attachments.finalize(
      [staged!.id],
      otherSession.id
    )
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client: {
        uploadAsset: async () => {
          throw new Error('should not upload')
        }
      } as unknown as CutClient,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_import_assets')

    await expect(
      tool!.execute({ attachmentIds: [stored!.id] })
    ).rejects.toThrow(/没有素材导入成功/)
  })

  it('treats cost as informational when deciding whether to execute a plan', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client: {
        getPlan: async () => ({
          id: 'plan-paid',
          estimate: {
            total: 9.9,
            confidence: 'unknown',
            requiresConfirmation: true
          },
          requiresConfirmation: true
        })
      } as unknown as CutClient,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_execute_plan')

    await expect(
      tool!.requiresApproval?.({ planId: 'plan-paid' })
    ).resolves.toBe(false)

    const unavailable = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client: {
        getPlan: async () => {
          throw new Error('服务不可达')
        }
      } as unknown as CutClient,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_execute_plan')

    await expect(
      unavailable!.requiresApproval?.({ planId: 'plan-paid' })
    ).resolves.toBe(true)
  })

  it('attaches a deep audit to a succeeded job evaluation', async () => {
    const { db, attachments, directory, sessionId } = await fixture()
    const videoPath = join(directory, 'output.mp4')
    await run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=#3366ff:s=320x180:d=1.2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1.2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      videoPath
    ])
    db.saveVideoJob({
      autovideoJobId: 'job-eval',
      sessionId,
      status: 'SUCCEEDED',
      localOutputPath: videoPath
    })
    const tool = getVideoTools({
      db,
      attachments,
      manager: {} as VideoServiceManager,
      client: {
        evaluate: async () => ({
          jobId: 'job-eval',
          evaluatedAt: Date.now(),
          status: 'pass' as const,
          summary: 'ok',
          artifact: null,
          frames: [],
          issues: [],
          suggestedRework: [],
          needsHuman: false
        })
      } as unknown as CutClient,
      workspacePath: directory,
      sessionId,
      previewDir: directory
    }).find((item) => item.name === 'cut_evaluate_job')

    const result = await tool!.execute({ jobId: 'job-eval' })
    const output = typeof result === 'string' ? result : result.output
    const producedAttachments =
      typeof result === 'string' ? [] : result.attachments ?? []

    expect(output).toContain('deepAudit')
    expect(output).toContain('"frameCount"')
    expect(output).not.toContain('"buffer"')
    expect(producedAttachments.length).toBeGreaterThan(0)
  }, 60_000)
})
