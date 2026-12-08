import sharp from 'sharp'

export interface ImageQuality {
  blank: boolean
  maxChannelDeviation: number
  meanBrightness: number
}

export async function analyzeImageQuality(bytes: Buffer): Promise<ImageQuality> {
  const stats = await sharp(bytes, { animated: false })
    .rotate()
    .resize({
      width: 64,
      height: 64,
      fit: 'inside',
      withoutEnlargement: true
    })
    .stats()
  const channels = stats.channels.slice(0, 3)
  const maxChannelDeviation = Math.max(
    0,
    ...channels.map((channel) => channel.stdev)
  )
  const meanBrightness =
    channels.reduce((sum, channel) => sum + channel.mean, 0) /
    Math.max(1, channels.length)
  return {
    blank: maxChannelDeviation < 3,
    maxChannelDeviation,
    meanBrightness
  }
}
