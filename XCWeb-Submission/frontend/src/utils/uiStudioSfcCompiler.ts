import type {
  StudioDependencyItem,
  StudioVirtualFile,
} from '../types/uiStudio.ts'
import { normalizeStudioPath } from './uiStudioTemplates.ts'

export interface ParsedVueStyleBlock {
  content: string
  scoped: boolean
  lang: string
}

export interface ParsedVueSfc {
  template: string
  script: string
  scriptLang: string
  scriptSetup: string
  scriptSetupLang: string
  styles: ParsedVueStyleBlock[]
  errors: string[]
}

export type VueRuntimeCodeLoader = () => Promise<string>

export interface ScriptImportRecord {
  raw: string
  specifier: string
  namedBindings: Array<{ imported: string; local: string }>
  defaultBinding: string | null
  namespaceBinding: string | null
  isTypeOnly: boolean
}

export interface TransformedScriptSetup {
  imports: ScriptImportRecord[]
  setupBody: string
  exposedIdentifiers: string[]
  usesProps: boolean
  usesEmits: boolean
}

const DEFAULT_VUE_CDN_URL = 'https://esm.sh/vue@3.5.13/dist/vue.esm-browser.prod.js'

/**
 * 生产/浏览器环境默认 Vue 浏览器编译器懒加载器（仅在需要编译 SFC 时触发异步分包加载）
 */
export async function defaultVueRuntimeCodeLoader(): Promise<string> {
  try {
    const mod = await import('vue/dist/vue.esm-browser.prod.js?raw')
    if (typeof mod === 'string') return mod
    if (mod && typeof mod.default === 'string') return mod.default
    return ''
  } catch {
    return ''
  }
}

/**
 * 生成确定性 8 位十六进制作用域标识（data-v-xxxxxxxx）
 */
export function computeScopeId(seed: string): string {
  let hash = 0x811c9dc5
  const text = seed || 'app.vue'
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0')
  return `data-v-${hex}`
}

/**
 * 判断字符位置是否位于 HTML 引号属性内部，避免表达式中的 > 提前截断标签
 */
function findTagCloseIndex(source: string, openAngleIndex: number): number {
  let quote: '"' | "'" | null = null
  for (let i = openAngleIndex + 1; i < source.length; i++) {
    const ch = source[i]
    if (quote) {
      if (ch === quote && source[i - 1] !== '\\') {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '>') {
      return i
    }
  }
  return -1
}

function parseAttributesText(attrText: string): Record<string, string | true> {
  const attrs: Record<string, string | true> = {}
  const regex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(attrText)) !== null) {
    const name = match[1].toLowerCase()
    const val = match[2] ?? match[3] ?? match[4]
    attrs[name] = val !== undefined ? val : true
  }
  return attrs
}

/**
 * 解析 Vue 单文件组件（支持嵌套 <template> 标签、<script setup>、<script>、<style scoped>）
 */
export function parseVueSfc(source: string): ParsedVueSfc {
  const result: ParsedVueSfc = {
    template: '',
    script: '',
    scriptLang: 'js',
    scriptSetup: '',
    scriptSetupLang: 'js',
    styles: [],
    errors: [],
  }

  if (!source || !source.trim()) {
    result.errors.push('Vue SFC 源码为空')
    return result
  }

  let cursor = 0
  const len = source.length

  while (cursor < len) {
    const openIdx = source.indexOf('<', cursor)
    if (openIdx === -1) break

    // 跳过 HTML 注释
    if (source.startsWith('<!--', openIdx)) {
      const commentEnd = source.indexOf('-->', openIdx + 4)
      cursor = commentEnd === -1 ? len : commentEnd + 3
      continue
    }

    const headSlice = source.slice(openIdx)
    const blockStartMatch = /^<(template|script|style)(\s[^>]*)?>/i.exec(headSlice)
    if (!blockStartMatch) {
      cursor = openIdx + 1
      continue
    }

    const tagName = blockStartMatch[1].toLowerCase()
    const closeOpenTagIdx = findTagCloseIndex(source, openIdx)
    if (closeOpenTagIdx === -1) {
      result.errors.push(`未闭合的 <${tagName}> 开始标签`)
      break
    }

    const attrText = source.slice(openIdx + 1 + tagName.length, closeOpenTagIdx)
    const attrs = parseAttributesText(attrText)
    const innerStart = closeOpenTagIdx + 1

    if (tagName === 'template') {
      // 计数匹配嵌套 <template> 与 </template>
      let depth = 1
      let scan = innerStart
      let matchedEnd = -1
      let nextStartAfterEnd = len

      while (scan < len) {
        const nextLt = source.indexOf('<', scan)
        if (nextLt === -1) break
        if (source.startsWith('<!--', nextLt)) {
          const ce = source.indexOf('-->', nextLt + 4)
          scan = ce === -1 ? len : ce + 3
          continue
        }
        if (/^<\/template\s*>/i.test(source.slice(nextLt))) {
          depth -= 1
          const closeGt = source.indexOf('>', nextLt)
          if (depth === 0) {
            matchedEnd = nextLt
            nextStartAfterEnd = closeGt === -1 ? len : closeGt + 1
            break
          }
          scan = closeGt === -1 ? len : closeGt + 1
          continue
        }
        if (/^<template(?:\s|>|\/)/i.test(source.slice(nextLt))) {
          const innerCloseGt = findTagCloseIndex(source, nextLt)
          if (innerCloseGt !== -1 && source[innerCloseGt - 1] !== '/') {
            depth += 1
          }
          scan = innerCloseGt === -1 ? len : innerCloseGt + 1
          continue
        }
        scan = nextLt + 1
      }

      if (matchedEnd === -1) {
        result.errors.push('缺少对应的 </template> 闭合标签')
        break
      }
      result.template = source.slice(innerStart, matchedEnd).trim()
      cursor = nextStartAfterEnd
      continue
    }

    // <script> 与 <style> 标签
    const closePattern = new RegExp(`</${tagName}\\s*>`, 'i')
    const rest = source.slice(innerStart)
    const closeMatch = closePattern.exec(rest)
    if (!closeMatch) {
      result.errors.push(`缺少对应的 </${tagName}> 闭合标签`)
      break
    }

    const innerContent = rest.slice(0, closeMatch.index).trim()
    cursor = innerStart + closeMatch.index + closeMatch[0].length

    if (tagName === 'script') {
      const lang = typeof attrs.lang === 'string' ? attrs.lang.toLowerCase() : 'js'
      if (attrs.setup === true || typeof attrs.setup === 'string') {
        result.scriptSetup = innerContent
        result.scriptSetupLang = lang
      } else {
        result.script = innerContent
        result.scriptLang = lang
      }
    } else if (tagName === 'style') {
      const lang = typeof attrs.lang === 'string' ? attrs.lang.toLowerCase() : 'css'
      const scoped = attrs.scoped === true || typeof attrs.scoped === 'string'
      result.styles.push({ content: innerContent, scoped, lang })
    }
  }

  return result
}

/**
 * 向模板中每个真实 HTML 元素起始标签注入 data-v-xxxxxxxx 作用域属性
 */
export function injectScopeAttrIntoTemplate(templateHtml: string, scopeAttr: string): string {
  if (!templateHtml || !scopeAttr) return templateHtml

  let output = ''
  let cursor = 0
  const len = templateHtml.length

  while (cursor < len) {
    const lt = templateHtml.indexOf('<', cursor)
    if (lt === -1) {
      output += templateHtml.slice(cursor)
      break
    }

    output += templateHtml.slice(cursor, lt)

    if (templateHtml.startsWith('<!--', lt)) {
      const ce = templateHtml.indexOf('-->', lt + 4)
      const end = ce === -1 ? len : ce + 3
      output += templateHtml.slice(lt, end)
      cursor = end
      continue
    }

    const closeGt = findTagCloseIndex(templateHtml, lt)
    if (closeGt === -1) {
      output += templateHtml.slice(lt)
      break
    }

    const rawTag = templateHtml.slice(lt, closeGt + 1)
    cursor = closeGt + 1

    // 跳过闭合标签、声明、以及 Vue 虚拟控制标签
    if (
      rawTag.startsWith('</') ||
      rawTag.startsWith('<!') ||
      rawTag.startsWith('<?') ||
      /^<(?:template|slot|component|transition|keep-alive)(?:\s|>|\/)/i.test(rawTag)
    ) {
      output += rawTag
      continue
    }

    if (rawTag.includes(scopeAttr)) {
      output += rawTag
      continue
    }

    if (rawTag.endsWith('/>')) {
      output += `${rawTag.slice(0, -2).trimEnd()} ${scopeAttr} />`
    } else {
      output += `${rawTag.slice(0, -1).trimEnd()} ${scopeAttr}>`
    }
  }

  return output
}

function splitTopLevelSelectors(selectorList: string): string[] {
  const parts: string[] = []
  let current = ''
  let parenDepth = 0
  let bracketDepth = 0
  let quote: '"' | "'" | null = null

  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i]
    if (quote) {
      current += ch
      if (ch === quote && selectorList[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(') parenDepth++
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1)
    else if (ch === '[') bracketDepth++
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1)

    if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      if (current.trim()) parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function scopeSingleSelector(selector: string, scopeAttr: string): string {
  const trimmed = selector.trim()
  if (!trimmed) return trimmed

  // 处理 :deep(...) / ::v-deep(...)
  const deepMatch = /^(.*?)(?:::?v-deep|:deep)\((.+)\)(.*)$/s.exec(trimmed)
  if (deepMatch) {
    const prefix = deepMatch[1].trim()
    const inner = deepMatch[2].trim()
    const suffix = deepMatch[3].trim()
    const scopedPrefix = prefix ? scopeSingleSelector(prefix, scopeAttr) : `[${scopeAttr}]`
    return `${scopedPrefix} ${inner}${suffix}`.trim()
  }

  // 找到最后一个组合器（空格、>、+、~）位置以提取最后一段简单选择器
  let lastCombinatorEnd = 0
  let parenDepth = 0
  let bracketDepth = 0
  let quote: '"' | "'" | null = null

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (quote) {
      if (ch === quote && trimmed[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '(') parenDepth++
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1)
    else if (ch === '[') bracketDepth++
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1)
    else if (parenDepth === 0 && bracketDepth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) {
      lastCombinatorEnd = i + 1
    }
  }

  const head = trimmed.slice(0, lastCombinatorEnd)
  const tail = trimmed.slice(lastCombinatorEnd)

  // 将 [data-v-xxxx] 插在最后一个段落的伪类/伪元素（:hover / ::before）之前
  let colonIdx = -1
  let bDepth = 0
  let pDepth = 0
  for (let i = 0; i < tail.length; i++) {
    const ch = tail[i]
    if (ch === '[') bDepth++
    else if (ch === ']') bDepth = Math.max(0, bDepth - 1)
    else if (ch === '(') pDepth++
    else if (ch === ')') pDepth = Math.max(0, pDepth - 1)
    else if (ch === ':' && bDepth === 0 && pDepth === 0) {
      colonIdx = i
      break
    }
  }

  if (colonIdx === 0) {
    return `${head}[${scopeAttr}]${tail}`
  }
  if (colonIdx > 0) {
    return `${head}${tail.slice(0, colonIdx)}[${scopeAttr}]${tail.slice(colonIdx)}`
  }
  return `${head}${tail}[${scopeAttr}]`
}

/**
 * 为 CSS 规则注入 [data-v-xxxxxxxx] 作用域属性（跳过 @keyframes / @font-face 等非 DOM 规则）
 */
export function scopeCssSelectors(css: string, scopeAttr: string): string {
  if (!css || !scopeAttr) return css

  let result = ''
  let i = 0
  const len = css.length

  while (i < len) {
    // 跳过空白与注释
    if (/\s/.test(css[i])) {
      result += css[i]
      i++
      continue
    }
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      const close = end === -1 ? len : end + 2
      result += css.slice(i, close)
      i = close
      continue
    }

    // 读取前导文本直到 { 或 ;
    let headerEnd = -1
    let quote: '"' | "'" | null = null
    for (let j = i; j < len; j++) {
      const ch = css[j]
      if (quote) {
        if (ch === quote && css[j - 1] !== '\\') quote = null
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        continue
      }
      if (ch === '{' || ch === ';') {
        headerEnd = j
        break
      }
    }

    if (headerEnd === -1) {
      result += css.slice(i)
      break
    }

    if (css[headerEnd] === ';') {
      result += css.slice(i, headerEnd + 1)
      i = headerEnd + 1
      continue
    }

    const header = css.slice(i, headerEnd).trim()
    // 匹配对应的闭合 }
    let depth = 1
    let bodyEnd = len
    let q: '"' | "'" | null = null
    for (let j = headerEnd + 1; j < len; j++) {
      const ch = css[j]
      if (q) {
        if (ch === q && css[j - 1] !== '\\') q = null
        continue
      }
      if (ch === '"' || ch === "'") {
        q = ch
        continue
      }
      if (ch === '/' && css[j + 1] === '*') {
        const ce = css.indexOf('*/', j + 2)
        j = ce === -1 ? len : ce + 1
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          bodyEnd = j
          break
        }
      }
    }

    const body = css.slice(headerEnd + 1, bodyEnd)
    i = bodyEnd + 1

    if (header.startsWith('@')) {
      const lowerHeader = header.toLowerCase()
      if (
        lowerHeader.startsWith('@media') ||
        lowerHeader.startsWith('@supports') ||
        lowerHeader.startsWith('@layer') ||
        lowerHeader.startsWith('@container')
      ) {
        result += `${header} {${scopeCssSelectors(body, scopeAttr)}}`
      } else {
        // @keyframes / @font-face / @property 等直接保留
        result += `${header} {${body}}`
      }
      continue
    }

    const scopedList = splitTopLevelSelectors(header)
      .map((sel) => scopeSingleSelector(sel, scopeAttr))
      .join(', ')
    result += `${scopedList} {${body}}`
  }

  return result
}

function stripSimpleTypeScriptSyntax(code: string): string {
  // 移除顶层 interface / type 声明与常见泛型调用参数
  let out = code
    .replace(/^\s*(?:export\s+)?interface\s+[A-Za-z_$][\w$]*(?:<[^>]*>)?\s*\{[\s\S]*?\}\s*;?/gm, '')
    .replace(/^\s*(?:export\s+)?type\s+[A-Za-z_$][\w$]*(?:<[^>]*>)?\s*=\s*[^;\n]+;?/gm, '')
  // 去掉 ref<...>( / reactive<...>( / computed<...>( / defineProps<...>( 泛型尖括号
  out = out.replace(
    /\b(ref|shallowRef|reactive|computed|defineProps|defineEmits)<[^()\n]+>\s*\(/g,
    '$1(',
  )
  // 处理 as Type 断言（限定常见单词或联合形式，不影响正常字符串）
  out = out.replace(/\s+as\s+(?:const|[A-Z][A-Za-z0-9_$<>\[\]|&\s]*)(?=[,;\)\]\n])/g, '')
  return out
}

function parseImportStatement(stmt: string): ScriptImportRecord {
  const isTypeOnly = /^\s*import\s+type\b/.test(stmt)
  const specMatch = /from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/.exec(stmt)
  const specifier = specMatch ? specMatch[1] || specMatch[2] : ''
  const namedBindings: Array<{ imported: string; local: string }> = []
  let defaultBinding: string | null = null
  let namespaceBinding: string | null = null

  const withoutImport = stmt
    .replace(/^\s*import\s+(?:type\s+)?/, '')
    .replace(/\s*from\s+['"][^'"]+['"]\s*;?\s*$/, '')
    .trim()

  if (withoutImport && !withoutImport.startsWith("'") && !withoutImport.startsWith('"')) {
    const braceMatch = /\{([\s\S]*?)\}/.exec(withoutImport)
    if (braceMatch) {
      const inner = braceMatch[1]
      for (const item of inner.split(',')) {
        const cleaned = item.replace(/^\s*type\s+/, '').trim()
        if (!cleaned) continue
        const asParts = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(cleaned)
        if (asParts) {
          namedBindings.push({ imported: asParts[1], local: asParts[2] })
        } else {
          namedBindings.push({ imported: cleaned, local: cleaned })
        }
      }
    }

    const nsMatch = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(withoutImport)
    if (nsMatch) {
      namespaceBinding = nsMatch[1]
    }

    const beforeClause = withoutImport.split(/[,{]/)[0].trim()
    if (beforeClause && !beforeClause.startsWith('*') && !beforeClause.startsWith('{')) {
      defaultBinding = beforeClause
    }
  }

  return {
    raw: stmt,
    specifier,
    namedBindings,
    defaultBinding,
    namespaceBinding,
    isTypeOnly,
  }
}

/**
 * 轻量转换 Vue 3 <script setup>：抽取 import 依赖并收集顶层声明标识符供模板绑定
 */
export function transformScriptSetup(scriptSetup: string, usesLangTs = false): TransformedScriptSetup {
  if (!scriptSetup || !scriptSetup.trim()) {
    return {
      imports: [],
      setupBody: '',
      exposedIdentifiers: [],
      usesProps: false,
      usesEmits: false,
    }
  }

  const imports: ScriptImportRecord[] = []
  let body = scriptSetup

  // 匹配完整 ES import 语句（包含多行解构 import）
  const importRegex =
    /^[ \t]*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+['"][^'"]+['"]|['"][^'"]+['"])\s*;?[ \t]*$/gm

  body = body.replace(importRegex, (match) => {
    imports.push(parseImportStatement(match))
    return ''
  })

  if (usesLangTs) {
    body = stripSimpleTypeScriptSyntax(body)
  } else {
    // 即使未显式写 lang="ts"，也容错剥离 ref<string>(...) 这类简单泛型
    body = body.replace(
      /\b(ref|shallowRef|reactive|computed)<[^()\n]+>\s*\(/g,
      '$1(',
    )
  }

  const usesProps = /\bdefineProps\b/.test(body)
  const usesEmits = /\bdefineEmits\b/.test(body)

  // 将编译期宏替换成运行时安全参数映射
  body = body
    .replace(/\bwithDefaults\s*\(\s*defineProps(?:\s*\([^)]*\))?\s*,[\s\S]*?\)/g, '__props')
    .replace(/\bdefineProps\s*(?:<[^>]*>)?\s*\([^)]*\)/g, '__props')
    .replace(/\bdefineEmits\s*(?:<[^>]*>)?\s*\([^)]*\)/g, '__emit')
    .replace(/\bdefineExpose\s*\([^)]*\)\s*;?/g, '')

  const exposed = new Set<string>()

  // 收集顶层 const / let / var 声明
  const varDeclRegex = /^(?:const|let|var)\s+(.+?)(?==|;|$)/gm
  let vm: RegExpExecArray | null
  while ((vm = varDeclRegex.exec(body)) !== null) {
    const lhs = vm[1].trim()
    if (lhs.startsWith('{') && lhs.endsWith('}')) {
      const inner = lhs.slice(1, -1)
      for (const seg of inner.split(',')) {
        const clean = seg.trim().replace(/=.*$/, '').trim()
        if (!clean) continue
        const colonIdx = clean.indexOf(':')
        const id = (colonIdx >= 0 ? clean.slice(colonIdx + 1) : clean).trim()
        if (/^[A-Za-z_$][\w$]*$/.test(id)) exposed.add(id)
      }
    } else if (lhs.startsWith('[') && lhs.endsWith(']')) {
      const inner = lhs.slice(1, -1)
      for (const seg of inner.split(',')) {
        const id = seg.trim().replace(/=.*$/, '').trim()
        if (/^[A-Za-z_$][\w$]*$/.test(id)) exposed.add(id)
      }
    } else {
      const id = lhs.split(':')[0].trim()
      if (/^[A-Za-z_$][\w$]*$/.test(id)) exposed.add(id)
    }
  }

  // 收集顶层 function / async function 声明
  const fnDeclRegex = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm
  let fm: RegExpExecArray | null
  while ((fm = fnDeclRegex.exec(body)) !== null) {
    exposed.add(fm[1])
  }

  // 将非 vue 核心的本地/外部导入标识符暴露给模板使用（如子组件或工具函数）
  for (const imp of imports) {
    if (imp.isTypeOnly || imp.specifier === 'vue') continue
    if (imp.defaultBinding) exposed.add(imp.defaultBinding)
    if (imp.namespaceBinding) exposed.add(imp.namespaceBinding)
    for (const b of imp.namedBindings) {
      exposed.add(b.local)
    }
  }

  return {
    imports,
    setupBody: body.trim(),
    exposedIdentifiers: Array.from(exposed),
    usesProps,
    usesEmits,
  }
}

export function resolveRelativeStudioPath(fromFile: string, specifier: string): string {
  const normalizedSpec = (specifier || '').replace(/\\/g, '/')
  const fromNorm = normalizeStudioPath(fromFile)
  const dirParts = fromNorm.split('/').slice(0, -1)
  const specParts = normalizedSpec.split('/')
  // 以 / 开头的站内根路径从虚拟工程根目录解析，而非当前子目录
  const stack = normalizedSpec.startsWith('/') ? [] : [...dirParts]

  for (const part of specParts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0) stack.pop()
    } else {
      stack.push(part)
    }
  }
  return stack.join('/')
}

function isExternalBareOrUrlSpecifier(specifier: string): boolean {
  return !specifier.startsWith('./') && !specifier.startsWith('../') && !specifier.startsWith('/')
}

function isHttpUrl(specifier: string): boolean {
  return /^https?:\/\//i.test(specifier)
}

/**
 * 分析 VFS 中所有 .vue 文件的依赖项，归类为 compiled_sfc / resolved_local / resolved_cdn / missing_external
 */
export function analyzeVueSfcDependencies(
  files: StudioVirtualFile[],
  cdnMappings: Record<string, string> = {},
): StudioDependencyItem[] {
  const fileMap = new Map<string, StudioVirtualFile>()
  for (const file of files) {
    fileMap.set(normalizeStudioPath(file.path), file)
  }

  const items: StudioDependencyItem[] = []
  for (const file of files) {
    if (!normalizeStudioPath(file.path).toLowerCase().endsWith('.vue')) continue
    const normPath = normalizeStudioPath(file.path)
    items.push({
      id: `sfc:${normPath}`,
      rawSpecifier: normPath,
      sourceFile: normPath,
      kind: 'vue-sfc',
      status: 'compiled_sfc',
      resolvedTarget: normPath,
      message: '浏览器端离线 Vue 3 SFC 编译器就绪',
    })

    const parsed = parseVueSfc(file.content)
    const scriptText = [parsed.scriptSetup, parsed.script].filter(Boolean).join('\n')
    const transformed = transformScriptSetup(scriptText)

    for (const imp of transformed.imports) {
      if (imp.isTypeOnly || !imp.specifier) continue
      const spec = imp.specifier

      if (spec === 'vue') {
        items.push({
          id: `vue-runtime:${normPath}`,
          rawSpecifier: 'vue',
          sourceFile: normPath,
          kind: 'esm',
          status: 'compiled_sfc',
          resolvedTarget: 'vue/dist/vue.esm-browser.prod.js',
          message: '内置离线 Vue 3 运行时',
        })
        continue
      }

      if (!isExternalBareOrUrlSpecifier(spec)) {
        const resolved = resolveRelativeStudioPath(normPath, spec)
        const target =
          fileMap.get(resolved) ||
          fileMap.get(`${resolved}.vue`) ||
          fileMap.get(`${resolved}.js`) ||
          fileMap.get(`${resolved}.ts`)
        if (target) {
          items.push({
            id: `local:${normPath}:${spec}`,
            rawSpecifier: spec,
            sourceFile: normPath,
            kind: spec.endsWith('.css') ? 'stylesheet' : spec.endsWith('.vue') ? 'vue-sfc' : 'esm',
            status: 'resolved_local',
            resolvedTarget: normalizeStudioPath(target.path),
          })
        } else {
          items.push({
            id: `missing:${normPath}:${spec}`,
            rawSpecifier: spec,
            sourceFile: normPath,
            kind: spec.endsWith('.css') ? 'stylesheet' : 'esm',
            status: 'missing_external',
            message: `未在工作区找到相对模块：${spec}`,
          })
        }
        continue
      }

      if (isHttpUrl(spec)) {
        items.push({
          id: `cdn:${normPath}:${spec}`,
          rawSpecifier: spec,
          sourceFile: normPath,
          kind: 'esm',
          status: 'resolved_cdn',
          cdnUrl: spec,
        })
      } else if (cdnMappings[spec]) {
        items.push({
          id: `cdn:${normPath}:${spec}`,
          rawSpecifier: spec,
          sourceFile: normPath,
          kind: 'esm',
          status: 'resolved_cdn',
          cdnUrl: cdnMappings[spec],
          message: `已映射到 ${cdnMappings[spec]}`,
        })
      } else {
        items.push({
          id: `missing:${normPath}:${spec}`,
          rawSpecifier: spec,
          sourceFile: normPath,
          kind: 'esm',
          status: 'missing_external',
          message: `外部依赖 ${spec} 尚未匹配本地文件或 CDN 映射`,
        })
      }
    }
  }

  return items
}

function toBase64Utf8(text: string): string {
  if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(text)
    let binary = ''
    const chunkSize = 0x8000
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
    }
    return btoa(binary)
  }
  const maybeBuffer = (globalThis as { Buffer?: { from: (s: string, enc: string) => { toString: (enc: string) => string } } }).Buffer
  if (maybeBuffer) {
    return maybeBuffer.from(text, 'utf8').toString('base64')
  }
  return ''
}

function escapeInlineScriptClosing(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script')
}

function buildVueNamedDestructure(imports: ScriptImportRecord[]): string[] {
  const bindings: string[] = []
  const seen = new Set<string>()
  const baseExports = ['defineComponent', 'createApp', 'ref', 'reactive', 'computed', 'watch', 'onMounted', 'onUnmounted']
  for (const name of baseExports) {
    seen.add(name)
    bindings.push(name)
  }

  for (const imp of imports) {
    if (imp.isTypeOnly || imp.specifier !== 'vue') continue
    for (const item of imp.namedBindings) {
      if (item.imported === item.local) {
        if (!seen.has(item.local)) {
          seen.add(item.local)
          bindings.push(item.local)
        }
      } else {
        const entry = `${item.imported}: ${item.local}`
        if (!seen.has(entry)) {
          seen.add(entry)
          bindings.push(entry)
        }
      }
    }
  }
  return bindings
}

interface CompiledSingleSfc {
  varName: string
  path: string
  scopeId: string
  cssText: string
  componentCode: string
  externalImports: Array<{ spec: string; bindingClause: string }>
}

function compileSingleSfcModule(
  file: StudioVirtualFile,
  varName: string,
  allFilesMap: Map<string, StudioVirtualFile>,
  sfcVarMap: Map<string, string>,
  cdnMappings: Record<string, string>,
  errors: string[],
): CompiledSingleSfc {
  const normPath = normalizeStudioPath(file.path)
  const parsed = parseVueSfc(file.content)
  if (parsed.errors.length > 0) {
    errors.push(...parsed.errors.map((e) => `${normPath}: ${e}`))
  }

  const scopeId = computeScopeId(normPath)
  const hasScopedStyle = parsed.styles.some((s) => s.scoped)
  const compiledTemplate = hasScopedStyle
    ? injectScopeAttrIntoTemplate(parsed.template, scopeId)
    : parsed.template

  const cssChunks: string[] = []
  for (const styleBlock of parsed.styles) {
    if (!styleBlock.content.trim()) continue
    cssChunks.push(styleBlock.scoped ? scopeCssSelectors(styleBlock.content, scopeId) : styleBlock.content)
  }

  const templateJson = escapeInlineScriptClosing(JSON.stringify(compiledTemplate || '<div></div>'))

  if (parsed.scriptSetup.trim()) {
    const usesTs = parsed.scriptSetupLang === 'ts' || parsed.scriptSetupLang === 'typescript'
    const transformed = transformScriptSetup(parsed.scriptSetup, usesTs)
    const registeredComponents: string[] = []
    const localInlines: string[] = []
    const externalImports: Array<{ spec: string; bindingClause: string }> = []

    for (const imp of transformed.imports) {
      if (imp.isTypeOnly || !imp.specifier) continue
      if (imp.specifier === 'vue') continue

      if (!isExternalBareOrUrlSpecifier(imp.specifier)) {
        const resolved = resolveRelativeStudioPath(normPath, imp.specifier)
        const resolvedVue = allFilesMap.has(resolved)
          ? resolved
          : allFilesMap.has(`${resolved}.vue`)
            ? `${resolved}.vue`
            : ''
        if (resolvedVue && sfcVarMap.has(resolvedVue)) {
          const childVar = sfcVarMap.get(resolvedVue)!
          if (imp.defaultBinding) {
            localInlines.push(`const ${imp.defaultBinding} = ${childVar};`)
            registeredComponents.push(imp.defaultBinding)
          }
        } else if (imp.specifier.endsWith('.css')) {
          const cssFile = allFilesMap.get(resolved)
          if (cssFile) cssChunks.push(cssFile.content)
        } else {
          const jsFile = allFilesMap.get(resolved) || allFilesMap.get(`${resolved}.js`)
          if (!jsFile) {
            errors.push(`${normPath}: 未找到本地模块 ${imp.specifier}`)
          }
        }
        continue
      }

      // 外部包仅当有 URL 或 cdnMappings 时生成 ESM import，防止整个模块脚本直接报错瘫痪
      const mappedUrl = isHttpUrl(imp.specifier) ? imp.specifier : cdnMappings[imp.specifier]
      if (mappedUrl) {
        const clauseParts: string[] = []
        if (imp.defaultBinding) clauseParts.push(imp.defaultBinding)
        if (imp.namespaceBinding) clauseParts.push(`* as ${imp.namespaceBinding}`)
        if (imp.namedBindings.length > 0) {
          clauseParts.push(
            `{ ${imp.namedBindings.map((b) => (b.imported === b.local ? b.local : `${b.imported} as ${b.local}`)).join(', ')} }`,
          )
        }
        if (clauseParts.length > 0) {
          externalImports.push({ spec: imp.specifier, bindingClause: clauseParts.join(', ') })
        }
      }
    }

    const vueDestructure = buildVueNamedDestructure(transformed.imports)
    const namespaceAliases = transformed.imports
      .filter((i) => !i.isTypeOnly && i.specifier === 'vue' && (i.namespaceBinding || i.defaultBinding))
      .map((i) => {
        const alias = i.namespaceBinding || i.defaultBinding
        return alias ? `const ${alias} = Vue;` : ''
      })
      .filter(Boolean)

    const returnKeys = transformed.exposedIdentifiers.join(', ')
    const setupBodyEscaped = escapeInlineScriptClosing(transformed.setupBody)
    const componentsClause =
      registeredComponents.length > 0 ? `components: { ${registeredComponents.join(', ')} },` : ''

    const componentCode = `
${localInlines.join('\n')}
const ${varName} = (() => {
  const { ${vueDestructure.join(', ')} } = Vue;
  ${namespaceAliases.join('\n  ')}
  return defineComponent({
    name: ${JSON.stringify(normPath.replace(/[^a-zA-Z0-9_-]/g, '_'))},
    ${componentsClause}
    template: ${templateJson},
    setup(__props, { emit: __emit }) {
      ${setupBodyEscaped}
      return { ${returnKeys} };
    }
  });
})();`.trim()

    return {
      varName,
      path: normPath,
      scopeId,
      cssText: cssChunks.join('\n'),
      componentCode,
      externalImports,
    }
  }

  // 非 <script setup> 的选项式 <script> 或纯模板组件
  const rawScript = parsed.script.trim()
  let optionsBlock = '{ }'
  if (rawScript) {
    const cleaned = rawScript.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*;?/gm, '').trim()
    if (/export\s+default\s+/.test(cleaned)) {
      optionsBlock = cleaned.replace(/export\s+default\s+/, 'const __sfcOpts = ')
    } else {
      optionsBlock = `const __sfcOpts = {};\n${cleaned}`
    }
  } else {
    optionsBlock = 'const __sfcOpts = {};'
  }

  const componentCode = `
const ${varName} = (() => {
  ${escapeInlineScriptClosing(optionsBlock)}
  return Vue.defineComponent(Object.assign({}, __sfcOpts, {
    template: ${templateJson}
  }));
})();`.trim()

  return {
    varName,
    path: normPath,
    scopeId,
    cssText: cssChunks.join('\n'),
    componentCode,
    externalImports: [],
  }
}

/**
 * 将包含 .vue SFC 的项目编译为可离线运行的完整 HTML 文档
 */
export async function compileVueSfcToHtml(
  files: StudioVirtualFile[],
  cdnMappings: Record<string, string> = {},
  runtimeCodeLoader: VueRuntimeCodeLoader = defaultVueRuntimeCodeLoader,
  entryFile?: string,
): Promise<{ html: string; dependencies: StudioDependencyItem[]; errors: string[] }> {
  const errors: string[] = []
  const fileMap = new Map<string, StudioVirtualFile>()
  for (const file of files) {
    fileMap.set(normalizeStudioPath(file.path), file)
  }

  const vueFiles = files.filter((f) => normalizeStudioPath(f.path).toLowerCase().endsWith('.vue'))
  if (vueFiles.length === 0) {
    return {
      html: '<!DOCTYPE html><html><body><p>未发现可编译的 .vue 文件</p></body></html>',
      dependencies: [],
      errors: ['未发现可编译的 .vue 文件'],
    }
  }

  // 确定根组件（优先匹配 entryFile、app.vue、App.vue）
  const normalizedEntry = entryFile ? normalizeStudioPath(entryFile) : ''
  const rootVueFile =
    vueFiles.find((f) => normalizeStudioPath(f.path) === normalizedEntry) ||
    vueFiles.find((f) => /(?:^|\/)app\.vue$/i.test(normalizeStudioPath(f.path))) ||
    vueFiles[0]

  const rootNormPath = normalizeStudioPath(rootVueFile.path)

  // 将子组件排在根组件之前编译，确保组件引用顺序正确
  const orderedVueFiles = [
    ...vueFiles.filter((f) => normalizeStudioPath(f.path) !== rootNormPath),
    rootVueFile,
  ]

  const sfcVarMap = new Map<string, string>()
  orderedVueFiles.forEach((f, idx) => {
    sfcVarMap.set(normalizeStudioPath(f.path), `__XcSfcComponent_${idx}__`)
  })

  const compiledModules: CompiledSingleSfc[] = []
  for (const vf of orderedVueFiles) {
    const p = normalizeStudioPath(vf.path)
    compiledModules.push(
      compileSingleSfcModule(vf, sfcVarMap.get(p)!, fileMap, sfcVarMap, cdnMappings, errors),
    )
  }

  const dependencies = analyzeVueSfcDependencies(files, cdnMappings)

  // 加载本地离线 Vue 3 完整浏览器编译器运行时（若失败则回退到 cdnMappings['vue'] 或默认 CDN）
  let runtimeCode = ''
  try {
    runtimeCode = await runtimeCodeLoader()
  } catch {
    runtimeCode = ''
  }

  const importMapEntries: Record<string, string> = {}
  if (runtimeCode && runtimeCode.trim()) {
    const b64 = toBase64Utf8(runtimeCode)
    if (b64) {
      importMapEntries.vue = `data:text/javascript;base64,${b64}`
    } else {
      importMapEntries.vue = `data:text/javascript;charset=utf-8,${encodeURIComponent(runtimeCode)}`
    }
  } else {
    importMapEntries.vue = cdnMappings.vue || DEFAULT_VUE_CDN_URL
  }

  for (const [pkg, url] of Object.entries(cdnMappings)) {
    if (pkg && url && pkg !== 'vue') {
      importMapEntries[pkg] = url
    }
  }

  const importMapScript = `<script type="importmap">\n${JSON.stringify({ imports: importMapEntries }, null, 2)}\n</script>`

  const combinedStyles = compiledModules
    .map((m) => (m.cssText.trim() ? `/* ${m.path} */\n${m.cssText}` : ''))
    .filter(Boolean)
    .join('\n\n')

  const styleTag = combinedStyles
    ? `<style data-xc-sfc-style="true">\n${combinedStyles}\n</style>`
    : ''

  const externalImportStatements = compiledModules
    .flatMap((m) => m.externalImports)
    .map((imp) => `import ${imp.bindingClause} from ${JSON.stringify(imp.spec)};`)
    .join('\n')

  const rootVarName = sfcVarMap.get(rootNormPath)!
  const mountModuleScript = `<script type="module" data-xc-sfc-runtime="true">
import * as Vue from 'vue';
${externalImportStatements}
${compiledModules.map((m) => m.componentCode).join('\n\n')}

const mountTarget = document.getElementById('app') || document.body;
if (mountTarget) {
  Vue.createApp(${rootVarName}).mount(mountTarget);
}
</script>`

  // 若存在显式 index.html 且作为入口引用了组件，则保留其结构并挂载；否则生成干净单页外壳
  const htmlEntry =
    normalizedEntry.endsWith('.html') || normalizedEntry.endsWith('.htm')
      ? fileMap.get(normalizedEntry)
      : fileMap.get('index.html')

  if (htmlEntry && normalizedEntry !== rootNormPath) {
    let doc = htmlEntry.content
    if (!/id=["']app["']/i.test(doc)) {
      doc = doc.replace(/<body([^>]*)>/i, '<body$1>\n  <div id="app"></div>')
    }
    if (/<\/head>/i.test(doc)) {
      doc = doc.replace(/<\/head>/i, `  ${importMapScript}\n  ${styleTag}\n</head>`)
    } else {
      doc = `${importMapScript}\n${styleTag}\n${doc}`
    }
    if (/<\/body>/i.test(doc)) {
      doc = doc.replace(/<\/body>/i, `  ${mountModuleScript}\n</body>`)
    } else {
      doc = `${doc}\n${mountModuleScript}`
    }
    return { html: doc, dependencies, errors }
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Vue 3 SFC 预览 - ${rootNormPath}</title>
  ${importMapScript}
  ${styleTag}
</head>
<body>
  <div id="app"></div>
  ${mountModuleScript}
</body>
</html>`

  return { html, dependencies, errors }
}
