import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  parseMessageSegments,
  getCachedMessageSegments,
  clearMessageSegmentCache,
  replaceArtifactCodeAtOffset,
} from '../src/utils/messageParser.ts'
import { sanitizeHtml } from '../src/utils/sanitizeHtml.ts'
import { normalizeDevMetrics } from '../src/utils/devMetrics.ts'
import {
  resolveAuthCapabilities,
  canUseQuickDemoRoleSwitch,
  resolveUserGreetingName,
} from '../src/utils/authMode.ts'
import { createBackdropCloseGuard } from '../src/composables/useBackdropClose.ts'
import { buildMissingAnswerNotice, buildTruncatedAnswerNotice } from '../src/utils/streamNotice.ts'
import { buildSweepKeyframes } from '../src/composables/useThemeSweep.ts'
import { buildIsolatedToolWorkerScript } from '../src/utils/sandboxWorker.ts'
import {
  BUILTIN_WHITEPAPER_DOC,
  chunkDocumentText,
  scoreRagChunks,
} from '../src/utils/clientRag.ts'
import {
  buildMultimodalContent,
  detectImageMimeFromBytes,
  estimateImageTokens,
  extractMessageText,
  isAllowedImageDataUrl,
} from '../src/utils/vision.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

test('parseMessageSegments: 已闭合代码块解析为 isStreaming=false 的沙箱分段', () => {
  const md = '前导说明文本\n\n```html\n<h1>Hello XCWeb</h1>\n```\n\n尾部总结'
  const segments = parseMessageSegments(md)

  assert.equal(segments.length, 3)
  assert.deepEqual(segments[0], {
    id: 'md-0',
    type: 'markdown',
    text: '前导说明文本',
  })
  assert.equal(segments[1].type, 'artifact')
  assert.equal(segments[1].lang, 'html')
  assert.equal(segments[1].text, '<h1>Hello XCWeb</h1>\n')
  assert.equal(segments[1].isStreaming, false)
  assert.equal(segments[2].type, 'markdown')
  assert.equal(segments[2].text, '尾部总结')
})

test('parseMessageSegments: 流式未闭合代码块实时识别为 isStreaming=true 沙箱分段', () => {
  const streamingMd = '正在构建界面：\n```html\n<div class="neon">\n  <button>Run'
  const segments = parseMessageSegments(streamingMd)

  assert.equal(segments.length, 2)
  assert.equal(segments[0].type, 'markdown')
  assert.equal(segments[0].text, '正在构建界面：')
  assert.equal(segments[1].type, 'artifact')
  assert.equal(segments[1].lang, 'html')
  assert.equal(segments[1].text, '<div class="neon">\n  <button>Run')
  assert.equal(segments[1].isStreaming, true)
})

test('parseMessageSegments: 先有闭合块后再紧跟流式未闭合块时均正确切分', () => {
  const mixed =
    '片段一：\n```css\nbody { color: cyan; }\n```\n片段二生成中：\n```js\nconsole.log(123'
  const segments = parseMessageSegments(mixed)

  assert.equal(segments.length, 4)
  assert.equal(segments[1].type, 'artifact')
  assert.equal(segments[1].lang, 'css')
  assert.equal(segments[1].isStreaming, false)
  assert.equal(segments[3].type, 'artifact')
  assert.equal(segments[3].lang, 'js')
  assert.equal(segments[3].isStreaming, true)
})

test('getCachedMessageSegments: 同 key 同内容命中缓存，内容变化后更新', () => {
  clearMessageSegmentCache()
  const contentA = '```html\n<div>v1</div>'
  const first = getCachedMessageSegments('msg-1', contentA)
  const second = getCachedMessageSegments('msg-1', contentA)
  assert.equal(first, second)
  assert.equal(first[0].isStreaming, true)

  const contentB = '```html\n<div>v1</div>\n```'
  const third = getCachedMessageSegments('msg-1', contentB)
  assert.notEqual(third, first)
  assert.equal(third[0].isStreaming, false)
})

test('sanitizeHtml: 拦截 script / iframe / onerror / javascript: 协议等 XSS 载荷', () => {
  const dirty = [
    '<p>正常文本</p>',
    '<script>alert("xss")</script>',
    '<iframe src="https://evil.example.com">fallback</iframe>',
    '<img src="https://cdn.example.com/a.png" alt="logo" onerror="alert(1)" onload="steal()">',
    '<a href="javascript:alert(1)" target="_blank">危险链接</a>',
    '<a href="java&#x09;script:alert(2)">编码绕过</a>',
    '<a href="https://xcweb.local/docs" target="_blank">安全外链</a>',
  ].join('')

  const safe = sanitizeHtml(dirty)

  assert.equal(safe.includes('<script'), false)
  assert.equal(safe.includes('alert("xss")'), false)
  assert.equal(safe.includes('<iframe'), false)
  assert.equal(safe.includes('onerror'), false)
  assert.equal(safe.includes('onload'), false)
  assert.equal(safe.includes('javascript:'), false)
  assert.match(safe, /<p>正常文本<\/p>/)
  assert.match(safe, /<img src="https:\/\/cdn\.example\.com\/a\.png" alt="logo">/)
  assert.match(safe, /<a href="https:\/\/xcweb\.local\/docs" target="_blank" rel="noopener noreferrer">安全外链<\/a>/)
})

test('sanitizeHtml: 保留合法表格与代码高亮标签属性', () => {
  const tableAndCode =
    '<table><thead><tr><th align="left">指标</th></tr></thead><tbody><tr><td>60 FPS</td></tr></tbody></table>' +
    '<pre class="hljs-pre"><code class="hljs language-ts"><span class="hljs-keyword">const</span> x = 1;</code></pre>'

  const safe = sanitizeHtml(tableAndCode)
  assert.match(safe, /<table><thead><tr><th align="left">指标<\/th><\/tr><\/thead>/)
  assert.match(safe, /<pre class="hljs-pre"><code class="hljs language-ts"><span class="hljs-keyword">const<\/span> x = 1;<\/code><\/pre>/)
})

test('CodeSandboxArtifact 源码隔离安全断言：禁用 allow-same-origin 且校验 postMessage event.source', () => {
  const sfcPath = path.resolve(__dirname, '../src/components/chat/CodeSandboxArtifact.vue')
  const source = fs.readFileSync(sfcPath, 'utf8')

  assert.equal(source.includes('allow-same-origin'), false)
  assert.equal(source.includes('sandbox="allow-scripts allow-modals allow-forms"'), true)
  assert.equal(source.includes('event.source !== iframeRef.value.contentWindow'), true)
})

test('parseMessageSegments: 解析 html:card 与 html:page 模式标签', () => {
  const md = [
    '为您生成对比卡片：',
    '```html:card',
    '<div class="card">Card Content</div>',
    '```',
    '以及完整后台页面：',
    '```html:page',
    '<!DOCTYPE html><html><body><aside></aside><nav></nav></body></html>',
    '```',
  ].join('\n')

  const segments = parseMessageSegments(md)
  const artifacts = segments.filter((s) => s.type === 'artifact')

  assert.equal(artifacts.length, 2)
  assert.equal(artifacts[0].lang, 'html')
  assert.equal(artifacts[0].mode, 'card')
  assert.equal(artifacts[1].lang, 'html')
  assert.equal(artifacts[1].mode, 'page')
})

test('parseMessageSegments: markdown 围栏内嵌套代码块不提前截断，且正确识别 tool:ask_user', () => {
  const md = [
    '```markdown',
    '# 选购指南',
    '',
    '```bash',
    'Ctrl + P',
    '```',
    '',
    '*结束*',
    '```',
    '',
    '```tool:ask_user',
    '{"title":"偏好确认","questions":[{"id":"q1","question":"预算？","options":["300","600"]}]}',
    '```',
  ].join('\n')

  const segments = parseMessageSegments(md)
  assert.equal(segments.length, 2)
  assert.equal(segments[0].type, 'artifact')
  assert.equal(segments[0].lang, 'markdown')
  assert.equal(segments[0].isStreaming, false)
  assert.equal(segments[0].text.includes('Ctrl + P'), true)
  assert.equal(segments[0].text.includes('*结束*'), true)

  assert.equal(segments[1].type, 'ask_user')
  assert.equal(segments[1].isStreaming, false)
})

test('normalizeDevMetrics: 兼容后端 summary/requests/totalTokens 嵌套结构并防止字段缺失报错', () => {
  const fallback = {
    totalRequests: 10,
    avgLatencyMs: 500,
    mockFallbackRate: 0.1,
    throughputSeries: [{ timestamp: '10:00', requestsPerMin: 2, tokensPerMin: 800 }],
    tokenHeatmap: Array.from({ length: 168 }, (_, i) => [i % 24, Math.floor(i / 24), 100]),
    modelDistribution: [{ model: 'preset', count: 1, tokens: 100 }],
  }
  const backendPayload = {
    summary: { totalRequests: 127, avgLatencyMs: 842, mockFallbackRate: 12.5 },
    tokenHeatmap: Array.from({ length: 168 }, (_, i) => [i % 24, Math.floor(i / 24), i === 0 ? 3200 : 0]),
    modelDistribution: [{ model: 'deepseek-flash', requests: 90, totalTokens: 54321 }],
  }
  const logs = [
    {
      id: 1,
      identifier: 'user:2',
      model: 'deepseek-flash',
      isMock: false,
      promptTokens: 100,
      completionTokens: 200,
      totalTokens: 300,
      latencyMs: 500,
      status: '200_OK',
      createdAt: new Date(2026, 10, 17, 1, 15).getTime(),
    },
  ]

  const out = normalizeDevMetrics(backendPayload, logs, fallback)
  assert.equal(out.totalRequests, 127)
  assert.equal(out.avgLatencyMs, 842)
  assert.equal(out.mockFallbackRate, 0.125)
  assert.deepEqual(out.modelDistribution, [{ model: 'deepseek-flash', count: 90, tokens: 54321 }])
  assert.deepEqual(out.throughputSeries, [{ timestamp: '01:00', requestsPerMin: 1, tokensPerMin: 300 }])
  assert.equal(out.modelDistribution[0].tokens.toLocaleString().length > 0, true)
})

test('resolveAuthCapabilities & canUseQuickDemoRoleSwitch: 公网 s2s_iam 模式下始终强制关闭快捷角色切换', () => {
  const s2sEvenIfMisconfigured = resolveAuthCapabilities({
    authMode: 's2s_iam',
    requiresEmailCode: false,
    allowDemoSwitch: true,
  })
  assert.equal(s2sEvenIfMisconfigured.authMode, 's2s_iam')
  assert.equal(s2sEvenIfMisconfigured.requiresEmailCode, true)
  assert.equal(s2sEvenIfMisconfigured.allowDemoSwitch, false)
  assert.equal(canUseQuickDemoRoleSwitch(s2sEvenIfMisconfigured), false)

  const emptyOrOffline = resolveAuthCapabilities(undefined)
  assert.equal(emptyOrOffline.allowDemoSwitch, false)
  assert.equal(canUseQuickDemoRoleSwitch(emptyOrOffline), false)

  const localDemoEnabled = resolveAuthCapabilities({
    authMode: 'local',
    requiresEmailCode: false,
    allowDemoSwitch: true,
  })
  assert.equal(localDemoEnabled.allowDemoSwitch, true)
  assert.equal(canUseQuickDemoRoleSwitch(localDemoEnabled), true)
})

test('resolveUserGreetingName: 优先展示 nickname，空值或未设置时回退 username', () => {
  assert.equal(resolveUserGreetingName({ username: 'ChuanZhiBei_Account_2026', nickname: '传智杯评审体验官' }), '传智杯评审体验官')
  assert.equal(resolveUserGreetingName({ username: 'alice', nickname: '   ' }), 'alice')
  assert.equal(resolveUserGreetingName({ username: 'alice', nickname: null }), 'alice')
  assert.equal(resolveUserGreetingName(null), undefined)
})

test('style.css: suggestion-slide 模糊变清晰浮入与向右上方粒子消散过渡类位于 @layer 之外', () => {
  const cssPath = path.resolve(__dirname, '../src/style.css')
  const cssText = fs.readFileSync(cssPath, 'utf-8')
  const layerCloseIdx = cssText.indexOf('.hljs {')
  const enterIdx = cssText.indexOf('.suggestion-slide-enter-active')
  const leaveIdx = cssText.indexOf('.suggestion-slide-leave-to')
  assert.ok(layerCloseIdx > 0 && enterIdx > layerCloseIdx, 'suggestion-slide 必须在 @layer components 闭合之后声明')
  assert.ok(leaveIdx > enterIdx)
  const slideCss = cssText.slice(enterIdx)
  assert.ok(slideCss.includes('translate3d(0, 18px, 0)'))
  assert.ok(slideCss.includes('blur(8px)'))
  assert.ok(slideCss.includes('translate3d(12px, -8px, 0)'))
})

test('createBackdropCloseGuard: 仅在鼠标按下与松开点击均处于模态框遮罩外部且为左键时关闭', () => {
  let closedCount = 0
  const backdrop = { name: 'backdrop' }
  const dialog = { name: 'dialog' }
  const guard = createBackdropCloseGuard(() => {
    closedCount += 1
  })

  // 场景 1：内部拖拽选字/滑块后越界在遮罩松开 -> 不应关闭
  guard.onBackdropMouseDown({ target: dialog, currentTarget: backdrop, button: 0 })
  guard.onBackdropClick({ target: backdrop, currentTarget: backdrop, button: 0 })
  assert.equal(closedCount, 0)

  // 场景 2：在遮罩按下但在弹窗内松开 -> 不应关闭
  guard.onBackdropMouseDown({ target: backdrop, currentTarget: backdrop, button: 0 })
  guard.onBackdropClick({ target: dialog, currentTarget: backdrop, button: 0 })
  assert.equal(closedCount, 0)

  // 场景 3：右键点击遮罩 -> 不应关闭
  guard.onBackdropMouseDown({ target: backdrop, currentTarget: backdrop, button: 2 })
  guard.onBackdropClick({ target: backdrop, currentTarget: backdrop, button: 2 })
  assert.equal(closedCount, 0)

  // 场景 4：左键按下和松开均在模态框外部遮罩 -> 应正常关闭
  guard.onBackdropMouseDown({ target: backdrop, currentTarget: backdrop, button: 0 })
  guard.onBackdropClick({ target: backdrop, currentTarget: backdrop, button: 0 })
  assert.equal(closedCount, 1)
})

test('buildMissingAnswerNotice: 在仅收到思考而正文因 length 截断或空回包时生成明确提示', () => {
  const lenNotice = buildMissingAnswerNotice('length')
  assert.ok(lenNotice.includes('length'))
  assert.ok(lenNotice.includes('无损重试'))

  const fallbackNotice = buildMissingAnswerNotice('stop')
  assert.ok(fallbackNotice.includes('仅收到思考过程'))
  assert.ok(fallbackNotice.includes('无损重试'))

  const interruptedNotice = buildMissingAnswerNotice('interrupted')
  assert.ok(interruptedNotice.includes('interrupted'))

  assert.ok(buildTruncatedAnswerNotice('length')?.includes('继续生成'))
  assert.ok(buildTruncatedAnswerNotice('interrupted')?.includes('继续生成'))
  assert.equal(buildTruncatedAnswerNotice('stop'), null)

  const noticeSrc = fs.readFileSync(path.resolve(__dirname, '../src/utils/streamNotice.ts'), 'utf-8')
  assert.equal(/[\u{1F300}-\u{1FAFF}\u26A1\u26A0]/u.test(noticeSrc), false)
})

test('useThemeSweep & style.css: 使用 GPU View Transitions 对角线裁切并移除全树通配符阻塞规则', () => {
  const normalFrames = buildSweepKeyframes(false)
  assert.ok('clipPath' in normalFrames && Array.isArray(normalFrames.clipPath))
  assert.deepEqual(normalFrames.clipPath, [
    'polygon(0% 0%, 0% 0%, 0% 0%)',
    'polygon(0% 0%, 200% 0%, 0% 200%)',
  ])

  const reducedFrames = buildSweepKeyframes(true)
  assert.ok('opacity' in reducedFrames && Array.isArray(reducedFrames.opacity))

  const cssPath = path.resolve(__dirname, '../src/style.css')
  const cssText = fs.readFileSync(cssPath, 'utf-8')
  const layerCloseIdx = cssText.indexOf('.hljs {')
  assert.ok(!cssText.includes('[data-theme-sweeping='), '不应保留会触发全页面重算的 data-theme-sweeping 通配符')
  assert.ok(cssText.indexOf('::view-transition-new(root)') > layerCloseIdx)
  assert.ok(cssText.includes('.theme-sweep-fallback-ribbon'))
})

test('IcpFooter: 统一展示合规 ICP 备案与公安联网备案外链，并在登录浮层与主工作区同时挂载', () => {
  const footerPath = path.resolve(__dirname, '../src/components/common/IcpFooter.vue')
  const footerText = fs.readFileSync(footerPath, 'utf-8')
  assert.ok(footerText.includes('https://beian.miit.gov.cn/'))
  assert.ok(footerText.includes('豫ICP备2026009387号-1'))
  assert.ok(footerText.includes('https://beian.mps.gov.cn/#/query/webSearch?code=41078102000307'))
  assert.ok(footerText.includes('豫公网安备41078102000307号'))
  assert.ok(footerText.includes('https://beian.mps.gov.cn/web/assets/logo01.6189a29f.png'))
  assert.ok(footerText.includes('noopener noreferrer'))

  const authOverlayText = fs.readFileSync(
    path.resolve(__dirname, '../src/components/auth/AuthOverlay.vue'),
    'utf-8',
  )
  const inputAreaText = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/InputArea.vue'),
    'utf-8',
  )
  assert.ok(authOverlayText.includes('<IcpFooter'))
  assert.ok(inputAreaText.includes('<IcpFooter'))
})

test('clientRag: 380 字符滑窗 / 64 字符重叠切分与 BM25+余弦混合检索排序', () => {
  const chunks = chunkDocumentText(
    BUILTIN_WHITEPAPER_DOC.name,
    BUILTIN_WHITEPAPER_DOC.content,
    380,
    64,
    60,
  )
  assert.ok(chunks.length >= 2)
  assert.ok(chunks[0].content.length <= 390)

  const hits = scoreRagChunks(chunks, 'Web Worker 隔离沙箱 超时强杀', 3)
  assert.ok(hits.length >= 1 && hits.length <= 3)
  assert.equal(hits[0].index, 1)
  assert.ok(hits[0].content.includes('Worker') || hits[0].content.includes('沙箱'))
})

test('sandboxWorker & 自定义工具安全断言: 禁止主线程 new Function 与无确认自动执行', () => {
  const script = buildIsolatedToolWorkerScript('return { ok: args.x + 1 }')
  for (const blocked of ['fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'indexedDB', 'globalThis']) {
    assert.ok(script.includes(blocked), `Worker 沙箱脚本应显式遮蔽 ${blocked}`)
  }

  const cardSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/CustomToolCallCard.vue'),
    'utf-8',
  )
  const modalSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/modals/CustomToolsModal.vue'),
    'utf-8',
  )
  assert.equal(cardSrc.includes('new Function('), false)
  assert.equal(modalSrc.includes('new Function('), false)
  assert.ok(cardSrc.includes('executeCustomToolInWorker'))
  assert.ok(modalSrc.includes('executeCustomToolInWorker'))
  assert.equal(/\bwatch\s*\(/.test(cardSrc), false, 'CustomToolCallCard 不应在流闭合时无确认自动执行')
})

test('P0 主链路集成审计: 挂载 GenerativeUIRenderer、端侧 RAG 上传及续写能力，并清除残留表述', () => {
  const msgListSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/MessageList.vue'),
    'utf-8',
  )
  const inputAreaSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/InputArea.vue'),
    'utf-8',
  )
  assert.ok(msgListSrc.includes('<GenerativeUIRenderer'))
  assert.ok(msgListSrc.includes('continueTruncatedMessage'))
  assert.ok(msgListSrc.includes('highlightedRagChunk'))
  assert.equal(msgListSrc.includes('Claude 风格'), false)
  assert.ok(inputAreaSrc.includes('handleRagFileSelect'))
  assert.ok(inputAreaSrc.includes('handleMountWhitepaper'))
})

test('vision: 魔数识别、安全 data URL 过滤与 DeepSeek 图像理解多模态块构造', () => {
  // JPEG / PNG / GIF / WebP 魔数识别
  assert.equal(
    detectImageMimeFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])),
    'image/jpeg',
  )
  assert.equal(
    detectImageMimeFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])),
    'image/png',
  )
  assert.equal(
    detectImageMimeFromBytes(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0])),
    'image/gif',
  )
  assert.equal(
    detectImageMimeFromBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    'image/webp',
  )
  // 拒绝 SVG / HTML 伪装文件
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  assert.equal(detectImageMimeFromBytes(svgBytes), null)
  assert.equal(isAllowedImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='), false)
  assert.equal(isAllowedImageDataUrl('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='), true)

  // Token 上限对齐 DeepSeek 官方文档
  assert.equal(estimateImageTokens('low'), 384)
  assert.equal(estimateImageTokens('auto'), 512)
  assert.equal(estimateImageTokens('high'), 1024)
  assert.equal(estimateImageTokens('original'), 1024)

  // 无图返回纯字符串，有图返回 OpenAI 兼容块数组且过滤危险 URL
  assert.equal(buildMultimodalContent('纯文本', []), '纯文本')
  const blocks = buildMultimodalContent('分析图片', [
    {
      id: 'i1',
      name: 'chart.png',
      size: 128,
      type: 'image/png',
      isImage: true,
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
      detail: 'high',
    },
    {
      id: 'i2',
      name: 'evil.svg',
      size: 64,
      type: 'image/svg+xml',
      isImage: true,
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
    },
  ])
  assert.ok(Array.isArray(blocks))
  assert.equal(blocks.length, 2)
  assert.deepEqual(blocks[0], { type: 'text', text: '分析图片' })
  assert.deepEqual(blocks[1], {
    type: 'image_url',
    image_url: {
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
      detail: 'high',
    },
  })
  assert.equal(extractMessageText(blocks), '分析图片')

  const inputSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/InputArea.vue'),
    'utf-8',
  )
  assert.ok(inputSrc.includes('upload-image-btn') && inputSrc.includes('pending-images-strip'))
  assert.ok(inputSrc.includes('@paste="handlePaste"'))
})

test('SettingsModal 与 configStore: 三层偏好隔离、修复恢复默认旧文案并展示独立 Skills 目录', () => {
  const settingsSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/modals/SettingsModal.vue'),
    'utf-8',
  )
  const storeSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/stores/configStore.ts'),
    'utf-8',
  )
  const chatStoreSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/stores/chatStore.ts'),
    'utf-8',
  )
  // 恢复默认不得再回退到旧版平台文案
  assert.equal(settingsSrc.includes('XCWeb（Xtreme Cognitive Web）智能认知中枢'), false)
  assert.ok(settingsSrc.includes('draftPrompt.value = DEFAULT_USER_PREFERENCE'))
  assert.ok(settingsSrc.includes('builtin-skills-list'))
  assert.ok(settingsSrc.includes('个性化回复偏好（附加指令）'))
  // configStore 不再重复维护平台底座大文本，而是拉取 /api/skills 并迁移旧缓存
  assert.equal(storeSrc.includes('const DEFAULT_SYSTEM_PROMPT ='), false)
  assert.ok(storeSrc.includes('/api/skills'))
  assert.ok(storeSrc.includes('【输出形态自主取舍原则】'))
  // chatStore 仅在用户填写偏好时才附加 system 消息，并透传 disabledSkills 与 scope
  assert.ok(chatStoreSrc.includes('...(userPreference ? [{ role: \'system\' as const, content: userPreference }] : [])'))
  assert.ok(chatStoreSrc.includes("scope: 'chat'") && chatStoreSrc.includes('disabledSkills:'))
  // 治理 UI：包含版本/锁定/开关/规范抽屉，侧栏入口去除了 System Prompt 字样，UI 工坊隔离作用域
  assert.ok(settingsSrc.includes('skill-detail-drawer') && settingsSrc.includes('toggle-skill-'))
  const sidebarSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/layout/Sidebar.vue'),
    'utf-8',
  )
  assert.ok(sidebarSrc.includes('个性化设置') && !sidebarSrc.includes('全局设置 (System Prompt)'))
  const uiStudioStreamSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/composables/useUiStudioStream.ts'),
    'utf-8',
  )
  assert.ok(uiStudioStreamSrc.includes("scope: 'ui_studio'"))
})

test('ThinkingBlock 自动折叠与沙箱代码原位编辑替换及同步回归', () => {
  // 1. 思考链完成与历史态默认自动折叠
  const thinkingSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/ThinkingBlock.vue'),
    'utf-8',
  )
  assert.ok(thinkingSrc.includes('defaultCollapsed: true'))
  assert.ok(thinkingSrc.includes('isCollapsed.value = true'))

  // 2. 相同代码块并存时仅精准替换目标代码块且不破坏围栏
  const md = [
    '说明前文',
    '```html',
    '<div>hello</div>',
    '```',
    '中间文本',
    '```html',
    '<div>hello</div>',
    '```',
    '说明后文',
  ].join('\n')
  const segs = parseMessageSegments(md)
  const artifacts = segs.filter((s) => s.type === 'artifact')
  assert.equal(artifacts.length, 2)
  const replaced = replaceArtifactCodeAtOffset(md, artifacts[1], '<div>updated</div>')
  assert.ok(replaced.includes('```html\n<div>hello</div>\n```\n中间文本\n```html\n<div>updated</div>\n```\n说明后文'))
  assert.equal(replaced.startsWith('说明前文\n```html\n<div>hello</div>'), true)

  // 3. 沙箱组件铅笔展开编辑、程序代码识别与只读 text 隔离校验
  const codeProtoMd = [
    '```cpp:code',
    'int main() { return 0; }',
    '```',
    '```text',
    'hello plain text',
    '```',
    '```cpp:readonly',
    'int x = 1;',
    '```',
    '```zig:code',
    'pub fn main() void {}',
    '```',
  ].join('\n')
  const protoArtifacts = parseMessageSegments(codeProtoMd).filter((s) => s.type === 'artifact')
  assert.equal(protoArtifacts.length, 4)
  assert.equal(protoArtifacts[0].lang, 'cpp')
  assert.equal(protoArtifacts[0].editableCode, true)
  assert.equal(protoArtifacts[1].lang, 'text')
  assert.equal(protoArtifacts[1].editableCode, false)
  assert.equal(protoArtifacts[2].lang, 'cpp')
  assert.equal(protoArtifacts[2].editableCode, false)
  assert.equal(protoArtifacts[3].lang, 'zig')
  assert.equal(protoArtifacts[3].editableCode, true)

  const sandboxSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/CodeSandboxArtifact.vue'),
    'utf-8',
  )
  assert.ok(sandboxSrc.includes('sandbox-code-editor'))
  assert.ok(sandboxSrc.includes('sandbox-run-save-btn'))
  assert.ok(sandboxSrc.includes('sandbox-pencil-edit-btn'))
  assert.equal(sandboxSrc.includes('allow-same-origin'), false)
  const msgListSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/MessageList.vue'),
    'utf-8',
  )
  assert.ok(msgListSrc.includes('updateMessageArtifactCode'))
  assert.ok(msgListSrc.includes(':editable="Boolean(seg.editableCode)"'))
})

test('模型切换与模型管理页去重及逻辑回归校验', () => {
  const configSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/stores/configStore.ts'),
    'utf-8',
  )
  assert.ok(configSrc.includes('function resolveModelDisplayName('))
  assert.ok(configSrc.includes("replace(/^u\\d+__/, '')"))
  assert.equal(configSrc.includes('(!currentModel.keyConfigured && hasAnyConfiguredRealModel)'), false)
  assert.equal(configSrc.includes('if (payload.isDefault || (payload.apiKey && payload.apiKey.trim()))'), false)

  const topBarSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/layout/TopBar.vue'),
    'utf-8',
  )
  assert.ok(topBarSrc.includes('handleOutsideClick'))
  assert.ok(topBarSrc.includes("e.key === 'Escape'"))
  assert.ok(topBarSrc.includes('管理模型'))
  assert.equal(topBarSrc.includes('预置模型矩阵（统一代理托管）'), false)

  const modalSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/modals/ModelConfigModal.vue'),
    'utf-8',
  )
  assert.ok(modalSrc.includes('selectAfterCreate'))
  assert.ok(modalSrc.includes('clearApiKey'))
  assert.ok(modalSrc.includes('使用中'))
  assert.equal(modalSrc.includes('支持新增/删除/修改'), false)
  assert.equal(modalSrc.includes('自由新增模型、删除模型'), false)
  assert.equal(modalSrc.includes('仅管理员角色可修改、删除已有模型或导入环境变量'), false)
  assert.equal(modalSrc.includes('保存此模型'), false)
  assert.equal(modalSrc.includes('模型标识 (Model ID / 模型代号)'), false)

  const msgListSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/chat/MessageList.vue'),
    'utf-8',
  )
  assert.ok(msgListSrc.includes('resolveModelDisplayName('))
})
