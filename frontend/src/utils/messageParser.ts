export interface MessageSegment {
  id: string
  type: 'markdown' | 'artifact' | 'ask_user' | 'custom_tool'
  text: string
  lang?: string
  toolName?: string
  mode?: 'card' | 'page'
  editableCode?: boolean
  isStreaming?: boolean
  codeStartOffset?: number
  codeEndOffset?: number
}

const READONLY_FENCE_LANGS = new Set([
  '',
  'text',
  'txt',
  'plain',
  'plaintext',
  'output',
  'log',
  'logs',
  'console',
  'ascii',
  'tree',
  'markdown',
  'md',
  'diff',
  'csv',
  'tsv',
  'mermaid',
])

const KNOWN_CODE_LANGS = new Set([
  'html',
  'htm',
  'svg',
  'css',
  'scss',
  'less',
  'js',
  'javascript',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'typescript',
  'tsx',
  'vue',
  'cpp',
  'c++',
  'cc',
  'cxx',
  'c',
  'h',
  'hpp',
  'python',
  'py',
  'java',
  'go',
  'rust',
  'rs',
  'sql',
  'json',
  'yaml',
  'yml',
  'xml',
  'sh',
  'bash',
  'zsh',
  'powershell',
  'ps1',
  'php',
  'rb',
  'ruby',
  'swift',
  'kotlin',
  'kt',
  'csharp',
  'cs',
])

const MAX_SEGMENT_CACHE_ENTRIES = 200
const segmentCache = new Map<string, { content: string; segments: MessageSegment[] }>()

function resolveFenceLangAndMode(
  rawTag: string,
  code: string,
): { lang: string; mode: 'card' | 'page'; editableCode: boolean } {
  const normalized = (rawTag || '').trim().toLowerCase()
  if (normalized === 'html:page' || normalized === 'page') {
    return { lang: 'html', mode: 'page', editableCode: true }
  }
  if (normalized === 'html:card' || normalized === 'card' || normalized === 'ui-card') {
    return { lang: 'html', mode: 'card', editableCode: true }
  }
  const parts = normalized.split(':')
  const baseLang = (parts[0] || '').trim()
  const directive = (parts[1] || '').trim()

  if (directive === 'text' || directive === 'readonly' || directive === 'plain') {
    return { lang: baseLang || 'text', mode: 'card', editableCode: false }
  }
  if (directive === 'code') {
    return { lang: baseLang || 'text', mode: 'card', editableCode: true }
  }
  if (READONLY_FENCE_LANGS.has(baseLang)) {
    return { lang: baseLang || 'text', mode: 'card', editableCode: false }
  }
  if (baseLang === 'html' || baseLang === 'htm' || baseLang === 'svg') {
    const looksLikeFullPage = /<aside[\s>]/i.test(code) && /<nav[\s>]/i.test(code)
    return { lang: baseLang, mode: looksLikeFullPage ? 'page' : 'card', editableCode: true }
  }
  return {
    lang: baseLang || 'text',
    mode: 'card',
    editableCode: KNOWN_CODE_LANGS.has(baseLang),
  }
}

function isAskUserFence(rawTag: string): boolean {
  const normalized = (rawTag || '').trim().toLowerCase()
  return normalized === 'tool:ask_user' || normalized === 'ask_user'
}

function extractCustomToolName(rawTag: string): string | null {
  const normalized = (rawTag || '').trim()
  const lower = normalized.toLowerCase()
  if (lower.startsWith('tool:') && !isAskUserFence(lower)) {
    const name = normalized.slice(5).trim()
    return name || null
  }
  return null
}

/**
 * 解析消息文本为有序分段（支持嵌套围栏代码块，例如 ```markdown 内嵌套 ```bash）：
 * 1. 已闭合代码块 (```lang\n...```) 解析为已完成 artifact / ask_user (isStreaming: false)
 * 2. 流式未闭合代码块 (```lang\n...) 解析为生成中分段 (isStreaming: true)
 */
export function parseMessageSegments(content: string): MessageSegment[] {
  if (!content) return []

  const segments: MessageSegment[] = []
  const lines = content.split('\n')

  let mdLines: string[] = []
  let mdStartOffset = 0
  let offset = 0

  let inOuterFence = false
  let outerBacktickCount = 3
  let outerRawTag = ''
  let outerStartOffset = 0
  let outerCodeStartOffset = 0
  let outerLines: string[] = []
  let inNestedMarkdownFence = false
  let nestedBacktickCount = 3

  const flushMarkdown = () => {
    const text = mdLines.join('\n').trim()
    if (text) {
      segments.push({
        id: `md-${mdStartOffset}`,
        type: 'markdown',
        text,
      })
    }
    mdLines = []
  }

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]
    const trimmedLine = rawLine.replace(/\r$/, '')
    const fenceOpenMatch = trimmedLine.match(/^\s*(`{3,})([a-zA-Z0-9_:-]*)\s*$/)
    const fenceCloseMatch = trimmedLine.match(/^\s*(`{3,})\s*$/)

    if (!inOuterFence) {
      if (fenceOpenMatch && fenceOpenMatch[1].length >= 3) {
        flushMarkdown()
        inOuterFence = true
        outerBacktickCount = fenceOpenMatch[1].length
        outerRawTag = fenceOpenMatch[2] || ''
        outerStartOffset = offset
        outerCodeStartOffset = offset + rawLine.length + (i < lines.length - 1 ? 1 : 0)
        outerLines = []
        inNestedMarkdownFence = false
      } else {
        if (mdLines.length === 0) {
          mdStartOffset = offset
        }
        mdLines.push(rawLine)
      }
    } else {
      const normalizedOuter = outerRawTag.trim().toLowerCase()
      const isOuterMarkdown =
        normalizedOuter === 'markdown' || normalizedOuter === 'md'

      if (isOuterMarkdown) {
        if (!inNestedMarkdownFence && fenceOpenMatch && fenceOpenMatch[2]) {
          inNestedMarkdownFence = true
          nestedBacktickCount = fenceOpenMatch[1].length
          outerLines.push(rawLine)
          offset += rawLine.length + (i < lines.length - 1 ? 1 : 0)
          continue
        }
        if (
          inNestedMarkdownFence &&
          fenceCloseMatch &&
          fenceCloseMatch[1].length >= nestedBacktickCount
        ) {
          inNestedMarkdownFence = false
          outerLines.push(rawLine)
          offset += rawLine.length + (i < lines.length - 1 ? 1 : 0)
          continue
        }
      }

      if (fenceCloseMatch && fenceCloseMatch[1].length >= outerBacktickCount) {
        const code = outerLines.join('\n') + (outerLines.length > 0 ? '\n' : '')
        const customToolName = extractCustomToolName(outerRawTag)
        if (isAskUserFence(outerRawTag)) {
          segments.push({
            id: `ask-${outerStartOffset}`,
            type: 'ask_user',
            text: code,
            lang: 'json',
            isStreaming: false,
          })
        } else if (customToolName) {
          segments.push({
            id: `tool-${outerStartOffset}`,
            type: 'custom_tool',
            toolName: customToolName,
            text: code,
            lang: 'json',
            isStreaming: false,
          })
        } else {
          const { lang, mode, editableCode } = resolveFenceLangAndMode(outerRawTag, code)
          segments.push({
            id: `art-${outerStartOffset}`,
            type: 'artifact',
            text: code,
            lang,
            mode,
            editableCode,
            isStreaming: false,
            codeStartOffset: outerCodeStartOffset,
            codeEndOffset: offset,
          })
        }
        inOuterFence = false
        outerLines = []
        inNestedMarkdownFence = false
        mdStartOffset = offset + rawLine.length + (i < lines.length - 1 ? 1 : 0)
      } else {
        outerLines.push(rawLine)
      }
    }

    offset += rawLine.length + (i < lines.length - 1 ? 1 : 0)
  }

  if (inOuterFence) {
    const openCode = outerLines.join('\n')
    const customToolName = extractCustomToolName(outerRawTag)
    if (isAskUserFence(outerRawTag)) {
      segments.push({
        id: `ask-${outerStartOffset}`,
        type: 'ask_user',
        text: openCode,
        lang: 'json',
        isStreaming: true,
      })
    } else if (customToolName) {
      segments.push({
        id: `tool-${outerStartOffset}`,
        type: 'custom_tool',
        toolName: customToolName,
        text: openCode,
        lang: 'json',
        isStreaming: true,
      })
    } else {
      const { lang, mode, editableCode } = resolveFenceLangAndMode(outerRawTag, openCode)
      segments.push({
        id: `art-${outerStartOffset}`,
        type: 'artifact',
        text: openCode,
        lang,
        mode,
        editableCode,
        isStreaming: true,
      })
    }
  } else {
    flushMarkdown()
  }

  return segments.length > 0 ? segments : [{ id: 'md-0', type: 'markdown', text: content }]
}

/**
 * 带记忆化缓存的消息分段解析，避免 Vue 渲染周期重复执行全量正则匹配
 */
export function getCachedMessageSegments(cacheKey: string, content: string): MessageSegment[] {
  if (!content) return []

  const key = cacheKey || '__default__'
  const hit = segmentCache.get(key)
  if (hit && hit.content === content) {
    return hit.segments
  }

  const segments = parseMessageSegments(content)
  if (segmentCache.size >= MAX_SEGMENT_CACHE_ENTRIES) {
    const oldestKey = segmentCache.keys().next().value
    if (oldestKey !== undefined) {
      segmentCache.delete(oldestKey)
    }
  }
  segmentCache.set(key, { content, segments })
  return segments
}

export function clearMessageSegmentCache(): void {
  segmentCache.clear()
}

/**
 * 精准替换消息原文中指定围栏代码块的正文内容，保留围栏语法与周边 Markdown 文本。
 */
export function replaceArtifactCodeAtOffset(
  rawContent: string,
  segment: MessageSegment,
  newCode: string,
): string {
  if (!rawContent || !segment || segment.type !== 'artifact') {
    return rawContent
  }
  const normalizedNew = newCode.replace(/\r\n/g, '\n')
  const start = segment.codeStartOffset
  const end = segment.codeEndOffset
  if (typeof start === 'number' && typeof end === 'number' && start >= 0 && end >= start && end <= rawContent.length) {
    // 若原始代码体为空（end === start）或包含换行，确保闭合围栏单独成行
    const replacement =
      normalizedNew.length === 0 || normalizedNew.endsWith('\n')
        ? normalizedNew
        : `${normalizedNew}\n`
    return `${rawContent.slice(0, start)}${replacement}${rawContent.slice(end)}`
  }
  // 兜底：当调用方未携带偏移时，尝试按原文唯一片段替换
  if (segment.text && rawContent.includes(segment.text)) {
    const replacement =
      segment.text.endsWith('\n') && !normalizedNew.endsWith('\n')
        ? `${normalizedNew}\n`
        : normalizedNew
    return rawContent.replace(segment.text, replacement)
  }
  return rawContent
}
