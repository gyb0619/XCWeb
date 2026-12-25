import type { RagChunk } from '@/types/api'

/**
 * 端侧隐私轻量 RAG 引擎：
 * - 380 字符滑动窗口 + 64 字符重叠切分，尽量贴合换行与句末边界；
 * - 中英文混合分词上的 BM25 + TF-IDF 余弦相似度混合打分（全程浏览器本地计算，原文零上传）。
 */

export const BUILTIN_WHITEPAPER_DOC = {
  name: 'XCWeb_2026_技术白皮书.md',
  content: `# XCWeb 2026 AI-Native 平台技术白皮书

## 1. 平台定位与双端架构
XCWeb 是面向现代大模型工作流的全栈 AI-Native 对话与智能体平台。前端采用 Vue 3.5 + TypeScript 严格模式 + Vite 6 + Tailwind CSS + Pinia，使用 IndexedDB 与局部增量同步保障多端体验；后端基于 JDK 21 虚拟线程与 Spring Boot 4.1.1 构建高性能 SSE 代理服务，内置 SQLite WAL 模式嵌入式存储。

## 2. 端侧隐私 RAG 与可控上下文风控
用户在浏览器挂载本地 Markdown、代码或文本文件后，所有切片（默认 380 字符滑动窗口、64 字符重叠）与 BM25 + 余弦混合检索均完全在浏览器本地完成，原始文档绝不上传服务端。提问时系统仅筛选 Top-3 高相关切片注入上下文，并通过引用徽章支持点击溯源与原文高亮查看。

## 3. 三层纵深安全隔离沙箱
- 网页交互沙箱（html:card / html:page）：使用严格禁用 allow-same-origin 的 iframe 沙箱运行 AI 生成的实时网页卡片，并通过 postMessage 来源校验同步全局深/浅/隐身主题变量。
- 自定义 JS 工具沙箱：在独立 Web Worker 线程执行扩展脚本，显式遮蔽 fetch、XMLHttpRequest、WebSocket、indexedDB 与 importScripts，配备 2 秒超时强杀机制并禁止宿主机主线程执行。
- 后端 C++ 编译运行沙箱：优先采用 Docker 隔离容器，无 Docker 时降级为并发受限（最多 2 并发）、64KB 源码/输出上限及 8s 编译/3s 运行超时的独立临时目录隔离进程。

## 4. 四级角色配额防刷与桌面级微动效
系统按 Asia/Shanghai 每日 00:00 重置配额，严格区分 guest（游客 10 次/日、4K 上下文）、user（用户 50 次/日、16K 上下文）、admin 与 dev 四级身份。游客绑定匿名签名令牌、硬件指纹 X-Fingerprint 与客户端 IP 三重校验；超长上下文在入模前以 413 预检拦截且不扣减次数。界面切换采用原生 GPU View Transitions 实现 135 度对角线扫屏换肤，支持无损历史重试、内联气泡编辑及视差多版本切换。`,
}

function tokenizeMixedText(input: string): string[] {
  const normalized = (input || '').toLowerCase()
  const tokens: string[] = []

  // 英文/数字连续词元
  const asciiMatches = normalized.match(/[a-z0-9_.:/-]{2,}/g)
  if (asciiMatches) {
    tokens.push(...asciiMatches)
  }

  // 中文连续片段按双字 bigram 与单字补全
  const cjkSegments = normalized.match(/[\u4e00-\u9fff]+/g)
  if (cjkSegments) {
    for (const seg of cjkSegments) {
      if (seg.length === 1) {
        tokens.push(seg)
      } else {
        for (let i = 0; i < seg.length - 1; i++) {
          tokens.push(seg.slice(i, i + 2))
        }
      }
    }
  }
  return tokens
}

function adjustBoundaryEnd(text: string, start: number, idealEnd: number): number {
  if (idealEnd >= text.length) return text.length
  const searchMin = Math.max(start + Math.floor((idealEnd - start) * 0.65), start + 1)
  for (let i = idealEnd; i >= searchMin; i--) {
    const ch = text[i - 1]
    if (ch === '\n' || ch === '。' || ch === '！' || ch === '？' || ch === '.' || ch === ';') {
      return i
    }
  }
  return idealEnd
}

export function chunkDocumentText(
  docName: string,
  text: string,
  windowSize = 380,
  overlap = 64,
  maxChunks = 60,
): RagChunk[] {
  const raw = (text || '').replace(/\r\n/g, '\n').trim()
  if (!raw) return []

  const safeWindow = Math.max(120, windowSize)
  const safeOverlap = Math.min(Math.max(0, overlap), safeWindow - 40)
  const chunks: RagChunk[] = []

  let cursor = 0
  let idx = 0
  while (cursor < raw.length && idx < maxChunks) {
    const roughEnd = Math.min(raw.length, cursor + safeWindow)
    const end = adjustBoundaryEnd(raw, cursor, roughEnd)
    const slice = raw.slice(cursor, end).trim()
    if (slice.length > 0) {
      idx += 1
      chunks.push({
        index: idx,
        docName,
        chunkId: `${docName}_c${idx}`,
        content: slice,
        score: 0.7,
        startOffset: cursor,
        endOffset: end,
      })
    }
    if (end >= raw.length) break
    const nextCursor = Math.max(cursor + 1, end - safeOverlap)
    cursor = nextCursor
  }

  return chunks
}

export function scoreRagChunks(
  chunks: RagChunk[],
  query: string,
  topK = 3,
): RagChunk[] {
  if (!chunks || chunks.length === 0) return []
  const queryTokens = tokenizeMixedText(query)
  const safeTopK = Math.max(1, topK)

  if (queryTokens.length === 0) {
    return chunks.slice(0, safeTopK).map((c, idx) => ({
      ...c,
      index: idx + 1,
      score: Number(Math.max(0.55, 0.85 - idx * 0.08).toFixed(2)),
    }))
  }

  const docsTokens = chunks.map((c) => tokenizeMixedText(c.content))
  const totalDocs = chunks.length
  const avgDocLen =
    docsTokens.reduce((sum, arr) => sum + arr.length, 0) / Math.max(1, totalDocs)

  // 计算逆文档频率 (IDF)
  const dfMap = new Map<string, number>()
  for (const tokens of docsTokens) {
    const uniq = new Set(tokens)
    for (const tok of uniq) {
      dfMap.set(tok, (dfMap.get(tok) ?? 0) + 1)
    }
  }

  const idf = (term: string): number => {
    const df = dfMap.get(term) ?? 0
    return Math.log((totalDocs - df + 0.5) / (df + 0.5) + 1)
  }

  // 查询 TF-IDF 向量
  const queryTf = new Map<string, number>()
  for (const tok of queryTokens) {
    queryTf.set(tok, (queryTf.get(tok) ?? 0) + 1)
  }
  const queryVec = new Map<string, number>()
  let queryNormSq = 0
  for (const [tok, freq] of queryTf.entries()) {
    const w = freq * idf(tok)
    queryVec.set(tok, w)
    queryNormSq += w * w
  }
  const queryNorm = Math.sqrt(queryNormSq) || 1

  const k1 = 1.5
  const b = 0.75

  const rawScores = docsTokens.map((tokens) => {
    const docLen = Math.max(1, tokens.length)
    const tfMap = new Map<string, number>()
    for (const tok of tokens) {
      tfMap.set(tok, (tfMap.get(tok) ?? 0) + 1)
    }

    let bm25 = 0
    let dot = 0
    let docNormSq = 0

    for (const [tok, tf] of tfMap.entries()) {
      const termIdf = idf(tok)
      const w = tf * termIdf
      docNormSq += w * w
      const qW = queryVec.get(tok)
      if (qW !== undefined) {
        dot += qW * w
        bm25 +=
          (termIdf * (tf * (k1 + 1))) /
          (tf + k1 * (1 - b + (b * docLen) / Math.max(1, avgDocLen)))
      }
    }

    const cosine = dot / (queryNorm * (Math.sqrt(docNormSq) || 1))
    return { bm25, cosine }
  })

  const maxBm25 = Math.max(0.0001, ...rawScores.map((s) => s.bm25))

  const ranked = chunks.map((chunk, idx) => {
    const { bm25, cosine } = rawScores[idx]
    const normBm25 = bm25 > 0 ? bm25 / maxBm25 : 0
    // 精确字面子串额外小幅加权，提高英文标识符/专有名词命中率
    const exactBoost = chunk.content.toLowerCase().includes(query.trim().toLowerCase()) ? 0.12 : 0
    const hybrid = 0.62 * normBm25 + 0.38 * cosine + exactBoost
    const boundedScore = Math.min(0.99, Math.max(0.05, Number((0.25 + hybrid * 0.74).toFixed(2))))
    return {
      ...chunk,
      score: boundedScore,
      _rawHybrid: normBm25 + cosine + exactBoost,
    }
  })

  return ranked
    .sort((a, b) => b._rawHybrid - a._rawHybrid)
    .slice(0, safeTopK)
    .map(({ _rawHybrid: _ignored, ...chunk }, idx) => ({
      ...chunk,
      index: idx + 1,
    }))
}
