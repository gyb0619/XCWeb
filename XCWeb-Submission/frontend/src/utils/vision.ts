import type {
  Attachment,
  ChatMessageContent,
  ContentBlock,
  ImageDetailLevel,
} from '@/types/api'

/** DeepSeek 官方图像理解文档支持的格式（按文件魔数判断，禁止 SVG 防 XSS） */
export const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
])

export const MAX_IMAGES_PER_MESSAGE = 6
/** 单张原始图片上限 8 MiB（转 base64 约 10.7 MiB，留足 16 MiB 网关缓冲余量） */
export const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024
/** 单次请求携带的所有内联图片原始总字节上限 10 MiB */
export const MAX_TOTAL_IMAGES_BYTES = 10 * 1024 * 1024

export const IMAGE_DETAIL_OPTIONS: Array<{ value: ImageDetailLevel; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'low', label: '省流' },
  { value: 'high', label: '高清' },
  { value: 'original', label: '原图' },
]

/**
 * 基于真实文件魔数识别图片 MIME 类型（对齐 DeepSeek 官方文档：按实际内容判断格式）。
 */
export function detectImageMimeFromBytes(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length < 12) return null

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  // WebP: RIFF????WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }

  return null
}

export function isAllowedImageDataUrl(url: string | undefined | null): boolean {
  if (!url) return false
  const lower = url.trim().toLowerCase()
  return (
    lower.startsWith('data:image/jpeg;base64,') ||
    lower.startsWith('data:image/jpg;base64,') ||
    lower.startsWith('data:image/png;base64,') ||
    lower.startsWith('data:image/gif;base64,') ||
    lower.startsWith('data:image/webp;base64,')
  )
}

/**
 * 估算单张图片消耗 Token（DeepSeek 官方文档上限为 1024 tokens/图）。
 */
export function estimateImageTokens(detail?: ImageDetailLevel): number {
  switch (detail) {
    case 'low':
      return 384
    case 'high':
    case 'original':
      return 1024
    default:
      return 512
  }
}

export function extractMessageText(content: ChatMessageContent | undefined | null): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  return content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

export function countContentImages(content: ChatMessageContent | undefined | null): number {
  if (!content || typeof content === 'string') return 0
  return content.filter((b) => b.type === 'image_url' || b.type === 'file').length
}

/**
 * 构建符合 DeepSeek / OpenAI 图像理解规范的消息 content。
 * 无图片时返回纯字符串，保证纯文本历史模型完全兼容。
 */
export function buildMultimodalContent(
  text: string,
  images: Attachment[],
): ChatMessageContent {
  const validImages = images.filter(
    (img) => img.isImage && isAllowedImageDataUrl(img.dataUrl),
  )
  if (validImages.length === 0) {
    return text
  }

  const blocks: ContentBlock[] = []
  if (text.trim().length > 0) {
    blocks.push({ type: 'text', text })
  }
  for (const img of validImages) {
    const url = img.dataUrl!.trim()
    const detail = img.detail && img.detail !== 'auto' ? img.detail : undefined
    blocks.push({
      type: 'image_url',
      image_url: detail ? { url, detail } : { url },
    })
  }
  return blocks
}

export function isLikelyImageFile(file: File): boolean {
  if (file.type && ALLOWED_IMAGE_MIMES.has(file.type.toLowerCase())) {
    return true
  }
  return /\.(jpe?g|png|gif|webp)$/i.test(file.name)
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

function readImageDimensions(dataUrl: string): Promise<{ width: number; height: number } | null> {
  if (typeof Image === 'undefined') {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 })
    }
    img.onerror = () => resolve(null)
    img.src = dataUrl
  })
}

export interface ImageValidationResult {
  ok: boolean
  attachment?: Attachment
  error?: string
}

/**
 * 校验并编码用户选择的图片文件（真实魔数检测 + 体积检查 + 尺寸读取）。
 */
export async function validateAndEncodeImageFile(file: File): Promise<ImageValidationResult> {
  if (file.size <= 0) {
    return { ok: false, error: `「${file.name}」为空文件` }
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    const mb = (file.size / 1024 / 1024).toFixed(1)
    return { ok: false, error: `「${file.name}」体积 ${mb}MB，超过单张 8MB 限制` }
  }

  let buffer: ArrayBuffer
  try {
    buffer = await file.arrayBuffer()
  } catch {
    return { ok: false, error: `读取图片「${file.name}」失败` }
  }

  const detectedMime = detectImageMimeFromBytes(new Uint8Array(buffer))
  if (!detectedMime || !ALLOWED_IMAGE_MIMES.has(detectedMime)) {
    return {
      ok: false,
      error: `「${file.name}」不是受支持的图片格式（仅支持 JPEG、PNG、GIF、WebP）`,
    }
  }

  const base64 = arrayBufferToBase64(buffer)
  const dataUrl = `data:${detectedMime};base64,${base64}`
  const dims = await readImageDimensions(dataUrl)

  const attachment: Attachment = {
    id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name: file.name || `image.${detectedMime.split('/')[1] || 'png'}`,
    size: file.size,
    type: detectedMime,
    isImage: true,
    dataUrl,
    detail: 'auto',
    width: dims?.width || undefined,
    height: dims?.height || undefined,
  }
  return { ok: true, attachment }
}
