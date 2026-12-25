const ALLOWED_TAGS = new Set([
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'ins',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'a',
  'span',
  'div',
  'sup',
  'sub',
  'kbd',
  'mark',
  'details',
  'summary',
  'img',
])

const FORBIDDEN_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'style',
  'link',
  'meta',
  'base',
  'applet',
  'svg',
  'math',
])

const ALLOWED_ATTRS = new Set([
  'href',
  'title',
  'target',
  'rel',
  'class',
  'id',
  'colspan',
  'rowspan',
  'align',
  'src',
  'alt',
  'width',
  'height',
  'data-rag-cite',
])

const VOID_TAGS = new Set(['br', 'hr', 'img'])

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
}

function isDangerousUri(value: string): boolean {
  const decoded = decodeBasicEntities(value)
  // Strip ASCII control characters and whitespace before inspecting scheme
  // eslint-disable-next-line no-control-regex
  const normalized = decoded.replace(/[\u0000-\u0020\u007F-\u009F\s]+/g, '').toLowerCase()
  if (
    normalized.startsWith('javascript:') ||
    normalized.startsWith('vbscript:') ||
    normalized.startsWith('data:text/html') ||
    normalized.startsWith('data:image/svg+xml') ||
    normalized.startsWith('data:application/')
  ) {
    return true
  }
  return false
}

function escapeAttrValue(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function sanitizeDomTree(node: Node, doc: Document): void {
  const children = Array.from(node.childNodes)
  for (const child of children) {
    if (child.nodeType === 1) {
      // Element node
      const el = child as Element
      const tagName = el.tagName.toLowerCase()

      if (FORBIDDEN_TAGS.has(tagName)) {
        node.removeChild(el)
        continue
      }

      if (!ALLOWED_TAGS.has(tagName)) {
        sanitizeDomTree(el, doc)
        while (el.firstChild) {
          node.insertBefore(el.firstChild, el)
        }
        node.removeChild(el)
        continue
      }

      const attrs = Array.from(el.attributes)
      for (const attr of attrs) {
        const attrName = attr.name.toLowerCase()
        if (
          attrName.startsWith('on') ||
          attrName === 'style' ||
          attrName === 'srcdoc' ||
          attrName === 'formaction' ||
          !ALLOWED_ATTRS.has(attrName)
        ) {
          el.removeAttribute(attr.name)
          continue
        }

        if ((attrName === 'href' || attrName === 'src') && isDangerousUri(attr.value)) {
          el.removeAttribute(attr.name)
        }
      }

      if (tagName === 'a' && el.getAttribute('target') === '_blank') {
        el.setAttribute('rel', 'noopener noreferrer')
      }

      sanitizeDomTree(el, doc)
    } else if (child.nodeType === 8) {
      // Remove HTML comments
      node.removeChild(child)
    }
  }
}

/**
 * Node 兜底 HTML 消毒解析器（无 DOMParser 时用于服务端/单元测试环境）
 */
function sanitizeHtmlFallback(dirty: string): string {
  // 1. 移除注释
  let cleaned = dirty.replace(/<!--[\s\S]*?-->/g, '')

  // 2. 移除成对禁用标签及其子树（循环处理以覆盖嵌套场景）
  const forbiddenList = Array.from(FORBIDDEN_TAGS).join('|')
  const pairedForbiddenRe = new RegExp(
    `<(${forbiddenList})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1\\s*>`,
    'gi',
  )
  let prev: string
  do {
    prev = cleaned
    cleaned = cleaned.replace(pairedForbiddenRe, '')
  } while (cleaned !== prev)

  // 移除自闭合或未闭合禁用标签
  const singleForbiddenRe = new RegExp(`<\\/?(${forbiddenList})(?:\\s[^>]*)?>`, 'gi')
  cleaned = cleaned.replace(singleForbiddenRe, '')

  // 3. 逐标签过滤白名单标签与安全属性
  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

  return cleaned.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g, (_full, slash: string, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase()
    if (!ALLOWED_TAGS.has(tag)) {
      return ''
    }
    if (slash) {
      return VOID_TAGS.has(tag) ? '' : `</${tag}>`
    }

    const keptAttrs: string[] = []
    let hasBlankTarget = false
    let hasRel = false
    let match: RegExpExecArray | null
    attrRe.lastIndex = 0
    while ((match = attrRe.exec(rawAttrs)) !== null) {
      const attrName = match[1].toLowerCase()
      const attrVal = match[2] ?? match[3] ?? match[4] ?? ''

      if (
        attrName.startsWith('on') ||
        attrName === 'style' ||
        attrName === 'srcdoc' ||
        attrName === 'formaction' ||
        !ALLOWED_ATTRS.has(attrName)
      ) {
        continue
      }

      if ((attrName === 'href' || attrName === 'src') && isDangerousUri(attrVal)) {
        continue
      }

      if (attrName === 'target' && attrVal === '_blank') {
        hasBlankTarget = true
      }
      if (attrName === 'rel') {
        hasRel = true
      }

      keptAttrs.push(`${attrName}="${escapeAttrValue(decodeBasicEntities(attrVal))}"`)
    }

    if (tag === 'a' && hasBlankTarget && !hasRel) {
      keptAttrs.push('rel="noopener noreferrer"')
    }

    const attrStr = keptAttrs.length > 0 ? ' ' + keptAttrs.join(' ') : ''
    return `<${tag}${attrStr}>`
  })
}

/**
 * 对 Markdown 转换后的 HTML 进行 XSS 安全消毒
 */
export function sanitizeHtml(dirty: string): string {
  if (!dirty) return ''

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser()
    const doc = parser.parseFromString(dirty, 'text/html')
    sanitizeDomTree(doc.body, doc)
    return doc.body.innerHTML
  }

  return sanitizeHtmlFallback(dirty)
}
