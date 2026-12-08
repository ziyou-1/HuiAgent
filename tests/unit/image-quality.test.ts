import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { analyzeImageQuality } from '../../src/main/images/image-quality'

describe('image quality analysis', () => {
  it('flags a nearly black crop as blank', async () => {
    const bytes = await sharp({
      create: {
        width: 128,
        height: 32,
        channels: 3,
        background: { r: 0, g: 0, b: 0 }
      }
    })
      .png()
      .toBuffer()

    const quality = await analyzeImageQuality(bytes)
    expect(quality.blank).toBe(true)
    expect(quality.meanBrightness).toBeLessThan(2)
  })

  it('does not flag an image with visible variation as blank', async () => {
    const width = 64
    const height = 64
    const pixels = Buffer.alloc(width * height * 3)
    for (let index = 0; index < width * height; index += 1) {
      const value = index % 255
      pixels[index * 3] = value
      pixels[index * 3 + 1] = (value * 2) % 255
      pixels[index * 3 + 2] = (value * 3) % 255
    }
    const bytes = await sharp(pixels, {
      raw: { width, height, channels: 3 }
    })
      .png()
      .toBuffer()

    const quality = await analyzeImageQuality(bytes)
    expect(quality.blank).toBe(false)
  })
})
