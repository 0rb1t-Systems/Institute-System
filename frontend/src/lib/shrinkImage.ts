/** Largest original photo we accept before shrinking it in the browser. */
export const MAX_PHOTO_INPUT_BYTES = 15 * 1024 * 1024

/**
 * Downscale a photo so phone-camera pictures fit the 2MB avatar bucket.
 * Small files are returned untouched. GIFs are left alone (animation).
 */
export async function shrinkImage(file: File, maxSide = 1024, maxBytes = 2 * 1024 * 1024): Promise<File> {
  if (file.size <= maxBytes || file.type === 'image/gif') return file

  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')!
  // JPEG has no transparency
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  if (!blob) throw new Error('UPLOAD_FAILED')
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' })
}
