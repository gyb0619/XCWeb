import type {
  StudioDependencyItem,
  StudioStyleOverrideRule,
  StudioVirtualFile,
} from '../types/uiStudio.ts'
import {
  buildStudioInspectorScript,
  buildStudioSandboxRuntimeShim,
} from './uiStudioBridge.ts'
import { compileOverrideRulesToCss } from './uiStudioPatch.ts'
import {
  analyzeVueSfcDependencies,
  compileVueSfcToHtml,
  defaultVueRuntimeCodeLoader,
  resolveRelativeStudioPath,
  type VueRuntimeCodeLoader,
} from './uiStudioSfcCompiler.ts'
import { normalizeStudioPath } from './uiStudioTemplates.ts'

export interface CompileStudioProjectParams {
  files: StudioVirtualFile[]
  entryFile: string
  bridgeToken: string
  overrideRules?: StudioStyleOverrideRule[]
  cdnMappings?: Record<string, string>
  isDark?: boolean
  runtimeCodeLoader?: VueRuntimeCodeLoader
}

export interface CompileStudioProjectResult {
  srcdoc: string
  dependencies: StudioDependencyItem[]
  compileError: string | null
}

const SKIP_NODE_INJECTION_TAGS = new Set([
  'html',
  'head',
  'title',
  'meta',
  'link',
  'style',
  'script',
  'noscript',
  'template',
  'body',
])

function isHttpOrDataUrl(ref: string): boolean {
  const trimmed = (ref || '').trim().toLowerCase()
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:')
  )
}

function isExternalBareSpecifier(spec: string): boolean {
  const trimmed = (spec || '').trim()
  return !trimmed.startsWith('./') && !trimmed.startsWith('../') && !trimmed.startsWith('/') && !isHttpOrDataUrl(trimmed)
}

function stripQueryAndHash(ref: string): string {
  return ref.split('?')[0].split('#')[0]
}

function parseTagAttrs(tagText: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(tagText)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
  }
  return attrs
}

function findAngleClose(source: string, openIdx: number): number {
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

function buildFileLookupMap(files: StudioVirtualFile[]): Map<string, StudioVirtualFile> {
  const map = new Map<string, StudioVirtualFile>()
  for (const f of files) {
    map.set(normalizeStudioPath(f.path), f)
  }
  return map
}

function extractCssImports(cssContent: string): string[] {
  const imports: string[] = []
  const re = /@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])\s*[^;]*;/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(cssContent)) !== null) {
    const spec = (m[1] || m[2] || '').trim()
    if (spec) imports.push(spec)
  }
  return imports
}

function extractJsModuleImports(jsContent: string): string[] {
  const specs: string[] = []
  const re = /(?:^|[\s;])import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(jsContent)) !== null) {
    if (m[1]) specs.push(m[1].trim())
  }
  return specs
}

function parseInlineImportMap(html: string): Record<string, string> {
  const merged: Record<string, string> = {}
  const re = /<script\b[^>]*type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim()) as { imports?: Record<string, string> }
      if (parsed && parsed.imports && typeof parsed.imports === 'object') {
        Object.assign(merged, parsed.imports)
      }
    } catch {
      // 忽略无效 importmap JSON
    }
  }
  return merged
}

/**
 * 扫描 HTML、CSS、JS 与 Vue SFC 依赖，输出四态状态清单：
 * resolved_local | resolved_cdn | compiled_sfc | missing_external
 */
export function analyzeStudioDependencies(
  files: StudioVirtualFile[],
  entryFile: string,
  cdnMappings: Record<string, string> = {},
): StudioDependencyItem[] {
  const fileMap = buildFileLookupMap(files)
  const items: StudioDependencyItem[] = []
  const seenIds = new Set<string>()

  const pushUnique = (item: StudioDependencyItem) => {
    if (seenIds.has(item.id)) return
    seenIds.add(item.id)
    items.push(item)
  }

  const normEntry = normalizeStudioPath(entryFile)
  const htmlFiles = files.filter((f) => f.kind === 'html')
  const orderedHtml = [
    ...htmlFiles.filter((f) => normalizeStudioPath(f.path) === normEntry),
    ...htmlFiles.filter((f) => normalizeStudioPath(f.path) !== normEntry),
  ]

  const resolveCssTreeDeps = (cssFile: StudioVirtualFile, visited: Set<string>) => {
    const cssNorm = normalizeStudioPath(cssFile.path)
    if (visited.has(cssNorm)) return
    visited.add(cssNorm)

    for (const rawSpec of extractCssImports(cssFile.content)) {
      const cleanSpec = stripQueryAndHash(rawSpec)
      if (isHttpOrDataUrl(rawSpec)) {
        pushUnique({
          id: `css-cdn:${cssNorm}:${rawSpec}`,
          rawSpecifier: rawSpec,
          sourceFile: cssNorm,
          kind: 'stylesheet',
          status: 'resolved_cdn',
          cdnUrl: rawSpec,
        })
        continue
      }
      const targetPath = resolveRelativeStudioPath(cssNorm, cleanSpec)
      const localTarget = fileMap.get(targetPath)
      if (localTarget) {
        pushUnique({
          id: `css-local:${cssNorm}:${rawSpec}`,
          rawSpecifier: rawSpec,
          sourceFile: cssNorm,
          kind: 'stylesheet',
          status: 'resolved_local',
          resolvedTarget: normalizeStudioPath(localTarget.path),
        })
        resolveCssTreeDeps(localTarget, visited)
      } else if (cdnMappings[rawSpec]) {
        pushUnique({
          id: `css-mapped:${cssNorm}:${rawSpec}`,
          rawSpecifier: rawSpec,
          sourceFile: cssNorm,
          kind: 'stylesheet',
          status: 'resolved_cdn',
          cdnUrl: cdnMappings[rawSpec],
        })
      } else {
        pushUnique({
          id: `css-miss:${cssNorm}:${rawSpec}`,
          rawSpecifier: rawSpec,
          sourceFile: cssNorm,
          kind: 'stylesheet',
          status: 'missing_external',
          message: `样式文件未找到：${rawSpec}`,
        })
      }
    }
  }

  for (const htmlFile of orderedHtml) {
    const htmlNorm = normalizeStudioPath(htmlFile.path)
    const htmlImportMap = { ...parseInlineImportMap(htmlFile.content), ...cdnMappings }

    // 扫描 <link rel="stylesheet" href="...">
    const linkRe = /<link\b([^>]*)>/gi
    let lm: RegExpExecArray | null
    while ((lm = linkRe.exec(htmlFile.content)) !== null) {
      const attrs = parseTagAttrs(lm[1])
      const rel = (attrs.rel || '').toLowerCase()
      const href = (attrs.href || '').trim()
      if (!href || (!rel.includes('stylesheet') && !stripQueryAndHash(href).toLowerCase().endsWith('.css'))) {
        continue
      }
      if (isHttpOrDataUrl(href)) {
        pushUnique({
          id: `link-cdn:${htmlNorm}:${href}`,
          rawSpecifier: href,
          sourceFile: htmlNorm,
          kind: 'stylesheet',
          status: 'resolved_cdn',
          cdnUrl: href,
        })
        continue
      }
      const cleanHref = stripQueryAndHash(href)
      const resolved = resolveRelativeStudioPath(htmlNorm, cleanHref)
      const localCss = fileMap.get(resolved)
      if (localCss) {
        pushUnique({
          id: `link-local:${htmlNorm}:${href}`,
          rawSpecifier: href,
          sourceFile: htmlNorm,
          kind: 'stylesheet',
          status: 'resolved_local',
          resolvedTarget: normalizeStudioPath(localCss.path),
        })
        resolveCssTreeDeps(localCss, new Set())
      } else if (htmlImportMap[href]) {
        pushUnique({
          id: `link-mapped:${htmlNorm}:${href}`,
          rawSpecifier: href,
          sourceFile: htmlNorm,
          kind: 'stylesheet',
          status: 'resolved_cdn',
          cdnUrl: htmlImportMap[href],
        })
      } else {
        pushUnique({
          id: `link-miss:${htmlNorm}:${href}`,
          rawSpecifier: href,
          sourceFile: htmlNorm,
          kind: 'stylesheet',
          status: 'missing_external',
          message: `未在工作区找到样式表：${href}`,
        })
      }
    }

    // 扫描 <script src="..."> 与内联 ESM import
    const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
    let sm: RegExpExecArray | null
    while ((sm = scriptRe.exec(htmlFile.content)) !== null) {
      const attrs = parseTagAttrs(sm[1])
      const src = (attrs.src || '').trim()
      const isModule = (attrs.type || '').toLowerCase() === 'module'

      if (src) {
        if (isHttpOrDataUrl(src)) {
          pushUnique({
            id: `script-cdn:${htmlNorm}:${src}`,
            rawSpecifier: src,
            sourceFile: htmlNorm,
            kind: isModule ? 'esm' : 'script',
            status: 'resolved_cdn',
            cdnUrl: src,
          })
          continue
        }
        const cleanSrc = stripQueryAndHash(src)
        const resolved = resolveRelativeStudioPath(htmlNorm, cleanSrc)
        const localJs = fileMap.get(resolved)
        if (localJs) {
          pushUnique({
            id: `script-local:${htmlNorm}:${src}`,
            rawSpecifier: src,
            sourceFile: htmlNorm,
            kind: localJs.kind === 'vue' ? 'vue-sfc' : isModule ? 'esm' : 'script',
            status: localJs.kind === 'vue' ? 'compiled_sfc' : 'resolved_local',
            resolvedTarget: normalizeStudioPath(localJs.path),
          })
          // 递归检查本地 JS 文件中的 ESM import
          for (const esmSpec of extractJsModuleImports(localJs.content)) {
            if (isHttpOrDataUrl(esmSpec)) {
              pushUnique({
                id: `esm-cdn:${localJs.path}:${esmSpec}`,
                rawSpecifier: esmSpec,
                sourceFile: normalizeStudioPath(localJs.path),
                kind: 'esm',
                status: 'resolved_cdn',
                cdnUrl: esmSpec,
              })
            } else if (!isExternalBareSpecifier(esmSpec)) {
              const target = resolveRelativeStudioPath(localJs.path, stripQueryAndHash(esmSpec))
              const matched = fileMap.get(target) || fileMap.get(`${target}.js`) || fileMap.get(`${target}.vue`)
              pushUnique({
                id: `esm-rel:${localJs.path}:${esmSpec}`,
                rawSpecifier: esmSpec,
                sourceFile: normalizeStudioPath(localJs.path),
                kind: matched?.kind === 'vue' ? 'vue-sfc' : 'esm',
                status: matched ? (matched.kind === 'vue' ? 'compiled_sfc' : 'resolved_local') : 'missing_external',
                resolvedTarget: matched ? normalizeStudioPath(matched.path) : undefined,
                message: matched ? undefined : `未找到相对模块：${esmSpec}`,
              })
            } else if (htmlImportMap[esmSpec]) {
              pushUnique({
                id: `esm-mapped:${localJs.path}:${esmSpec}`,
                rawSpecifier: esmSpec,
                sourceFile: normalizeStudioPath(localJs.path),
                kind: 'esm',
                status: 'resolved_cdn',
                cdnUrl: htmlImportMap[esmSpec],
              })
            } else {
              pushUnique({
                id: `esm-miss:${localJs.path}:${esmSpec}`,
                rawSpecifier: esmSpec,
                sourceFile: normalizeStudioPath(localJs.path),
                kind: 'esm',
                status: 'missing_external',
                message: `外部依赖 ${esmSpec} 尚未映射 CDN`,
              })
            }
          }
        } else if (htmlImportMap[src]) {
          pushUnique({
            id: `script-mapped:${htmlNorm}:${src}`,
            rawSpecifier: src,
            sourceFile: htmlNorm,
            kind: isModule ? 'esm' : 'script',
            status: 'resolved_cdn',
            cdnUrl: htmlImportMap[src],
          })
        } else {
          pushUnique({
            id: `script-miss:${htmlNorm}:${src}`,
            rawSpecifier: src,
            sourceFile: htmlNorm,
            kind: isModule ? 'esm' : 'script',
            status: 'missing_external',
            message: `未在工作区找到脚本：${src}`,
          })
        }
      } else if (isModule && sm[2].trim()) {
        for (const esmSpec of extractJsModuleImports(sm[2])) {
          if (isHttpOrDataUrl(esmSpec)) {
            pushUnique({
              id: `inline-esm-cdn:${htmlNorm}:${esmSpec}`,
              rawSpecifier: esmSpec,
              sourceFile: htmlNorm,
              kind: 'esm',
              status: 'resolved_cdn',
              cdnUrl: esmSpec,
            })
          } else if (!isExternalBareSpecifier(esmSpec)) {
            const target = resolveRelativeStudioPath(htmlNorm, stripQueryAndHash(esmSpec))
            const matched = fileMap.get(target) || fileMap.get(`${target}.js`) || fileMap.get(`${target}.vue`)
            pushUnique({
              id: `inline-esm-rel:${htmlNorm}:${esmSpec}`,
              rawSpecifier: esmSpec,
              sourceFile: htmlNorm,
              kind: matched?.kind === 'vue' ? 'vue-sfc' : 'esm',
              status: matched ? (matched.kind === 'vue' ? 'compiled_sfc' : 'resolved_local') : 'missing_external',
              resolvedTarget: matched ? normalizeStudioPath(matched.path) : undefined,
              message: matched ? undefined : `未找到相对模块：${esmSpec}`,
            })
          } else if (htmlImportMap[esmSpec]) {
            pushUnique({
              id: `inline-esm-mapped:${htmlNorm}:${esmSpec}`,
              rawSpecifier: esmSpec,
              sourceFile: htmlNorm,
              kind: 'esm',
              status: 'resolved_cdn',
              cdnUrl: htmlImportMap[esmSpec],
            })
          } else {
            pushUnique({
              id: `inline-esm-miss:${htmlNorm}:${esmSpec}`,
              rawSpecifier: esmSpec,
              sourceFile: htmlNorm,
              kind: 'esm',
              status: 'missing_external',
              message: `外部依赖 ${esmSpec} 尚未映射 CDN`,
            })
          }
        }
      }
    }
  }

  // 合并 Vue SFC 依赖分析
  for (const dep of analyzeVueSfcDependencies(files, cdnMappings)) {
    pushUnique(dep)
  }

  return items
}

/**
 * 为可见 DOM 元素（body 内非 script/style 等控制标签）注入确定性节点标识 data-xc-node="n_1", "n_2"...
 * 注意：仅用于编辑态预览 srcdoc，导出纯净源码前必须全部剥离
 */
export function injectDeterministicNodeIds(html: string): string {
  if (!html) return html

  const hasBody = /<body(?:\s|>)/i.test(html)
  let inBody = !hasBody
  let counter = 0
  let cursor = 0
  let out = ''
  const len = html.length

  while (cursor < len) {
    const lt = html.indexOf('<', cursor)
    if (lt === -1) {
      out += html.slice(cursor)
      break
    }

    out += html.slice(cursor, lt)

    if (html.startsWith('<!--', lt)) {
      const ce = html.indexOf('-->', lt + 4)
      const end = ce === -1 ? len : ce + 3
      out += html.slice(lt, end)
      cursor = end
      continue
    }

    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt)
      const end = gt === -1 ? len : gt + 1
      out += html.slice(lt, end)
      cursor = end
      continue
    }

    const gt = findAngleClose(html, lt)
    if (gt === -1) {
      out += html.slice(lt)
      break
    }

    const rawTag = html.slice(lt, gt + 1)
    cursor = gt + 1

    if (rawTag.startsWith('</')) {
      const cm = /^<\/([a-zA-Z0-9_-]+)/.exec(rawTag)
      if (cm && cm[1].toLowerCase() === 'body') {
        inBody = false
      }
      out += rawTag
      continue
    }

    const tm = /^<([a-zA-Z][a-zA-Z0-9_:-]*)/.exec(rawTag)
    if (!tm) {
      out += rawTag
      continue
    }

    const tagName = tm[1].toLowerCase()
    if (tagName === 'body') {
      inBody = true
      out += rawTag
      continue
    }

    if (tagName === 'script' || tagName === 'style') {
      out += rawTag
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'gi')
      closeRe.lastIndex = cursor
      const closeMatch = closeRe.exec(html)
      if (closeMatch) {
        const blockEnd = closeMatch.index + closeMatch[0].length
        out += html.slice(cursor, blockEnd)
        cursor = blockEnd
      }
      continue
    }

    const isInternal = /data-xc-studio-internal\s*=\s*["']true["']/i.test(rawTag)
    if (inBody && !SKIP_NODE_INJECTION_TAGS.has(tagName) && !isInternal) {
      counter += 1
      const nodeId = `n_${counter}`
      const cleanedTag = rawTag.replace(/\s+data-xc-node\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      if (cleanedTag.endsWith('/>')) {
        out += `${cleanedTag.slice(0, -2).trimEnd()} data-xc-node="${nodeId}" />`
      } else {
        out += `${cleanedTag.slice(0, -1).trimEnd()} data-xc-node="${nodeId}">`
      }
    } else {
      out += rawTag
    }
  }

  return out
}

function inlineCssContent(
  cssPath: string,
  fileMap: Map<string, StudioVirtualFile>,
  cdnMappings: Record<string, string>,
  visited: Set<string>,
): string {
  const normPath = normalizeStudioPath(cssPath)
  if (visited.has(normPath)) return ''
  visited.add(normPath)

  const file = fileMap.get(normPath)
  if (!file) return ''

  return file.content.replace(
    /@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])\s*([^;]*);/gi,
    (full, u1: string | undefined, u2: string | undefined, mediaTail: string) => {
      const spec = (u1 || u2 || '').trim()
      if (!spec || isHttpOrDataUrl(spec)) return full
      const resolved = resolveRelativeStudioPath(normPath, stripQueryAndHash(spec))
      if (fileMap.has(resolved)) {
        const inlined = inlineCssContent(resolved, fileMap, cdnMappings, visited)
        const media = (mediaTail || '').trim()
        return media ? `@media ${media} {\n${inlined}\n}` : inlined
      }
      if (cdnMappings[spec]) {
        return `@import url(${JSON.stringify(cdnMappings[spec])})${mediaTail ? ` ${mediaTail.trim()}` : ''};`
      }
      return `/* 未匹配本地样式导入: ${spec} */`
    },
  )
}

function escapeHtmlText(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function inlineLocalLinksAndScripts(
  rawHtml: string,
  entryHtmlPath: string,
  fileMap: Map<string, StudioVirtualFile>,
  cdnMappings: Record<string, string>,
): string {
  let html = rawHtml

  // 1. 内联本地 <link rel="stylesheet" href="...">，或替换 cdnMappings 映射的外部链接
  html = html.replace(/<link\b([^>]*)>/gi, (full, attrText: string) => {
    const attrs = parseTagAttrs(attrText)
    const rel = (attrs.rel || '').toLowerCase()
    const href = (attrs.href || '').trim()
    if (!href || (!rel.includes('stylesheet') && !stripQueryAndHash(href).toLowerCase().endsWith('.css'))) {
      return full
    }
    if (isHttpOrDataUrl(href)) return full

    const resolved = resolveRelativeStudioPath(entryHtmlPath, stripQueryAndHash(href))
    if (fileMap.has(resolved)) {
      const cssBody = inlineCssContent(resolved, fileMap, cdnMappings, new Set())
      return `<style data-xc-inlined-src="${escapeHtmlText(resolved)}">\n${cssBody}\n</style>`
    }
    if (cdnMappings[href]) {
      return `<link rel="stylesheet" href="${escapeHtmlText(cdnMappings[href])}" />`
    }
    return `<!-- 缺失本地样式依赖: ${escapeHtmlText(href).replace(/--/g, '- -')} -->`
  })

  // 2. 内联本地 <script src="...">，或替换 cdnMappings 映射
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (full, attrText: string) => {
    const attrs = parseTagAttrs(attrText)
    const src = (attrs.src || '').trim()
    if (!src || isHttpOrDataUrl(src)) return full

    const resolved = resolveRelativeStudioPath(entryHtmlPath, stripQueryAndHash(src))
    const targetFile = fileMap.get(resolved)
    if (targetFile) {
      const safeJs = targetFile.content.replace(/<\/script/gi, '<\\/script')
      const typeAttr = attrs.type ? ` type="${escapeHtmlText(attrs.type)}"` : ''
      return `<script${typeAttr} data-xc-inlined-src="${escapeHtmlText(resolved)}">\n${safeJs}\n</script>`
    }
    if (cdnMappings[src]) {
      const typeAttr = attrs.type ? ` type="${escapeHtmlText(attrs.type)}"` : ''
      return `<script${typeAttr} src="${escapeHtmlText(cdnMappings[src])}"></script>`
    }
    return `<!-- 缺失本地脚本依赖: ${src} -->`
  })

  // 3. 若用户配置了额外的 CDN 映射且页面尚未声明 importmap，则补充注入
  const nonEmptyMappings = Object.entries(cdnMappings).filter(([k, v]) => k && v)
  if (nonEmptyMappings.length > 0 && !/<script\b[^>]*type=["']importmap["']/i.test(html)) {
    const importMapTag = `<script type="importmap">\n${JSON.stringify({ imports: Object.fromEntries(nonEmptyMappings) }, null, 2)}\n</script>`
    if (/<head(?:\s[^>]*)?>/i.test(html)) {
      html = html.replace(/<head([^>]*)>/i, `<head$1>\n  ${importMapTag}`)
    } else {
      html = `${importMapTag}\n${html}`
    }
  }

  return html
}

function buildFallbackWrapperHtml(files: StudioVirtualFile[]): string {
  const cssParts = files
    .filter((f) => f.kind === 'css')
    .map((f) => `<style data-xc-inlined-src="${normalizeStudioPath(f.path)}">\n${f.content}\n</style>`)
    .join('\n')
  const jsParts = files
    .filter((f) => f.kind === 'js')
    .map(
      (f) =>
        `<script data-xc-inlined-src="${normalizeStudioPath(f.path)}">\n${f.content.replace(/<\/script/gi, '<\\/script')}\n</script>`,
    )
    .join('\n')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>UI Studio 工程预览</title>
  ${cssParts}
</head>
<body>
  <div id="app"></div>
  ${jsParts}
</body>
</html>`
}

/**
 * 编译 UI Studio 虚拟文件工程生成预览 srcdoc（包含内联依赖、node id 标记、覆盖样式与沙箱桥接脚本）
 */
export async function compileStudioProject(
  params: CompileStudioProjectParams,
): Promise<CompileStudioProjectResult> {
  const {
    files,
    entryFile,
    bridgeToken,
    overrideRules = [],
    cdnMappings = {},
    isDark = true,
    runtimeCodeLoader = defaultVueRuntimeCodeLoader,
  } = params

  try {
    if (!files || files.length === 0) {
      return {
        srcdoc: '<!DOCTYPE html><html lang="zh-CN"><body><p>工作区暂无文件</p></body></html>',
        dependencies: [],
        compileError: null,
      }
    }

    const fileMap = buildFileLookupMap(files)
    const normEntry = normalizeStudioPath(entryFile)
    const hasVueEntry =
      normEntry.toLowerCase().endsWith('.vue') ||
      (!files.some((f) => f.kind === 'html') && files.some((f) => f.kind === 'vue'))

    let baseHtml = ''
    let dependencies: StudioDependencyItem[] = []
    let compileError: string | null = null

    if (hasVueEntry) {
      const sfcResult = await compileVueSfcToHtml(files, cdnMappings, runtimeCodeLoader, normEntry)
      baseHtml = sfcResult.html
      dependencies = analyzeStudioDependencies(files, normEntry, cdnMappings)
      if (sfcResult.errors.length > 0) {
        compileError = sfcResult.errors.join('；')
      }
    } else {
      const entryHtmlFile =
        fileMap.get(normEntry) || files.find((f) => f.kind === 'html') || null
      if (entryHtmlFile && entryHtmlFile.kind === 'html') {
        baseHtml = inlineLocalLinksAndScripts(
          entryHtmlFile.content,
          normalizeStudioPath(entryHtmlFile.path),
          fileMap,
          cdnMappings,
        )
      } else {
        baseHtml = buildFallbackWrapperHtml(files)
      }
      dependencies = analyzeStudioDependencies(files, normEntry, cdnMappings)
    }

    // 注入确定性节点 ID（仅作用于预览 srcdoc）
    let compiled = injectDeterministicNodeIds(baseHtml)

    // 注入宿主明暗主题标记
    const themeVal = isDark ? 'dark' : 'light'
    if (/<html\b/i.test(compiled)) {
      compiled = compiled.replace(/<html\b([^>]*)>/i, (_m, attrs: string) => {
        const cleaned = attrs.replace(/\s*data-xc-host-theme\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        return `<html${cleaned} data-xc-host-theme="${themeVal}">`
      })
    }

    // 注入前端运行时隔离垫片：必须先于全部可执行用户脚本运行，同时位于 importmap 之后以免干扰模块映射解析
    const runtimeShimScript = buildStudioSandboxRuntimeShim(bridgeToken)
    const importMapMatches = Array.from(
      compiled.matchAll(/<script\b[^>]*type=["']importmap["'][^>]*>[\s\S]*?<\/script>/gi),
    )
    if (importMapMatches.length > 0) {
      const lastMap = importMapMatches[importMapMatches.length - 1]
      const insertAt = (lastMap.index ?? 0) + lastMap[0].length
      compiled = `${compiled.slice(0, insertAt)}\n  ${runtimeShimScript}${compiled.slice(insertAt)}`
    } else if (/<head(?:\s[^>]*)?>/i.test(compiled)) {
      compiled = compiled.replace(/<head([^>]*)>/i, `<head$1>\n  ${runtimeShimScript}`)
    } else if (/<html(?:\s[^>]*)?>/i.test(compiled)) {
      compiled = compiled.replace(/<html([^>]*)>/i, `<html$1>\n<head>${runtimeShimScript}</head>`)
    } else {
      compiled = `${runtimeShimScript}\n${compiled}`
    }

    const overrideCss = compileOverrideRulesToCss(overrideRules, { important: true })
    const overrideStyleTag = `<style id="xc-studio-overrides">${overrideCss ? `\n${overrideCss}\n` : ''}</style>`
    if (/<\/head>/i.test(compiled)) {
      compiled = compiled.replace(/<\/head>/i, `  ${overrideStyleTag}\n</head>`)
    } else if (/<body\b/i.test(compiled)) {
      compiled = compiled.replace(/<body([^>]*)>/i, `${overrideStyleTag}\n<body$1>`)
    } else {
      compiled = `${overrideStyleTag}\n${compiled}`
    }

    // 注入交互桥接探针脚本（data-xc-studio-internal="true"）
    const inspectorScript = buildStudioInspectorScript(bridgeToken)
    if (/<\/body>/i.test(compiled)) {
      compiled = compiled.replace(/<\/body>/i, `  ${inspectorScript}\n</body>`)
    } else {
      compiled = `${compiled}\n${inspectorScript}`
    }

    return {
      srcdoc: compiled,
      dependencies,
      compileError,
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      srcdoc: `<!DOCTYPE html><html lang="zh-CN"><body><pre style="padding:16px;color:#ef4444;">编译异常：${escapeHtmlText(message)}</pre></body></html>`,
      dependencies: [],
      compileError: message,
    }
  }
}

/**
 * 从 HTML 字符串中剥离所有 UI Studio 调试产物
 */
export function stripStudioArtifactsFromHtml(html: string): string {
  if (!html) return html
  return html
    .replace(/<script\b[^>]*data-xc-studio-internal\s*=\s*["']true["'][^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*data-xc-studio-internal\s*=\s*["']true["'][^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<div\b[^>]*id\s*=\s*["']xc-studio-inspector-overlay["'][^>]*>[\s\S]*?<\/div>/gi, '')
    .replace(/<style\b[^>]*id\s*=\s*["']xc-studio-overrides["'][^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<style\b[^>]*id\s*=\s*["']xc-studio-scene-force["'][^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/\s+data-xc-node\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+data-xc-host-theme\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
}

/**
 * 构建纯净单文件 HTML 导出结果：彻底剥离探针脚本、覆盖层与 data-xc-node，合并标准样式改写
 */
export async function stripStudioArtifactsAndBuildCleanHtml(
  files: StudioVirtualFile[],
  entryFile: string,
  overrideRules: StudioStyleOverrideRule[] = [],
  cdnMappings: Record<string, string> = {},
  runtimeCodeLoader: VueRuntimeCodeLoader = defaultVueRuntimeCodeLoader,
): Promise<string> {
  const fileMap = buildFileLookupMap(files)
  const normEntry = normalizeStudioPath(entryFile)
  const hasVueEntry =
    normEntry.toLowerCase().endsWith('.vue') ||
    (!files.some((f) => f.kind === 'html') && files.some((f) => f.kind === 'vue'))

  let html = ''
  if (hasVueEntry) {
    const sfcResult = await compileVueSfcToHtml(files, cdnMappings, runtimeCodeLoader, normEntry)
    html = sfcResult.html
  } else {
    const entryHtmlFile = fileMap.get(normEntry) || files.find((f) => f.kind === 'html') || null
    if (entryHtmlFile && entryHtmlFile.kind === 'html') {
      html = inlineLocalLinksAndScripts(
        entryHtmlFile.content,
        normalizeStudioPath(entryHtmlFile.path),
        fileMap,
        cdnMappings,
      )
    } else {
      html = buildFallbackWrapperHtml(files)
    }
  }

  let cleanHtml = stripStudioArtifactsFromHtml(html)
  const cleanOverrideCss = compileOverrideRulesToCss(overrideRules, { important: false })

  if (cleanOverrideCss) {
    const cleanStyleTag = `<style id="studio-exported-styles">\n${cleanOverrideCss}\n</style>`
    if (/<\/head>/i.test(cleanHtml)) {
      cleanHtml = cleanHtml.replace(/<\/head>/i, `  ${cleanStyleTag}\n</head>`)
    } else {
      cleanHtml = `${cleanHtml}\n${cleanStyleTag}`
    }
  }

  return cleanHtml.trim() + '\n'
}

/**
 * 构建全部干净源码文件列表用于多文件工程导出：剥离临时调试标记并将覆盖样式并回干净 CSS / Vue / HTML
 */
export function buildCleanExportFiles(
  files: StudioVirtualFile[],
  overrideRules: StudioStyleOverrideRule[] = [],
): StudioVirtualFile[] {
  const now = Date.now()
  const cleanFiles: StudioVirtualFile[] = files.map((f) => ({
    ...f,
    content:
      f.kind === 'html' || f.kind === 'vue'
        ? stripStudioArtifactsFromHtml(f.content)
        : f.content,
  }))

  const cleanOverrideCss = compileOverrideRulesToCss(overrideRules, { important: false })
  if (!cleanOverrideCss) {
    return cleanFiles
  }

  // 优先合并到主 CSS 文件（排除纯 tokens 变量文件优先写回 main/dashboard 样式）
  const primaryCss =
    cleanFiles.find((f) => f.kind === 'css' && !f.path.toLowerCase().includes('tokens')) ||
    cleanFiles.find((f) => f.kind === 'css')

  if (primaryCss) {
    primaryCss.content = `${primaryCss.content.trimEnd()}\n\n/* UI Studio 调整样式 */\n${cleanOverrideCss}\n`
    primaryCss.updatedAt = now
    return cleanFiles
  }

  const vueFile = cleanFiles.find((f) => f.kind === 'vue')
  if (vueFile) {
    const lastStyleClose = vueFile.content.lastIndexOf('</style>')
    if (lastStyleClose >= 0) {
      vueFile.content = `${vueFile.content.slice(0, lastStyleClose).trimEnd()}\n\n/* UI Studio 调整样式 */\n${cleanOverrideCss}\n${vueFile.content.slice(lastStyleClose)}`
    } else {
      vueFile.content = `${vueFile.content.trimEnd()}\n\n<style scoped>\n${cleanOverrideCss}\n</style>\n`
    }
    vueFile.updatedAt = now
    return cleanFiles
  }

  const htmlFile = cleanFiles.find((f) => f.kind === 'html')
  if (htmlFile) {
    const styleBlock = `<style>\n${cleanOverrideCss}\n</style>`
    if (/<\/head>/i.test(htmlFile.content)) {
      htmlFile.content = htmlFile.content.replace(/<\/head>/i, `  ${styleBlock}\n</head>`)
    } else {
      htmlFile.content = `${htmlFile.content.trimEnd()}\n${styleBlock}\n`
    }
    htmlFile.updatedAt = now
    return cleanFiles
  }

  cleanFiles.push({
    path: 'styles/studio-exported.css',
    content: `${cleanOverrideCss}\n`,
    kind: 'css',
    updatedAt: now,
  })
  return cleanFiles
}
