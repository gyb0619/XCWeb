import type {
  ElementApiCallItem,
  SelectedElementContext,
  StudioVirtualFile,
} from '../types/uiStudio.ts'

interface ScriptUnit {
  sourceFile: string
  code: string
  lineOffset: number
}

interface IndexedFunction {
  name: string
  body: string
  sourceFile: string
  lineNumber: number
}

const GENERIC_CLASS_NAMES = new Set([
  'btn',
  'button',
  'card',
  'panel',
  'item',
  'active',
  'open',
  'show',
  'hidden',
  'disabled',
  'primary',
  'secondary',
  'sm',
  'xs',
  'md',
  'lg',
  'flex',
  'grid',
  'block',
  'inline',
  'row',
  'col',
  'wrap',
])

const IGNORED_CALLEE_NAMES = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'typeof',
  'function',
  'new',
  'fetch',
  'alert',
  'confirm',
  'prompt',
  'console',
  'Math',
  'JSON',
  'Object',
  'Array',
  'String',
  'Number',
  'Boolean',
  'Promise',
  'Date',
  'encodeURIComponent',
  'decodeURIComponent',
  'parseInt',
  'parseFloat',
  'setTimeout',
  'setInterval',
  'clearTimeout',
  'clearInterval',
  'requestAnimationFrame',
  'addEventListener',
  'querySelector',
  'querySelectorAll',
  'getElementById',
])

function extractBalancedBlock(source: string, openBraceIdx: number): { endIdx: number; body: string } {
  let depth = 0
  let inSingle = false
  let inDouble = false
  let inTemplate = false
  let inLineComment = false
  let inBlockComment = false

  for (let i = openBraceIdx; i < source.length; i++) {
    const ch = source[i]
    const next = source[i + 1] || ''
    const prev = source[i - 1] || ''

    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i++
      }
      continue
    }
    if (inSingle) {
      if (ch === "'" && prev !== '\\') inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === '"' && prev !== '\\') inDouble = false
      continue
    }
    if (inTemplate) {
      if (ch === '`' && prev !== '\\') inTemplate = false
      continue
    }

    if (ch === '/' && next === '/') {
      inLineComment = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i++
      continue
    }
    if (ch === "'") {
      inSingle = true
      continue
    }
    if (ch === '"') {
      inDouble = true
      continue
    }
    if (ch === '`') {
      inTemplate = true
      continue
    }
    if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        return { endIdx: i, body: source.slice(openBraceIdx + 1, i) }
      }
    }
  }

  return {
    endIdx: source.length - 1,
    body: source.slice(openBraceIdx + 1, Math.min(source.length, openBraceIdx + 8000)),
  }
}

function lineNumberAt(text: string, index: number, lineOffset = 0): number {
  let count = 1 + lineOffset
  const limit = Math.min(text.length, Math.max(0, index))
  for (let i = 0; i < limit; i++) {
    if (text[i] === '\n') count++
  }
  return count
}

function collectScriptUnits(files: StudioVirtualFile[]): ScriptUnit[] {
  const units: ScriptUnit[] = []
  for (const file of files) {
    const content = file.content || ''
    if (!content.trim()) continue

    if (file.kind === 'js') {
      units.push({ sourceFile: file.path, code: content, lineOffset: 0 })
      continue
    }

    if (file.kind === 'html' || file.kind === 'vue') {
      const scriptRe = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi
      let m: RegExpExecArray | null
      while ((m = scriptRe.exec(content)) !== null) {
        const inner = m[1] || ''
        if (!inner.trim()) continue
        const openTagEnd = content.indexOf('>', m.index) + 1
        units.push({
          sourceFile: file.path,
          code: inner,
          lineOffset: lineNumberAt(content, openTagEnd, 0) - 1,
        })
      }
    }
  }
  return units
}

function collectBaseUrlMap(units: ScriptUnit[]): Map<string, string> {
  const map = new Map<string, string>()
  const assignRe =
    /(?:\b(?:const|let|var)\s+|[\w$.]+\.)?(baseURL|API_BASE|API_BASE_URL|BASE_URL|apiBase)\s*[:=]\s*['"`]([^'"`\s]+)['"`]/g

  for (const unit of units) {
    let m: RegExpExecArray | null
    while ((m = assignRe.exec(unit.code)) !== null) {
      const key = m[1]
      const val = m[2].replace(/\/+$/, '')
      if (val && !map.has(key)) {
        map.set(key, val)
      }
    }
  }
  return map
}

function indexNamedFunctions(units: ScriptUnit[]): Map<string, IndexedFunction> {
  const map = new Map<string, IndexedFunction>()
  const patterns: RegExp[] = [
    /(?:^|[;\n\s])(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm,
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*\([^)]*\)|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>)\s*\{/gm,
    /([A-Za-z_$][\w$]*)\s*:\s*(?:async\s+)?function\s*\([^)]*\)\s*\{/gm,
  ]

  for (const unit of units) {
    for (const re of patterns) {
      re.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = re.exec(unit.code)) !== null) {
        const fnName = m[1]
        if (!fnName || map.has(fnName)) continue
        const braceIdx = unit.code.indexOf('{', m.index)
        if (braceIdx < 0) continue
        const { body } = extractBalancedBlock(unit.code, braceIdx)
        map.set(fnName, {
          name: fnName,
          body,
          sourceFile: unit.sourceFile,
          lineNumber: lineNumberAt(unit.code, m.index, unit.lineOffset),
        })
      }
    }
  }
  return map
}

function resolveUrlExpression(rawExpr: string, baseUrls: Map<string, string>): string {
  const defaultBase =
    baseUrls.get('baseURL') ||
    baseUrls.get('API_BASE') ||
    baseUrls.get('API_BASE_URL') ||
    baseUrls.get('BASE_URL') ||
    '/api'

  let expr = (rawExpr || '').trim()
  if (!expr) return ''

  // 剥离单一外层括号
  if (expr.startsWith('(') && expr.endsWith(')')) {
    expr = expr.slice(1, -1).trim()
  }

  // 直接字符串或模板字面量
  if (/^['"`][\s\S]*['"`]$/.test(expr) && !expr.includes('+')) {
    let literal = expr.slice(1, -1).trim()
    literal = literal.replace(/\$\{([^}]+)\}/g, (_full, inner: string) => {
      const cleanInner = inner.trim()
      if (/baseURL/i.test(cleanInner)) return baseUrls.get('baseURL') || defaultBase
      if (/API_BASE|BASE_URL/i.test(cleanInner)) return defaultBase
      const tailProp = cleanInner.split('.').pop()?.replace(/\([^)]*\)$/, '').trim() || 'param'
      return `{${tailProp}}`
    })
    return literal
  }

  // 拼接表达式，如 API_CONFIG.baseURL + '/auth/login' + ...
  const parts = expr.split(/\s*\+\s*/)
  const resolvedParts: string[] = []
  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (!part) continue
    if (/^['"`][\s\S]*['"`]$/.test(part)) {
      resolvedParts.push(part.slice(1, -1))
      continue
    }
    if (/baseURL/i.test(part)) {
      resolvedParts.push(baseUrls.get('baseURL') || defaultBase)
      continue
    }
    if (/API_BASE|BASE_URL|apiBase/i.test(part)) {
      resolvedParts.push(defaultBase)
      continue
    }
    const cleanVar = part.replace(/^encodeURIComponent\((.*)\)$/, '$1').trim()
    const simpleName = cleanVar.split('.').pop()?.replace(/[^A-Za-z0-9_]/g, '') || 'param'
    resolvedParts.push(`{${simpleName}}`)
  }

  let joined = resolvedParts.join('').trim()
  joined = joined.replace(/^([a-z]+:)?\/\/|^/, (m) => m)
  joined = joined.replace(/([^:]\/)\/+/g, '$1')
  return joined
}

function inferMethodFromChunk(chunk: string): string {
  const axiosMethod = /(?:axios|http)\.(get|post|put|patch|delete|head|options)\s*\(/i.exec(chunk)
  if (axiosMethod) return axiosMethod[1].toUpperCase()

  const propMethod = /\bmethod\s*:\s*['"`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)['"`]/i.exec(chunk)
  if (propMethod) return propMethod[1].toUpperCase()

  return 'GET'
}

interface ExtractedCall {
  method: string
  url: string
  snippet: string
  relLineOffset: number
}

function extractNetworkCallsFromCode(
  code: string,
  baseUrls: Map<string, string>,
): ExtractedCall[] {
  const results: ExtractedCall[] = []
  if (!code) return results

  const callStartRe =
    /(?:\b(?:fetch|fetchWithRetry|api|apiRequest|request|httpClient)\s*\(|\$\s*\.\s*ajax\s*\(|\b(?:axios|http)\s*\.\s*(get|post|put|patch|delete)\s*\(|\.\s*open\s*\(\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`]\s*,)/gi

  let m: RegExpExecArray | null
  while ((m = callStartRe.exec(code)) !== null) {
    const snippetSlice = code.slice(m.index, Math.min(code.length, m.index + 320))
    const openParenIdx = m[0].indexOf('(')
    const afterParen = snippetSlice.slice(openParenIdx + 1)

    // XHR .open(method, url)
    if (m[2]) {
      const urlArgMatch = /^\s*([^,)]+)/.exec(afterParen)
      const url = urlArgMatch ? resolveUrlExpression(urlArgMatch[1], baseUrls) : ''
      if (url && !/^data:|^blob:/i.test(url)) {
        results.push({
          method: m[2].toUpperCase(),
          url,
          snippet: snippetSlice.split('\n')[0].trim().slice(0, 140),
          relLineOffset: lineNumberAt(code, m.index, 0) - 1,
        })
      }
      continue
    }

    // $.ajax({ url, type/method }) 或 axios({ url, method })
    if (/^\s*\{/.test(afterParen)) {
      const urlProp = /\burl\s*:\s*([^,\n}]+)/i.exec(snippetSlice)
      const url = urlProp ? resolveUrlExpression(urlProp[1], baseUrls) : ''
      const methodProp = /\b(?:method|type)\s*:\s*['"`]([A-Za-z]+)['"`]/i.exec(snippetSlice)
      if (url) {
        results.push({
          method: (methodProp ? methodProp[1] : 'GET').toUpperCase(),
          url,
          snippet: snippetSlice.split('\n')[0].trim().slice(0, 140),
          relLineOffset: lineNumberAt(code, m.index, 0) - 1,
        })
      }
      continue
    }

    // fetch(url, init) / axios.post(url, body) / apiRequest(url, opts)
    const commaOrEndIdx = findFirstTopLevelArgEnd(afterParen)
    const firstArg = afterParen.slice(0, commaOrEndIdx).trim()
    if (!firstArg) continue

    let url = resolveUrlExpression(firstArg, baseUrls)
    // 若传入局部变量 url，向上回溯 var url = ...
    if (/^[A-Za-z_$][\w$]*$/.test(firstArg)) {
      const backSlice = code.slice(Math.max(0, m.index - 600), m.index)
      const declRe = new RegExp(`(?:const|let|var)\\s+${firstArg}\\s*=\\s*([^;\\n]+)`, 'g')
      let dm: RegExpExecArray | null
      let lastDecl = ''
      while ((dm = declRe.exec(backSlice)) !== null) {
        lastDecl = dm[1]
      }
      if (lastDecl) {
        url = resolveUrlExpression(lastDecl, baseUrls)
      }
    }

    if (!url || /^[A-Za-z_$][\w$]*$/.test(url)) {
      continue
    }
    if (!url.includes('/') && !url.includes('http')) {
      continue
    }

    const method = m[1] ? m[1].toUpperCase() : inferMethodFromChunk(snippetSlice)
    results.push({
      method,
      url,
      snippet: snippetSlice.split('\n')[0].trim().slice(0, 140),
      relLineOffset: lineNumberAt(code, m.index, 0) - 1,
    })
  }

  return results
}

function findFirstTopLevelArgEnd(argText: string): number {
  let parenDepth = 0
  let braceDepth = 0
  let inSingle = false
  let inDouble = false
  let inTemplate = false

  for (let i = 0; i < argText.length; i++) {
    const ch = argText[i]
    const prev = argText[i - 1] || ''
    if (inSingle) {
      if (ch === "'" && prev !== '\\') inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === '"' && prev !== '\\') inDouble = false
      continue
    }
    if (inTemplate) {
      if (ch === '`' && prev !== '\\') inTemplate = false
      continue
    }
    if (ch === "'") {
      inSingle = true
      continue
    }
    if (ch === '"') {
      inDouble = true
      continue
    }
    if (ch === '`') {
      inTemplate = true
      continue
    }
    if (ch === '(') parenDepth++
    else if (ch === ')') {
      if (parenDepth === 0 && braceDepth === 0) return i
      parenDepth = Math.max(0, parenDepth - 1)
    } else if (ch === '{') braceDepth++
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1)
    else if (ch === ',' && parenDepth === 0 && braceDepth === 0) {
      return i
    }
  }
  return Math.min(argText.length, 180)
}

function extractCalledFunctionNames(code: string, fnMap: Map<string, IndexedFunction>): string[] {
  const names: string[] = []
  const re = /\b([A-Za-z_$][\w$]*)\s*\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code)) !== null) {
    const name = m[1]
    if (!IGNORED_CALLEE_NAMES.has(name) && fnMap.has(name) && !names.includes(name)) {
      names.push(name)
    }
  }
  return names
}

function buildElementMatchTokens(element: SelectedElementContext): string[] {
  const tokens = new Set<string>()
  if (element.idAttr) tokens.add(element.idAttr)
  for (const ancId of element.ancestorInteractiveIds || []) {
    if (ancId) tokens.add(ancId)
  }
  for (const cls of element.classList || []) {
    if (cls && !GENERIC_CLASS_NAMES.has(cls) && cls.length >= 4) {
      tokens.add(cls)
    }
  }
  return Array.from(tokens)
}

/**
 * 静态分析选中 DOM 元素绑定的事件处理器及调用链中的 HTTP 接口请求
 */
export function analyzeElementApiCalls(
  element: SelectedElementContext | null,
  files: StudioVirtualFile[],
): ElementApiCallItem[] {
  if (!element || !files || files.length === 0) return []

  const units = collectScriptUnits(files)
  const baseUrls = collectBaseUrlMap(units)
  const fnMap = indexNamedFunctions(units)
  const calls: ElementApiCallItem[] = []
  const seenKeys = new Set<string>()

  const pushCall = (item: ElementApiCallItem) => {
    const dedupKey = `${item.method}@@${item.url}`
    if (seenKeys.has(dedupKey)) return
    seenKeys.add(dedupKey)
    calls.push(item)
  }

  // 1. 表单直接 action 属性
  if (element.formAction) {
    const method = (element.formMethod || 'GET').toUpperCase()
    const cleanUrl = element.formAction.trim()
    if (cleanUrl && cleanUrl !== '#') {
      pushCall({
        id: `static_form_${method}_${cleanUrl}`,
        method,
        url: cleanUrl,
        source: 'static',
        handlerName: '<form action>',
      })
    }
  }

  // 待深度追踪的根代码片段队列（函数体或事件监听器回调）
  const queue: Array<{
    code: string
    handlerName: string
    sourceFile: string
    baseLine: number
    depth: number
  }> = []
  const visitedFn = new Set<string>()

  // 2. 内联事件属性，如 onclick="handleSubmit()" / Vue @click="fetchList"
  for (const [attrName, expr] of Object.entries(element.inlineHandlers || {})) {
    const inlineCode = (expr || '').trim()
    if (!inlineCode) continue

    const directCalls = extractNetworkCallsFromCode(inlineCode, baseUrls)
    for (const c of directCalls) {
      pushCall({
        id: `static_inline_${c.method}_${c.url}`,
        method: c.method,
        url: c.url,
        source: 'static',
        handlerName: `${attrName}="..."`,
        snippet: c.snippet,
      })
    }

    for (const callee of extractCalledFunctionNames(inlineCode, fnMap)) {
      if (visitedFn.has(callee)) continue
      visitedFn.add(callee)
      const fn = fnMap.get(callee)!
      queue.push({
        code: fn.body,
        handlerName: fn.name,
        sourceFile: fn.sourceFile,
        baseLine: fn.lineNumber,
        depth: 0,
      })
    }
  }

  // 3. 在 JS / HTML <script> 中检索对元素 ID、交互祖先 ID 或语义类名的事件绑定
  const tokens = buildElementMatchTokens(element)
  for (const unit of units) {
    for (const token of tokens) {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const bindingRe = new RegExp(
        `(?:querySelector(?:All)?\\s*\\(\\s*['"\`][^'"\`]*#?${escaped}[^'"\`]*['"\`]|getElementById\\s*\\(\\s*['"\`]${escaped}['"\`]|\\$\\s*\\(\\s*['"\`][^'"\`]*#?${escaped}[^'"\`]*['"\`]|closest\\s*\\(\\s*['"\`][^'"\`]*${escaped}[^'"\`]*['"\`])`,
        'g',
      )
      let bm: RegExpExecArray | null
      while ((bm = bindingRe.exec(unit.code)) !== null) {
        const afterMatch = unit.code.slice(bm.index, Math.min(unit.code.length, bm.index + 360))
        // 检查是否是直接调用或绑定了事件回调
        if (!/(?:addEventListener|\.on[a-z]+\s*=|onClick|click|submit|change)/i.test(afterMatch)) {
          continue
        }
        const bindLine = lineNumberAt(unit.code, bm.index, unit.lineOffset)

        // 形态 A: addEventListener('click', fnName) 或 .onclick = fnName
        const namedHandlerMatch =
          /(?:addEventListener\s*\(\s*['"`][a-z]+['"`]\s*,\s*([A-Za-z_$][\w$]*)|\.on[a-z]+\s*=\s*([A-Za-z_$][\w$]*))/.exec(
            afterMatch,
          )
        const refFnName = namedHandlerMatch ? (namedHandlerMatch[1] || namedHandlerMatch[2]) : ''
        if (refFnName && fnMap.has(refFnName) && !visitedFn.has(refFnName)) {
          visitedFn.add(refFnName)
          const fn = fnMap.get(refFnName)!
          queue.push({
            code: fn.body,
            handlerName: fn.name,
            sourceFile: fn.sourceFile,
            baseLine: fn.lineNumber,
            depth: 0,
          })
          continue
        }

        // 形态 B: 内联匿名回调 function() { ... } 或 () => { ... }
        const openBraceOffset = afterMatch.indexOf('{')
        if (openBraceOffset >= 0 && openBraceOffset < 180) {
          const { body } = extractBalancedBlock(unit.code, bm.index + openBraceOffset)
          queue.push({
            code: body,
            handlerName: `#${token} 事件回调`,
            sourceFile: unit.sourceFile,
            baseLine: bindLine,
            depth: 0,
          })
        }
      }
    }
  }

  // 4. 若元素所在脚本本身就是围绕该元素所在函数（仅当存在显式事件绑定才进一步下钻，深度<=3）
  while (queue.length > 0) {
    const item = queue.shift()!
    const found = extractNetworkCallsFromCode(item.code, baseUrls)
    for (const c of found) {
      pushCall({
        id: `static_${c.method}_${c.url}`,
        method: c.method,
        url: c.url,
        source: 'static',
        handlerName: item.handlerName,
        sourceFile: item.sourceFile,
        lineNumber: item.baseLine + c.relLineOffset,
        snippet: c.snippet,
      })
    }

    if (item.depth < 3) {
      for (const nextFnName of extractCalledFunctionNames(item.code, fnMap)) {
        if (visitedFn.has(nextFnName)) continue
        visitedFn.add(nextFnName)
        const nextFn = fnMap.get(nextFnName)!
        queue.push({
          code: nextFn.body,
          handlerName: `${item.handlerName} -> ${nextFn.name}`,
          sourceFile: nextFn.sourceFile,
          baseLine: nextFn.lineNumber,
          depth: item.depth + 1,
        })
      }
    }
  }

  return calls
}
