import type {
  StudioStyleOverrideRule,
  StudioVirtualFile,
  UiPatchBundle,
  UiPatchOperation,
} from '../types/uiStudio.ts'
import { normalizeStudioPath } from './uiStudioTemplates.ts'

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const SKIP_NODE_ID_TAGS = new Set([
  'html',
  'head',
  'title',
  'meta',
  'link',
  'style',
  'script',
  'noscript',
  'template',
])

function decodeHtmlEntitiesForSecurity(input: string): string {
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
}

function containsDangerousHtmlPayload(html: string): string | null {
  const decoded = decodeHtmlEntitiesForSecurity(html)
  // eslint-disable-next-line no-control-regex
  const compact = decoded.replace(/[\u0000-\u0020\u007F-\u009F\s]+/g, '').toLowerCase()

  if (/<script[\s>/]/i.test(html) || /<\/script/i.test(html) || compact.includes('<script')) {
    return '禁止在 replace_fragment 中注入 <script> 标签'
  }
  if (/<iframe[\s>/]/i.test(html) || /<object[\s>/]/i.test(html) || /<embed[\s>/]/i.test(html)) {
    return '禁止在 replace_fragment 中注入 iframe/object/embed 标签'
  }
  if (/\bon[a-z]{2,}\s*=/i.test(decoded)) {
    return '禁止在 replace_fragment 中注入 on*= 内联事件属性'
  }
  if (
    compact.includes('javascript:') ||
    compact.includes('vbscript:') ||
    compact.includes('data:text/html') ||
    compact.includes('data:image/svg+xml')
  ) {
    return '禁止在 replace_fragment 中使用危险伪协议'
  }
  return null
}

function isDangerousAttribute(attr: string, value: string | null): string | null {
  const lowerAttr = attr.trim().toLowerCase()
  if (!lowerAttr || !/^[a-z_:][a-z0-9_.:-]*$/i.test(lowerAttr)) {
    return `非法的属性名：${attr}`
  }
  if (lowerAttr.startsWith('on')) {
    return `禁止修改内联事件属性：${attr}`
  }
  if (lowerAttr === 'srcdoc' || lowerAttr === 'data-xc-node' || lowerAttr === 'data-xc-studio-internal') {
    return `禁止修改受保护属性：${attr}`
  }
  if (value !== null) {
    const decoded = decodeHtmlEntitiesForSecurity(value)
    // eslint-disable-next-line no-control-regex
    const compact = decoded.replace(/[\u0000-\u0020\u007F-\u009F\s]+/g, '').toLowerCase()
    if (
      compact.includes('javascript:') ||
      compact.includes('vbscript:') ||
      compact.includes('data:text/html') ||
      compact.includes('data:image/svg+xml')
    ) {
      return `属性值包含危险协议：${attr}`
    }
  }
  return null
}

function isSafeCssTextOrValue(value: string): boolean {
  const lower = decodeHtmlEntitiesForSecurity(value).toLowerCase()
  if (lower.includes('</style') || lower.includes('<script')) return false
  // eslint-disable-next-line no-control-regex
  const compact = lower.replace(/[\u0000-\u0020\u007F-\u009F\s]+/g, '')
  if (compact.includes('javascript:') || compact.includes('expression(') || compact.includes('-moz-binding')) {
    return false
  }
  return true
}

function isSafeSelector(selector: string): boolean {
  const trimmed = (selector || '').trim()
  if (!trimmed || trimmed.length > 300) return false
  // 禁止换行、样式块花括号/分号以及 HTML 起始标签 <，允许合法 CSS 子代组合器 >
  if (/[\r\n{};<]/.test(trimmed)) return false
  return true
}

/**
 * 将 camelCase CSS 属性名转换为标准 kebab-case（保留 --custom-var 自定义变量）
 */
export function normalizeCssPropertyName(prop: string): string {
  const trimmed = (prop || '').trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('--')) return trimmed
  return trimmed.replace(/([A-Z])/g, '-$1').toLowerCase()
}

/**
 * 从 Agent Markdown 回复中提取并严格校验 ```xc-ui-patch ... ``` 补丁块
 */
export function extractUiPatchBundle(markdownText: string): {
  bundle: UiPatchBundle | null
  error?: string
} {
  if (!markdownText || !markdownText.trim()) {
    return { bundle: null, error: '回复内容为空，未包含补丁块' }
  }

  const fenceRegex = /```xc-ui-patch[ \t]*\r?\n([\s\S]*?)```/i
  const match = fenceRegex.exec(markdownText)
  if (!match) {
    return { bundle: null, error: '未找到 ```xc-ui-patch``` 结构化补丁代码块' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(match[1].trim())
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return { bundle: null, error: `xc-ui-patch JSON 解析失败：${msg}` }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { bundle: null, error: 'xc-ui-patch 根节点必须为 JSON 对象' }
  }

  const obj = parsed as Record<string, unknown>
  if (!Array.isArray(obj.operations) || obj.operations.length === 0) {
    return { bundle: null, error: 'xc-ui-patch.operations 必须为非空数组' }
  }

  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim()
      : 'AI 结构化 UI 优化补丁'

  const validatedOps: UiPatchOperation[] = []

  for (let idx = 0; idx < obj.operations.length; idx++) {
    const rawOp = obj.operations[idx]
    if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
      return { bundle: null, error: `第 ${idx + 1} 条操作不是合法对象` }
    }
    const opRec = rawOp as Record<string, unknown>
    const opType = opRec.op

    if (opType === 'append_css') {
      if (typeof opRec.cssText !== 'string' || !opRec.cssText.trim()) {
        return { bundle: null, error: `第 ${idx + 1} 条 append_css 缺少非空 cssText` }
      }
      if (!isSafeCssTextOrValue(opRec.cssText)) {
        return { bundle: null, error: `第 ${idx + 1} 条 append_css 包含危险字符或表达式` }
      }
      validatedOps.push({ op: 'append_css', cssText: opRec.cssText })
      continue
    }

    if (typeof opRec.selector !== 'string' || !isSafeSelector(opRec.selector)) {
      return { bundle: null, error: `第 ${idx + 1} 条操作缺少合法 CSS selector` }
    }

    const selector = opRec.selector.trim()
    const xcNodeId = typeof opRec.xcNodeId === 'string' ? opRec.xcNodeId.trim() : undefined

    if (opType === 'set_style') {
      if (!opRec.styles || typeof opRec.styles !== 'object' || Array.isArray(opRec.styles)) {
        return { bundle: null, error: `第 ${idx + 1} 条 set_style 缺少 styles 对象` }
      }
      const cleanStyles: Record<string, string> = {}
      const entries = Object.entries(opRec.styles as Record<string, unknown>)
      if (entries.length === 0) {
        return { bundle: null, error: `第 ${idx + 1} 条 set_style 的 styles 不能为空` }
      }
      for (const [k, v] of entries) {
        if (typeof v !== 'string' && typeof v !== 'number') {
          return { bundle: null, error: `第 ${idx + 1} 条 set_style 存在非字符串样式值` }
        }
        const propName = normalizeCssPropertyName(k)
        const valStr = String(v).trim()
        if (!propName || !isSafeCssTextOrValue(propName) || !isSafeCssTextOrValue(valStr)) {
          return { bundle: null, error: `第 ${idx + 1} 条 set_style 存在不安全样式属性或值` }
        }
        if (valStr !== '') {
          cleanStyles[propName] = valStr
        }
      }
      const media = typeof opRec.media === 'string' && opRec.media.trim() ? opRec.media.trim() : undefined
      if (media && !isSafeCssTextOrValue(media)) {
        return { bundle: null, error: `第 ${idx + 1} 条 set_style 的 media 条件非法` }
      }
      validatedOps.push({ op: 'set_style', selector, xcNodeId, media, styles: cleanStyles })
      continue
    }

    if (opType === 'set_attr') {
      if (typeof opRec.attr !== 'string' || !opRec.attr.trim()) {
        return { bundle: null, error: `第 ${idx + 1} 条 set_attr 缺少 attr` }
      }
      if (opRec.value !== null && typeof opRec.value !== 'string') {
        return { bundle: null, error: `第 ${idx + 1} 条 set_attr 的 value 必须为 string 或 null` }
      }
      const attrErr = isDangerousAttribute(opRec.attr, opRec.value)
      if (attrErr) {
        return { bundle: null, error: `第 ${idx + 1} 条 set_attr 安全拦截：${attrErr}` }
      }
      validatedOps.push({
        op: 'set_attr',
        selector,
        xcNodeId,
        attr: opRec.attr.trim(),
        value: opRec.value,
      })
      continue
    }

    if (opType === 'toggle_class') {
      const addClasses = Array.isArray(opRec.addClasses)
        ? opRec.addClasses.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim())
        : undefined
      const removeClasses = Array.isArray(opRec.removeClasses)
        ? opRec.removeClasses.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim())
        : undefined
      if ((!addClasses || addClasses.length === 0) && (!removeClasses || removeClasses.length === 0)) {
        return { bundle: null, error: `第 ${idx + 1} 条 toggle_class 至少需提供 addClasses 或 removeClasses` }
      }
      validatedOps.push({ op: 'toggle_class', selector, xcNodeId, addClasses, removeClasses })
      continue
    }

    if (opType === 'update_text') {
      if (typeof opRec.text !== 'string') {
        return { bundle: null, error: `第 ${idx + 1} 条 update_text 缺少 text 字符串` }
      }
      validatedOps.push({ op: 'update_text', selector, xcNodeId, text: opRec.text })
      continue
    }

    if (opType === 'replace_fragment') {
      if (typeof opRec.html !== 'string' || !opRec.html.trim()) {
        return { bundle: null, error: `第 ${idx + 1} 条 replace_fragment 缺少非空 html` }
      }
      const danger = containsDangerousHtmlPayload(opRec.html)
      if (danger) {
        return { bundle: null, error: `第 ${idx + 1} 条 replace_fragment 安全拦截：${danger}` }
      }
      validatedOps.push({ op: 'replace_fragment', selector, xcNodeId, html: opRec.html })
      continue
    }

    return { bundle: null, error: `第 ${idx + 1} 条操作类型不支持：${String(opType)}` }
  }

  return {
    bundle: {
      summary,
      operations: validatedOps,
    },
  }
}

/**
 * 将覆盖样式规则编译为 CSS 字符串
 * 编辑态默认附带 !important 压过原始权重，导出写回时可关闭 important 保持标准规范 CSS
 */
export function compileOverrideRulesToCss(
  rules: StudioStyleOverrideRule[],
  options: { important?: boolean } = {},
): string {
  if (!rules || rules.length === 0) return ''
  const useImportant = options.important !== false

  const baseRules: StudioStyleOverrideRule[] = []
  const mediaGroups = new Map<string, StudioStyleOverrideRule[]>()

  for (const rule of rules) {
    if (!rule || !rule.selector || !isSafeSelector(rule.selector)) continue
    const entries = Object.entries(rule.styles || {}).filter(
      ([k, v]) => k.trim() && v !== undefined && v !== null && String(v).trim() !== '',
    )
    if (entries.length === 0) continue

    if (rule.media && rule.media.trim() && isSafeCssTextOrValue(rule.media)) {
      const m = rule.media.trim()
      const list = mediaGroups.get(m) ?? []
      list.push(rule)
      mediaGroups.set(m, list)
    } else {
      baseRules.push(rule)
    }
  }

  const formatRule = (rule: StudioStyleOverrideRule, indent = ''): string => {
    const decls = Object.entries(rule.styles || {})
      .map(([rawProp, rawVal]) => {
        const prop = normalizeCssPropertyName(rawProp)
        const val = String(rawVal ?? '').trim()
        if (!prop || !val || !isSafeCssTextOrValue(prop) || !isSafeCssTextOrValue(val)) return ''
        const cleanedVal = val.replace(/\s*!important\s*$/i, '').trim()
        return `${indent}  ${prop}: ${cleanedVal}${useImportant ? ' !important' : ''};`
      })
      .filter(Boolean)
    if (decls.length === 0) return ''
    return `${indent}${rule.selector} {\n${decls.join('\n')}\n${indent}}`
  }

  const blocks: string[] = []
  for (const rule of baseRules) {
    const formatted = formatRule(rule)
    if (formatted) blocks.push(formatted)
  }
  for (const [media, list] of mediaGroups.entries()) {
    const inner = list.map((r) => formatRule(r, '  ')).filter(Boolean)
    if (inner.length > 0) {
      blocks.push(`@media ${media} {\n${inner.join('\n')}\n}`)
    }
  }

  return blocks.join('\n\n')
}

/* ==================== 纯 Node/浏览器通用 HTML/Vue 模板标签树解析与精确改写 ==================== */

interface ParsedHtmlAttr {
  name: string
  value: string | null
  start: number
  end: number
}

interface ParsedHtmlElement {
  tagName: string
  openStart: number
  openEnd: number
  closeStart: number
  closeEnd: number
  selfClosing: boolean
  id: string
  classList: string[]
  attrs: Record<string, string | null>
  attrList: ParsedHtmlAttr[]
  xcNodeId?: string
  parent: ParsedHtmlElement | null
  children: ParsedHtmlElement[]
  sameTagIndex: number
}

function findAngleBracketEnd(source: string, openIdx: number): number {
  let quote: '"' | "'" | null = null
  for (let i = openIdx + 1; i < source.length; i++) {
    const ch = source[i]
    if (quote) {
      if (ch === quote && source[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '>') return i
  }
  return -1
}

function parseTagAttributesWithOffsets(
  source: string,
  attrRegionStart: number,
  attrRegionEnd: number,
): {
  attrs: Record<string, string | null>
  attrList: ParsedHtmlAttr[]
} {
  const attrs: Record<string, string | null> = {}
  const attrList: ParsedHtmlAttr[] = []
  let i = attrRegionStart

  while (i < attrRegionEnd) {
    while (i < attrRegionEnd && /\s/.test(source[i])) i++
    if (i >= attrRegionEnd) break
    if (source[i] === '/' && i + 1 === attrRegionEnd) break

    const nameStart = i
    while (i < attrRegionEnd && !/[\s=/>]/.test(source[i])) i++
    const name = source.slice(nameStart, i)
    if (!name) {
      i++
      continue
    }

    let j = i
    while (j < attrRegionEnd && /\s/.test(source[j])) j++

    if (j < attrRegionEnd && source[j] === '=') {
      j++
      while (j < attrRegionEnd && /\s/.test(source[j])) j++
      let val = ''
      if (j < attrRegionEnd && (source[j] === '"' || source[j] === "'")) {
        const q = source[j]
        j++
        const valStart = j
        while (j < attrRegionEnd && source[j] !== q) j++
        val = source.slice(valStart, j)
        if (j < attrRegionEnd && source[j] === q) j++
      } else {
        const valStart = j
        while (j < attrRegionEnd && !/[\s>]/.test(source[j])) j++
        val = source.slice(valStart, j)
      }
      attrs[name.toLowerCase()] = val
      attrList.push({ name, value: val, start: nameStart, end: j })
      i = j
    } else {
      attrs[name.toLowerCase()] = null
      attrList.push({ name, value: null, start: nameStart, end: i })
    }
  }

  return { attrs, attrList }
}

function parseHtmlElementTree(html: string): {
  roots: ParsedHtmlElement[]
  all: ParsedHtmlElement[]
} {
  const roots: ParsedHtmlElement[] = []
  const all: ParsedHtmlElement[] = []
  const stack: ParsedHtmlElement[] = []
  const hasBodyTag = /<body(?:\s|>)/i.test(html)
  let inBody = !hasBodyTag
  let nodeCounter = 0

  let cursor = 0
  const len = html.length

  while (cursor < len) {
    const lt = html.indexOf('<', cursor)
    if (lt === -1) break

    if (html.startsWith('<!--', lt)) {
      const ce = html.indexOf('-->', lt + 4)
      cursor = ce === -1 ? len : ce + 3
      continue
    }

    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt)
      cursor = gt === -1 ? len : gt + 1
      continue
    }

    const gt = findAngleBracketEnd(html, lt)
    if (gt === -1) break

    // 闭合标签 </tag>
    if (html[lt + 1] === '/') {
      const closeMatch = /^<\/([a-zA-Z0-9_-]+)/.exec(html.slice(lt, gt + 1))
      const closeTag = closeMatch ? closeMatch[1].toLowerCase() : ''
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].tagName === closeTag) {
          for (let k = stack.length - 1; k >= s; k--) {
            const popped = stack.pop()!
            if (k === s) {
              popped.closeStart = lt
              popped.closeEnd = gt + 1
            } else {
              popped.closeStart = lt
              popped.closeEnd = lt
            }
          }
          break
        }
      }
      if (closeTag === 'body') {
        inBody = false
      }
      cursor = gt + 1
      continue
    }

    const openMatch = /^<([a-zA-Z][a-zA-Z0-9_:-]*)/.exec(html.slice(lt, gt + 1))
    if (!openMatch) {
      cursor = lt + 1
      continue
    }

    const tagName = openMatch[1].toLowerCase()
    const rawSelfClosing = html[gt - 1] === '/'
    const isVoid = VOID_HTML_TAGS.has(tagName) || rawSelfClosing
    const attrStart = lt + 1 + openMatch[1].length
    const attrEnd = rawSelfClosing ? gt - 1 : gt
    const { attrs, attrList } = parseTagAttributesWithOffsets(html, attrStart, attrEnd)

    const parent = stack.length > 0 ? stack[stack.length - 1] : null
    const siblings = parent ? parent.children : roots
    const sameTagIndex = siblings.filter((el) => el.tagName === tagName).length + 1

    const existingNodeId = attrs['data-xc-node']
    let xcNodeId = existingNodeId || undefined
    if (
      !xcNodeId &&
      inBody &&
      !SKIP_NODE_ID_TAGS.has(tagName) &&
      tagName !== 'body' &&
      attrs['data-xc-studio-internal'] !== 'true'
    ) {
      nodeCounter += 1
      xcNodeId = `n_${nodeCounter}`
    }

    const classStr = attrs.class || ''
    const el: ParsedHtmlElement = {
      tagName,
      openStart: lt,
      openEnd: gt + 1,
      closeStart: gt + 1,
      closeEnd: gt + 1,
      selfClosing: isVoid,
      id: attrs.id || '',
      classList: classStr.split(/\s+/).filter(Boolean),
      attrs,
      attrList,
      xcNodeId,
      parent,
      children: [],
      sameTagIndex,
    }

    siblings.push(el)
    all.push(el)

    if (tagName === 'body') {
      inBody = true
    }

    if (tagName === 'script' || tagName === 'style') {
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'i')
      const rest = html.slice(gt + 1)
      const cm = closeRe.exec(rest)
      if (cm) {
        el.closeStart = gt + 1 + cm.index
        el.closeEnd = gt + 1 + cm.index + cm[0].length
        cursor = el.closeEnd
      } else {
        cursor = gt + 1
      }
      continue
    }

    if (!isVoid) {
      stack.push(el)
    }

    cursor = gt + 1
  }

  return { roots, all }
}

interface ParsedSimpleSelector {
  tag?: string
  id?: string
  classes: string[]
  attrs: Array<{ name: string; value?: string }>
  nthOfType?: number
}

function parseCompoundSelector(raw: string): ParsedSimpleSelector | null {
  let s = raw.trim()
  if (!s) return null

  // 剥离不影响结构匹配的动态伪类/伪元素
  s = s
    .replace(/::[a-zA-Z0-9_-]+(?:\([^)]*\))?/g, '')
    .replace(/:(?:hover|focus|focus-visible|active|visited|link|disabled|enabled|checked|first-line|first-letter)/gi, '')
    .trim()

  if (!s) return { classes: [], attrs: [] }

  const res: ParsedSimpleSelector = { classes: [], attrs: [] }
  let i = 0

  if (s[0] === '*') {
    i = 1
  } else if (/^[a-zA-Z_-]/.test(s[0])) {
    const tm = /^([a-zA-Z0-9_:-]+)/.exec(s)
    if (tm) {
      res.tag = tm[1].toLowerCase()
      i = tm[1].length
    }
  }

  while (i < s.length) {
    const ch = s[i]
    if (ch === '#') {
      const im = /^#((?:[a-zA-Z0-9_-]|\\.)+)/.exec(s.slice(i))
      if (!im) return null
      res.id = im[1].replace(/\\(.)/g, '$1')
      i += im[0].length
    } else if (ch === '.') {
      const cm = /^\.((?:[a-zA-Z0-9_-]|\\.)+)/.exec(s.slice(i))
      if (!cm) return null
      res.classes.push(cm[1].replace(/\\(.)/g, '$1'))
      i += cm[0].length
    } else if (ch === '[') {
      const am = /^\[([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(s.slice(i))
      if (!am) return null
      res.attrs.push({
        name: am[1].toLowerCase(),
        value: am[2] ?? am[3] ?? (am[4] !== undefined ? am[4].trim() : undefined),
      })
      i += am[0].length
    } else if (ch === ':') {
      const nthMatch = /^:nth-of-type\((\d+)\)/i.exec(s.slice(i))
      if (nthMatch) {
        res.nthOfType = Number.parseInt(nthMatch[1], 10)
        i += nthMatch[0].length
      } else {
        const otherPseudo = /^:[a-zA-Z-]+(?:\([^)]*\))?/.exec(s.slice(i))
        if (!otherPseudo) return null
        i += otherPseudo[0].length
      }
    } else {
      return null
    }
  }

  return res
}

function matchesCompound(el: ParsedHtmlElement, sel: ParsedSimpleSelector): boolean {
  if (sel.tag && el.tagName !== sel.tag) return false
  if (sel.id && el.id !== sel.id) return false
  for (const cls of sel.classes) {
    if (!el.classList.includes(cls)) return false
  }
  for (const attr of sel.attrs) {
    if (!(attr.name in el.attrs)) return false
    if (attr.value !== undefined && el.attrs[attr.name] !== attr.value) return false
  }
  if (sel.nthOfType !== undefined && el.sameTagIndex !== sel.nthOfType) return false
  return true
}

function tokenizeSelectorChain(selector: string): Array<{ combinator: '' | ' ' | '>'; part: ParsedSimpleSelector }> | null {
  const cleaned = selector.trim()
  if (!cleaned) return null
  const tokens: Array<{ combinator: '' | ' ' | '>'; part: ParsedSimpleSelector }> = []
  let i = 0
  let pendingComb: '' | ' ' | '>' = ''

  while (i < cleaned.length) {
    while (i < cleaned.length && /\s/.test(cleaned[i])) {
      if (pendingComb === '') pendingComb = ' '
      i++
    }
    if (i >= cleaned.length) break
    if (cleaned[i] === '>') {
      pendingComb = '>'
      i++
      while (i < cleaned.length && /\s/.test(cleaned[i])) i++
      continue
    }
    if (cleaned[i] === '+' || cleaned[i] === '~') {
      // 简化为通用匹配兜底：跳过非典型相邻兄弟组合器
      return null
    }

    const start = i
    let bracketDepth = 0
    let parenDepth = 0
    let quote: '"' | "'" | null = null
    while (i < cleaned.length) {
      const ch = cleaned[i]
      if (quote) {
        if (ch === quote && cleaned[i - 1] !== '\\') quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '[') {
        bracketDepth++
      } else if (ch === ']') {
        bracketDepth = Math.max(0, bracketDepth - 1)
      } else if (ch === '(') {
        parenDepth++
      } else if (ch === ')') {
        parenDepth = Math.max(0, parenDepth - 1)
      } else if (bracketDepth === 0 && parenDepth === 0 && (/\s/.test(ch) || ch === '>')) {
        break
      }
      i++
    }

    const seg = cleaned.slice(start, i)
    const parsed = parseCompoundSelector(seg)
    if (!parsed) return null
    tokens.push({ combinator: tokens.length === 0 ? '' : pendingComb || ' ', part: parsed })
    pendingComb = ''
  }

  return tokens.length > 0 ? tokens : null
}

function findMatchingElementsInTree(
  allElements: ParsedHtmlElement[],
  selector: string,
  xcNodeId?: string,
): ParsedHtmlElement[] {
  // 1. 优先尝试 xcNodeId 精确命中
  if (xcNodeId && !xcNodeId.startsWith('path:')) {
    const byNode = allElements.filter((el) => el.xcNodeId === xcNodeId)
    if (byNode.length > 0) return byNode
  }

  // 2. 支持逗号分隔选择器组
  const groups = selector.split(',').map((s) => s.trim()).filter(Boolean)
  const matchedSet = new Set<ParsedHtmlElement>()

  for (const singleSel of groups) {
    const chain = tokenizeSelectorChain(singleSel)
    if (!chain) continue

    for (const el of allElements) {
      const last = chain[chain.length - 1]
      if (!matchesCompound(el, last.part)) continue

      let ok = true
      let curr: ParsedHtmlElement | null = el
      for (let idx = chain.length - 1; idx > 0; idx--) {
        const comb = chain[idx].combinator
        const prevPart = chain[idx - 1].part
        if (comb === '>') {
          curr = curr?.parent ?? null
          if (!curr || !matchesCompound(curr, prevPart)) {
            ok = false
            break
          }
        } else {
          let ancestor: ParsedHtmlElement | null = curr?.parent ?? null
          let found: ParsedHtmlElement | null = null
          while (ancestor) {
            if (matchesCompound(ancestor, prevPart)) {
              found = ancestor
              break
            }
            ancestor = ancestor.parent
          }
          if (!found) {
            ok = false
            break
          }
          curr = found
        }
      }

      if (ok) {
        matchedSet.add(el)
      }
    }
  }

  return Array.from(matchedSet)
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

function getTemplateRegionRange(file: StudioVirtualFile): { start: number; end: number } | null {
  if (file.kind === 'html') {
    return { start: 0, end: file.content.length }
  }
  if (file.kind === 'vue') {
    const openMatch = /<template(?:\s[^>]*)?>/i.exec(file.content)
    if (!openMatch) return null
    const start = openMatch.index + openMatch[0].length
    const closeIdx = file.content.lastIndexOf('</template>')
    if (closeIdx <= start) return null
    return { start, end: closeIdx }
  }
  return null
}

function canSetStyleMatchProject(
  files: StudioVirtualFile[],
  selector: string,
  xcNodeId?: string,
): boolean {
  const groups = selector.split(',').map((s) => s.trim()).filter(Boolean)
  for (const single of groups) {
    // 剥离伪类/伪元素后校验核心节点或样式目标是否存在
    const stripped = single
      .replace(/::[a-zA-Z0-9_-]+(?:\([^)]*\))?/g, '')
      .replace(/:(?:hover|focus|focus-visible|active|visited|link|disabled|enabled|checked|first-child|last-child|nth-child\([^)]*\)|nth-of-type\([^)]*\))/gi, '')
      .trim() || single

    if (stripped === ':root' || stripped === 'html' || stripped === 'body' || stripped === '*') {
      return true
    }

    for (const file of files) {
      if (file.kind === 'html' || file.kind === 'vue') {
        const range = getTemplateRegionRange(file)
        if (range) {
          const region = file.content.slice(range.start, range.end)
          const { all } = parseHtmlElementTree(region)
          if (findMatchingElementsInTree(all, stripped, xcNodeId).length > 0) {
            return true
          }
        }
        // 兼容 Vue 模板动态 :id / :class 或 <style> 中已存在的规则
        if (file.kind === 'vue') {
          const idMatch = /#([a-zA-Z0-9_-]+)/.exec(stripped)
          if (idMatch) {
            const parts = idMatch[1].split('-')
            if (parts.every((p) => file.content.includes(p))) return true
          }
          const classMatch = /\.([a-zA-Z0-9_-]+)/.exec(stripped)
          if (classMatch && file.content.includes(classMatch[1])) return true
        }
      } else if (file.kind === 'css') {
        if (file.content.includes(stripped)) return true
        const clsMatch = /\.([a-zA-Z0-9_-]+)/.exec(stripped)
        if (clsMatch && file.content.includes(`.${clsMatch[1]}`)) return true
      }
    }
  }
  return false
}

function locateTargetInVfs(
  files: StudioVirtualFile[],
  selector: string,
  xcNodeId?: string,
): { fileIndex: number; regionStart: number; regionEnd: number; element: ParsedHtmlElement } | null {
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    const range = getTemplateRegionRange(file)
    if (!range) continue
    const region = file.content.slice(range.start, range.end)
    const { all } = parseHtmlElementTree(region)
    const hits = findMatchingElementsInTree(all, selector, xcNodeId)
    if (hits.length > 0) {
      return {
        fileIndex: i,
        regionStart: range.start,
        regionEnd: range.end,
        element: hits[0],
      }
    }
  }
  return null
}

function upsertAttributeInOpeningTag(
  openTagText: string,
  attrList: ParsedHtmlAttr[],
  openStartOffset: number,
  attrName: string,
  newValue: string | null,
): string {
  const lowerTarget = attrName.toLowerCase()
  const existing = attrList.find((a) => a.name.toLowerCase() === lowerTarget)

  if (existing) {
    const relStart = existing.start - openStartOffset
    const relEnd = existing.end - openStartOffset
    if (newValue === null) {
      const before = openTagText.slice(0, relStart).replace(/[ \t]+$/, '')
      const after = openTagText.slice(relEnd)
      return `${before}${after}`
    }
    const replacement = `${existing.name}="${escapeHtmlAttr(newValue)}"`
    return `${openTagText.slice(0, relStart)}${replacement}${openTagText.slice(relEnd)}`
  }

  if (newValue === null) return openTagText

  const insertAttr = ` ${attrName}="${escapeHtmlAttr(newValue)}"`
  if (openTagText.endsWith('/>')) {
    return `${openTagText.slice(0, -2).trimEnd()}${insertAttr} />`
  }
  return `${openTagText.slice(0, -1).trimEnd()}${insertAttr}>`
}

/**
 * 将结构化 UiPatchOperation 集合安全应用到虚拟文件系统与覆盖样式规则
 * 任意操作校验或匹配失败时整体回滚（返回 ok=false 与错误说明）
 */
export function applyUiPatchOperationsToVfs(
  files: StudioVirtualFile[],
  overrideRules: StudioStyleOverrideRule[],
  operations: UiPatchOperation[],
): {
  ok: boolean
  files: StudioVirtualFile[]
  overrideRules: StudioStyleOverrideRule[]
  error?: string
} {
  if (!operations || operations.length === 0) {
    return { ok: false, files, overrideRules, error: '没有可执行的补丁操作' }
  }

  const now = Date.now()
  const nextFiles: StudioVirtualFile[] = files.map((f) => ({ ...f }))
  const nextOverrides: StudioStyleOverrideRule[] = overrideRules.map((r) => ({
    ...r,
    styles: { ...r.styles },
  }))

  for (let i = 0; i < operations.length; i++) {
    const op = operations[i]

    if (op.op === 'set_style') {
      if (!isSafeSelector(op.selector)) {
        return { ok: false, files, overrideRules, error: `非法选择器：${op.selector}` }
      }
      if (!canSetStyleMatchProject(nextFiles, op.selector, op.xcNodeId)) {
        return {
          ok: false,
          files,
          overrideRules,
          error: `选择器 "${op.selector}" 在当前项目中未匹配到任何节点或样式规则`,
        }
      }

      const normSelector = op.selector.trim()
      const normMedia = op.media?.trim() || undefined
      const key = `${normSelector}@@${normMedia || ''}`
      const existing = nextOverrides.find((r) => r.key === key)
      const normalizedStyles: Record<string, string> = {}

      for (const [k, v] of Object.entries(op.styles)) {
        const prop = normalizeCssPropertyName(k)
        const val = String(v ?? '').trim()
        if (!prop || !isSafeCssTextOrValue(prop) || !isSafeCssTextOrValue(val)) {
          return { ok: false, files, overrideRules, error: `包含非法样式属性或值：${k}` }
        }
        if (val !== '') normalizedStyles[prop] = val
      }

      if (existing) {
        existing.styles = { ...existing.styles, ...normalizedStyles }
        if (op.xcNodeId && !existing.xcNodeId) existing.xcNodeId = op.xcNodeId
      } else {
        nextOverrides.push({
          key,
          selector: normSelector,
          xcNodeId: op.xcNodeId,
          media: normMedia,
          styles: normalizedStyles,
        })
      }
      continue
    }

    if (op.op === 'append_css') {
      if (!isSafeCssTextOrValue(op.cssText)) {
        return { ok: false, files, overrideRules, error: 'append_css 包含危险字符' }
      }
      const cssIdx = nextFiles.findIndex((f) => f.kind === 'css')
      if (cssIdx >= 0) {
        const f = nextFiles[cssIdx]
        f.content = `${f.content.trimEnd()}\n\n${op.cssText.trim()}\n`
        f.updatedAt = now
        continue
      }

      const vueIdx = nextFiles.findIndex((f) => f.kind === 'vue')
      if (vueIdx >= 0) {
        const f = nextFiles[vueIdx]
        const lastStyleClose = f.content.lastIndexOf('</style>')
        if (lastStyleClose >= 0) {
          f.content = `${f.content.slice(0, lastStyleClose).trimEnd()}\n\n${op.cssText.trim()}\n${f.content.slice(lastStyleClose)}`
        } else {
          f.content = `${f.content.trimEnd()}\n\n<style scoped>\n${op.cssText.trim()}\n</style>\n`
        }
        f.updatedAt = now
        continue
      }

      const htmlIdx = nextFiles.findIndex((f) => f.kind === 'html')
      if (htmlIdx >= 0) {
        const f = nextFiles[htmlIdx]
        const styleSnippet = `<style id="xc-studio-appended-css">\n${op.cssText.trim()}\n</style>`
        if (/<\/head>/i.test(f.content)) {
          f.content = f.content.replace(/<\/head>/i, `  ${styleSnippet}\n</head>`)
        } else {
          f.content = `${f.content.trimEnd()}\n${styleSnippet}\n`
        }
        f.updatedAt = now
        continue
      }

      nextFiles.push({
        path: 'styles/studio-custom.css',
        content: `${op.cssText.trim()}\n`,
        kind: 'css',
        updatedAt: now,
      })
      continue
    }

    // 其余 4 种结构操作（update_text / set_attr / toggle_class / replace_fragment）需精确定位 DOM 节点
    if (!isSafeSelector(op.selector)) {
      return { ok: false, files, overrideRules, error: `非法选择器：${op.selector}` }
    }

    const located = locateTargetInVfs(nextFiles, op.selector, op.xcNodeId)
    if (!located) {
      return {
        ok: false,
        files,
        overrideRules,
        error: `未在页面源码中找到匹配 "${op.selector}" 的可修改节点`,
      }
    }

    const targetFile = nextFiles[located.fileIndex]
    const el = located.element
    const absOpenStart = located.regionStart + el.openStart
    const absOpenEnd = located.regionStart + el.openEnd
    const absCloseStart = located.regionStart + el.closeStart
    const absCloseEnd = located.regionStart + el.closeEnd

    if (op.op === 'update_text') {
      if (el.selfClosing) {
        return {
          ok: false,
          files,
          overrideRules,
          error: `自闭合标签 <${el.tagName}> 不支持 update_text`,
        }
      }
      const nextSafeText = escapeHtmlText(op.text)
      if (!el.children || el.children.length === 0) {
        targetFile.content =
          targetFile.content.slice(0, absOpenEnd) +
          nextSafeText +
          targetFile.content.slice(absCloseStart)
      } else {
        // 含子元素时保留 <svg>/<span> 等子节点，仅替换主文本缝隙
        const gaps: Array<{ start: number; end: number }> = []
        let cursorPos = absOpenEnd
        for (const child of el.children) {
          const childStart = located.regionStart + child.openStart
          const childEnd = located.regionStart + (child.selfClosing ? child.openEnd : child.closeEnd)
          if (childStart > cursorPos) {
            gaps.push({ start: cursorPos, end: childStart })
          }
          if (childEnd > cursorPos) {
            cursorPos = childEnd
          }
        }
        if (absCloseStart > cursorPos) {
          gaps.push({ start: cursorPos, end: absCloseStart })
        }

        const primaryGap = gaps.find((g) => targetFile.content.slice(g.start, g.end).trim().length > 0)
        if (primaryGap) {
          const gapSlice = targetFile.content.slice(primaryGap.start, primaryGap.end)
          const leadMatch = /^\s*/.exec(gapSlice)
          const trailMatch = /\s*$/.exec(gapSlice)
          const leadWs = leadMatch ? leadMatch[0] : ''
          const trailWs = trailMatch ? trailMatch[0] : ''
          targetFile.content =
            targetFile.content.slice(0, primaryGap.start) +
            leadWs +
            nextSafeText +
            trailWs +
            targetFile.content.slice(primaryGap.end)
        } else {
          targetFile.content =
            targetFile.content.slice(0, absCloseStart) +
            nextSafeText +
            targetFile.content.slice(absCloseStart)
        }
      }
      targetFile.updatedAt = now
      continue
    }

    if (op.op === 'set_attr') {
      const attrErr = isDangerousAttribute(op.attr, op.value)
      if (attrErr) {
        return { ok: false, files, overrideRules, error: attrErr }
      }
      const openTagText = targetFile.content.slice(absOpenStart, absOpenEnd)
      const updatedTag = upsertAttributeInOpeningTag(
        openTagText,
        el.attrList,
        el.openStart,
        op.attr,
        op.value,
      )
      targetFile.content =
        targetFile.content.slice(0, absOpenStart) + updatedTag + targetFile.content.slice(absOpenEnd)
      targetFile.updatedAt = now
      continue
    }

    if (op.op === 'toggle_class') {
      const classSet = new Set(el.classList)
      for (const cls of op.removeClasses || []) classSet.delete(cls)
      for (const cls of op.addClasses || []) classSet.add(cls)
      const newClassValue = classSet.size > 0 ? Array.from(classSet).join(' ') : null
      const openTagText = targetFile.content.slice(absOpenStart, absOpenEnd)
      const updatedTag = upsertAttributeInOpeningTag(
        openTagText,
        el.attrList,
        el.openStart,
        'class',
        newClassValue,
      )
      targetFile.content =
        targetFile.content.slice(0, absOpenStart) + updatedTag + targetFile.content.slice(absOpenEnd)
      targetFile.updatedAt = now
      continue
    }

    if (op.op === 'replace_fragment') {
      const danger = containsDangerousHtmlPayload(op.html)
      if (danger) {
        return { ok: false, files, overrideRules, error: danger }
      }
      const replaceEnd = el.selfClosing ? absOpenEnd : absCloseEnd
      targetFile.content =
        targetFile.content.slice(0, absOpenStart) + op.html + targetFile.content.slice(replaceEnd)
      targetFile.updatedAt = now
      continue
    }
  }

  return {
    ok: true,
    files: nextFiles,
    overrideRules: nextOverrides,
  }
}

/* ==================== 标准 Unified Diff 生成器 ==================== */

interface DiffOp {
  type: ' ' | '-' | '+'
  line: string
}

/**
 * 生成标准行级 Unified Diff（供 UiDiffModal 渲染红/绿增删行）
 */
export function computeUnifiedDiff(
  beforeText: string,
  afterText: string,
  filePath: string,
  contextLines = 3,
): string {
  const normPath = normalizeStudioPath(filePath)
  const aLines = (beforeText || '').replace(/\r\n/g, '\n').split('\n')
  const bLines = (afterText || '').replace(/\r\n/g, '\n').split('\n')

  if (aLines.length === bLines.length && aLines.every((l, idx) => l === bLines[idx])) {
    return ''
  }

  // 裁剪公共前后缀降低 LCS DP 计算规模
  let prefix = 0
  while (prefix < aLines.length && prefix < bLines.length && aLines[prefix] === bLines[prefix]) {
    prefix++
  }

  let aEnd = aLines.length - 1
  let bEnd = bLines.length - 1
  while (aEnd >= prefix && bEnd >= prefix && aLines[aEnd] === bLines[bEnd]) {
    aEnd--
    bEnd--
  }

  const midA = aLines.slice(prefix, aEnd + 1)
  const midB = bLines.slice(prefix, bEnd + 1)
  const ops: DiffOp[] = []

  for (let i = 0; i < prefix; i++) {
    ops.push({ type: ' ', line: aLines[i] })
  }

  if (midA.length * midB.length <= 250000) {
    const m = midA.length
    const n = midB.length
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1))

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1]
        }
      }
    }

    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: ' ', line: midA[i] })
        i++
        j++
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: '-', line: midA[i] })
        i++
      } else {
        ops.push({ type: '+', line: midB[j] })
        j++
      }
    }
    while (i < m) {
      ops.push({ type: '-', line: midA[i++] })
    }
    while (j < n) {
      ops.push({ type: '+', line: midB[j++] })
    }
  } else {
    for (const l of midA) ops.push({ type: '-', line: l })
    for (const l of midB) ops.push({ type: '+', line: l })
  }

  for (let i = aEnd + 1; i < aLines.length; i++) {
    ops.push({ type: ' ', line: aLines[i] })
  }

  // 根据变更位置分组生成 @@ hunk @@ 区块
  const changeIndices: number[] = []
  ops.forEach((op, idx) => {
    if (op.type !== ' ') changeIndices.push(idx)
  })
  if (changeIndices.length === 0) return ''

  const hunks: Array<{ start: number; end: number }> = []
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines)
    const end = Math.min(ops.length - 1, idx + contextLines)
    const lastHunk = hunks[hunks.length - 1]
    if (lastHunk && start <= lastHunk.end + 1) {
      lastHunk.end = Math.max(lastHunk.end, end)
    } else {
      hunks.push({ start, end })
    }
  }

  // 计算每一步对应的旧/新 1-based 行号
  const oldLineNums = new Array<number>(ops.length)
  const newLineNums = new Array<number>(ops.length)
  let oLine = 1
  let nLine = 1
  for (let idx = 0; idx < ops.length; idx++) {
    oldLineNums[idx] = oLine
    newLineNums[idx] = nLine
    if (ops[idx].type === ' ') {
      oLine++
      nLine++
    } else if (ops[idx].type === '-') {
      oLine++
    } else {
      nLine++
    }
  }

  const out: string[] = [`--- a/${normPath}`, `+++ b/${normPath}`]
  for (const hunk of hunks) {
    let oldCount = 0
    let newCount = 0
    const bodyLines: string[] = []
    for (let idx = hunk.start; idx <= hunk.end; idx++) {
      const op = ops[idx]
      bodyLines.push(`${op.type}${op.line}`)
      if (op.type === ' ') {
        oldCount++
        newCount++
      } else if (op.type === '-') {
        oldCount++
      } else {
        newCount++
      }
    }
    const oldStart = oldCount === 0 ? Math.max(0, oldLineNums[hunk.start] - 1) : oldLineNums[hunk.start]
    const newStart = newCount === 0 ? Math.max(0, newLineNums[hunk.start] - 1) : newLineNums[hunk.start]
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    out.push(...bodyLines)
  }

  return out.join('\n')
}
