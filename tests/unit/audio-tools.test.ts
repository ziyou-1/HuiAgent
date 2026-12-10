import { describe, expect, it } from 'vitest'
import { getAudioTools } from '../../src/main/tools/audio-tools'

function tools(
  resolveAttachment: Parameters<typeof getAudioTools>[0]['resolveAttachment']
) {
  return getAudioTools({
    workspacePath: null,
    permissionMode: 'ask',
    resolveAttachment
  })
}

describe('audio_analyze tool', () => {
  it('is registered as a local read-only tool with attachment input', () => {
    const spec = tools(async () => {
      throw new Error('unused')
    }).find((item) => item.name === 'audio_analyze')
    expect(spec).toMatchObject({
      source: 'local',
      risk: 'read',
      approval: 'dynamic'
    })
    expect(spec?.inputSchema).toMatchObject({
      type: 'object',
      properties: expect.objectContaining({
        attachmentId: expect.any(Object),
        isolateVocals: expect.any(Object)
      })
    })
  })

  it('rejects a resolved attachment that is not audio', async () => {
    const spec = tools(async () => ({
      path: 'voice.png',
      sessionId: 'session',
      attachment: {
        id: 'attachment',
        name: 'voice.png',
        mimeType: 'image/png',
        size: 3,
        kind: 'image',
        storageKey: 'session/attachment/voice.png'
      }
    })).find((item) => item.name === 'audio_analyze')!
    await expect(
      spec.execute({ attachmentId: 'attachment' })
    ).rejects.toThrow(/不是音频/)
  })

  it('surfaces a clear error when no audio attachment exists', async () => {
    const spec = tools(async () => {
      throw new Error('当前会话及父会话中没有音频附件')
    }).find((item) => item.name === 'audio_analyze')!
    await expect(spec.execute({})).rejects.toThrow(/没有音频附件/)
  })

  it('rejects ambiguous attachment and path input', async () => {
    const spec = tools(async () => {
      throw new Error('unused')
    }).find((item) => item.name === 'audio_analyze')!
    await expect(
      spec.execute({ attachmentId: 'attachment', path: 'voice.mp3' })
    ).rejects.toThrow(/只能填写一个/)
  })
})
