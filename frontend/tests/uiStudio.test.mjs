import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC_DIR = path.resolve(__dirname, '../src')

// 测试期模块解析钩子：对齐 Vite 的 '@/' 别名、无扩展名 TS 导入与 '?raw' 文本导入
function resolveTsCandidate(absBase) {
  const candidates = [absBase, `${absBase}.ts`, path.join(absBase, 'index.ts')]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const [bare, query] = specifier.split('?')
    const suffix = query ? `?${query}` : ''
    if (bare.startsWith('@/')) {
      const hit = resolveTsCandidate(path.join(SRC_DIR, bare.slice(2)))
      if (hit) return { url: pathToFileURL(hit).href + suffix, shortCircuit: true }
    }
    if ((bare.startsWith('./') || bare.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      const parentPath = fileURLToPath(context.parentURL)
      if (parentPath.startsWith(SRC_DIR)) {
        const hit = resolveTsCandidate(path.resolve(path.dirname(parentPath), bare))
        if (hit) return { url: pathToFileURL(hit).href + suffix, shortCircuit: true }
      }
    }
    if (query === 'raw') {
      const resolved = nextResolve(bare, context)
      return { ...resolved, url: `${resolved.url}?raw`, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('?raw')) {
      const text = fs.readFileSync(fileURLToPath(url.slice(0, -4)), 'utf8')
      return {
        format: 'module',
        source: `export default ${JSON.stringify(text)}`,
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})

const compiler = await import('../src/utils/uiStudioCompiler.ts')
const patch = await import('../src/utils/uiStudioPatch.ts')
const bridge = await import('../src/utils/uiStudioBridge.ts')
const sfc = await import('../src/utils/uiStudioSfcCompiler.ts')
const templates = await import('../src/utils/uiStudioTemplates.ts')
const apiInspector = await import('../src/utils/uiStudioApiInspector.ts')

const now = Date.now()
const vf = (p, content, kind) => ({ path: p, content, kind, updatedAt: now })

const MULTI_FILE_PROJECT = [
  vf(
    'index.html',
    [
      '<!DOCTYPE html>',
      '<html lang="zh-CN">',
      '<head>',
      '  <meta charset="UTF-8">',
      '  <link rel="stylesheet" href="./styles/main.css">',
      '  <link rel="stylesheet" href="https://cdn.example.com/missing.css">',
      '  <script type="importmap">{"imports":{"dayjs":"https://esm.sh/dayjs@1"}}</script>',
      '</head>',
      '<body>',
      '  <main class="shell">',
      '    <section class="hero"><h1 id="title">XCWeb 工坊</h1>',
      '      <button class="btn primary">立即体验</button>',
      '    </section>',
      '  </main>',
      '  <script src="./scripts/app.js"></script>',
      '  <script src="./scripts/absent.js"></script>',
      '  <script type="module">import dayjs from "dayjs"; import confetti from "canvas-confetti"; console.log(dayjs, confetti)</script>',
      '</body>',
      '</html>',
    ].join('\n'),
    'html',
  ),
  vf('styles/main.css', '.btn { padding: 8px 16px; border-radius: 6px; }\n.hero { display: flex; gap: 12px; }', 'css'),
  vf('scripts/app.js', 'window.__XC_APP_BOOTED__ = "booted-marker-7731"', 'js'),
]

test('analyzeStudioDependencies: 识别 resolved_local / resolved_cdn / missing_external 三态依赖', () => {
  const deps = compiler.analyzeStudioDependencies(MULTI_FILE_PROJECT, 'index.html', {})
  const byRaw = (raw) => deps.find((d) => d.rawSpecifier === raw)

  assert.equal(byRaw('./styles/main.css')?.status, 'resolved_local')
  assert.equal(byRaw('./styles/main.css')?.kind, 'stylesheet')
  assert.equal(byRaw('./scripts/app.js')?.status, 'resolved_local')
  assert.equal(byRaw('./scripts/absent.js')?.status, 'missing_external')
  assert.equal(byRaw('dayjs')?.status, 'resolved_cdn')
  assert.equal(byRaw('canvas-confetti')?.status, 'missing_external')

  const mapped = compiler.analyzeStudioDependencies(MULTI_FILE_PROJECT, 'index.html', {
    'canvas-confetti': 'https://esm.sh/canvas-confetti@1',
  })
  const confetti = mapped.find((d) => d.rawSpecifier === 'canvas-confetti')
  assert.equal(confetti?.status, 'resolved_cdn')
  assert.equal(confetti?.cdnUrl, 'https://esm.sh/canvas-confetti@1')
})

test('analyzeStudioDependencies: .vue 单文件组件识别为 compiled_sfc', () => {
  const vueTemplate = templates.getStudioTemplateById('vue-pricing-card')
  assert.ok(vueTemplate, '需提供 vue-pricing-card 模板')
  assert.deepEqual(
    templates.STUDIO_TEMPLATES.map((t) => t.id).sort(),
    ['metrics-dashboard', 'saas-landing', 'vue-pricing-card'],
  )
  const deps = compiler.analyzeStudioDependencies(vueTemplate.files, vueTemplate.entryFile, {})
  assert.ok(deps.some((d) => d.status === 'compiled_sfc'), 'Vue SFC 应标记为 compiled_sfc')
  assert.equal(deps.some((d) => d.status === 'missing_external' && d.rawSpecifier === 'vue'), false, 'vue 自身应离线解析')
})

test('injectDeterministicNodeIds: 为 body 内可见元素注入稳定 data-xc-node，跳过 script/style', () => {
  const html = '<html><head><style>p{}</style></head><body><div><p>A</p><span>B</span></div><script>1</script></body></html>'
  const first = compiler.injectDeterministicNodeIds(html)
  const second = compiler.injectDeterministicNodeIds(html)
  assert.equal(first, second, '同一输入需产生确定性节点编号')
  assert.match(first, /<div[^>]*data-xc-node="n_1"/)
  assert.match(first, /<p[^>]*data-xc-node="n_\d+"/)
  assert.doesNotMatch(first, /<script[^>]*data-xc-node/)
  assert.doesNotMatch(first, /<style[^>]*data-xc-node/)
})

test('compileStudioProject: 内联本地 CSS/JS、注入 data-xc-node、覆盖层样式与检查器脚本', async () => {
  const token = bridge.createStudioBridgeToken()
  const result = await compiler.compileStudioProject({
    files: MULTI_FILE_PROJECT,
    entryFile: 'index.html',
    bridgeToken: token,
    overrideRules: [{ key: 'k1', selector: '.btn', styles: { 'border-radius': '14px' } }],
    cdnMappings: {},
    isDark: true,
  })
  assert.equal(result.compileError, null)
  const doc = result.srcdoc
  assert.ok(doc.includes('padding: 8px 16px'), '本地 CSS 应内联')
  assert.ok(doc.includes('booted-marker-7731'), '本地 JS 应内联')
  assert.doesNotMatch(doc, /href="\.\/styles\/main\.css"/)
  assert.doesNotMatch(doc, /src="\.\/scripts\/app\.js"/)
  assert.match(doc, /data-xc-node="n_\d+"/)
  assert.match(doc, /<style[^>]*id="xc-studio-overrides"/)
  assert.ok(/border-radius:\s*14px/.test(doc), '覆盖层规则应编译进预览')
  assert.ok(doc.includes('data-xc-studio-internal="true"'))
  assert.ok(doc.includes(token), '检查器脚本需携带本次桥接令牌')
  assert.ok(Array.isArray(result.dependencies) && result.dependencies.length > 0)
})

test('stripStudioArtifacts*: 导出时彻底剥离 data-xc-node、overlay、覆盖层与内部脚本', async () => {
  const token = bridge.createStudioBridgeToken()
  const rules = [{ key: 'k1', selector: '.btn', styles: { 'border-radius': '14px' } }]
  const { srcdoc } = await compiler.compileStudioProject({
    files: MULTI_FILE_PROJECT,
    entryFile: 'index.html',
    bridgeToken: token,
    overrideRules: rules,
    cdnMappings: {},
    isDark: false,
  })
  const polluted = srcdoc.replace(
    '</body>',
    '<div id="xc-studio-inspector-overlay" data-xc-studio-internal="true"><i></i></div></body>',
  )
  const stripped = compiler.stripStudioArtifactsFromHtml(polluted)
  for (const text of [stripped, await compiler.stripStudioArtifactsAndBuildCleanHtml(MULTI_FILE_PROJECT, 'index.html', rules, {})]) {
    assert.ok(text.length > 0)
    assert.doesNotMatch(text, /data-xc-node/)
    assert.doesNotMatch(text, /xc-studio-inspector-overlay/)
    assert.doesNotMatch(text, /data-xc-studio-internal/)
    assert.doesNotMatch(text, /id="xc-studio-overrides"/)
    assert.equal(text.includes(token), false, '导出产物不得残留桥接令牌')
    assert.ok(text.includes('立即体验'), '业务内容需完整保留')
  }
  const exported = await compiler.stripStudioArtifactsAndBuildCleanHtml(MULTI_FILE_PROJECT, 'index.html', rules, {})
  assert.ok(exported.includes('booted-marker-7731'), '导出单文件需内联本地脚本')
  assert.match(exported, /border-radius:\s*14px/)
  assert.equal(/14px\s*!important/.test(exported), false, '导出写回应为标准属性，不带 !important')

  const cleanFiles = compiler.buildCleanExportFiles(
    MULTI_FILE_PROJECT.map((f) => (f.kind === 'html' ? { ...f, content: compiler.injectDeterministicNodeIds(f.content) } : f)),
    rules,
  )
  assert.equal(cleanFiles.some((f) => f.content.includes('data-xc-node')), false)
  assert.match(cleanFiles.find((f) => f.path === 'styles/main.css').content, /\.btn\s*\{[^}]*border-radius:\s*14px/)
})

test('uiStudioSfcCompiler: 解析 template / script setup / style scoped 并生成 data-v 作用域', async () => {
  const source = [
    '<template>',
    '  <div class="card"><h2 class="title">{{ plan }}</h2><button @click="count++">+{{ count }}</button></div>',
    '</template>',
    '<script setup>',
    "import { ref, computed } from 'vue'",
    "const plan = ref('专业版')",
    'const count = ref(0)',
    'const doubled = computed(() => count.value * 2)',
    '</script>',
    '<style scoped>',
    '.card { padding: 24px; }',
    '.title { color: #2563eb; }',
    '</style>',
  ].join('\n')

  const parsed = sfc.parseVueSfc(source)
  assert.ok(parsed.template.includes('class="card"'))
  assert.ok((parsed.scriptSetup ?? parsed.script ?? '').includes("ref('专业版')"))
  const styleBlocks = parsed.styles ?? [parsed.style]
  assert.ok(styleBlocks.some((s) => s && s.scoped === true))

  const files = [vf('App.vue', source, 'vue')]
  const mockLoader = async () => 'export const createApp = () => ({ mount() {} }); export const ref = (v) => ({ value: v });'
  const out = await sfc.compileVueSfcToHtml(files, {}, mockLoader)
  const html = out.html
  assert.ok(html && html.length > 0, 'SFC 需成功编译为可执行 HTML')
  assert.deepEqual(out.errors, [])
  assert.ok(html.includes('<script type="importmap">'))
  assert.ok(html.includes('data:text/javascript'), '运行时需以内联 data URL 离线注入，不依赖 CDN')
  assert.equal(html.includes('esm.sh'), false)
  const scopeMatch = html.match(/data-v-([a-z0-9]+)/i)
  assert.ok(scopeMatch, '需生成 data-v-xxxx 作用域属性')
  const scopeAttr = `data-v-${scopeMatch[1]}`
  assert.ok(new RegExp(`\\.card\\[${scopeAttr}\\]`).test(html), 'scoped 选择器需追加属性约束')
  assert.ok(new RegExp(`\\.title\\[${scopeAttr}\\]`).test(html))
  assert.ok(/return\s*\{[^}]*plan[^}]*count[^}]*\}/s.test(html) || /plan[\s\S]*count[\s\S]*doubled/.test(html), 'script setup 顶层声明需暴露给模板')
})

test('extractUiPatchBundle: 抽取 xc-ui-patch 并严格校验 op 字段', () => {
  const md = [
    '已为按钮升级圆角与层级。',
    '```xc-ui-patch',
    JSON.stringify({
      summary: '按钮圆角与文案优化',
      operations: [
        { op: 'set_style', selector: '.btn', styles: { 'border-radius': '12px' } },
        { op: 'update_text', selector: '#title', text: 'XCWeb UI 工坊' },
        { op: 'append_css', cssText: '.hero{gap:20px}' },
      ],
    }),
    '```',
  ].join('\n')
  const { bundle, error } = patch.extractUiPatchBundle(md)
  assert.equal(error ?? undefined, undefined)
  assert.equal(bundle.summary, '按钮圆角与文案优化')
  assert.equal(bundle.operations.length, 3)

  assert.equal(patch.extractUiPatchBundle('没有补丁块的普通回复').bundle, null)
  const badOp = patch.extractUiPatchBundle('```xc-ui-patch\n{"summary":"x","operations":[{"op":"rm_rf","selector":"body"}]}\n```')
  assert.equal(badOp.bundle, null)
  assert.ok(badOp.error)
  const badJson = patch.extractUiPatchBundle('```xc-ui-patch\n{summary: broken\n```')
  assert.equal(badJson.bundle, null)
  assert.ok(badJson.error)
})

test('extractUiPatchBundle: 拦截 replace_fragment 中的 script / on* 事件 / javascript: 注入', () => {
  const payloads = [
    '<div><script>alert(1)</script></div>',
    '<img src="x" onerror="alert(1)">',
    '<button ONCLICK="steal()">x</button>',
    '<a href="javascript:alert(1)">x</a>',
  ]
  for (const html of payloads) {
    const md = '```xc-ui-patch\n' + JSON.stringify({
      summary: 'evil',
      operations: [{ op: 'replace_fragment', selector: '.hero', html }],
    }) + '\n```'
    const { bundle, error } = patch.extractUiPatchBundle(md)
    assert.equal(bundle, null, `应拦截恶意片段: ${html}`)
    assert.ok(error)
  }
})

test('compileOverrideRulesToCss: 生成 !important 预览规则并支持 @media 包装', () => {
  const css = patch.compileOverrideRulesToCss([
    { key: 'a', selector: '.btn', styles: { padding: '10px 20px' } },
    { key: 'b', selector: '.hero', media: '(max-width: 768px)', styles: { 'flex-direction': 'column' } },
  ])
  assert.match(css, /\.btn\s*\{[^}]*padding:\s*10px 20px\s*!important/)
  assert.match(css, /@media\s*\(max-width: 768px\)\s*\{[\s\S]*\.hero[\s\S]*flex-direction:\s*column/)

  // 检查器生成的子代组合器选择器需放行，而规则块注入需拦截
  const childCss = patch.compileOverrideRulesToCss([
    { key: 'c', selector: 'main > section > button.btn', styles: { gap: '8px' } },
    { key: 'd', selector: '.x{} body', styles: { display: 'none' } },
  ])
  assert.ok(childCss.includes('main > section > button.btn'))
  assert.equal(childCss.includes('display'), false, '含 { } 的恶意选择器必须被丢弃')
})

test('applyUiPatchOperationsToVfs: set_style 写入覆盖层、update_text 改写源码并保持输入不可变', () => {
  const filesSnapshot = JSON.stringify(MULTI_FILE_PROJECT)
  const res = patch.applyUiPatchOperationsToVfs(MULTI_FILE_PROJECT, [], [
    { op: 'set_style', selector: '.btn', styles: { 'border-radius': '12px' } },
    { op: 'update_text', selector: '#title', text: 'XCWeb UI 工坊' },
  ])
  assert.equal(res.ok, true, res.error)
  assert.ok(res.overrideRules.some((r) => r.selector === '.btn' && r.styles['border-radius'] === '12px'))
  const html = res.files.find((f) => f.path === 'index.html').content
  assert.ok(html.includes('XCWeb UI 工坊'))
  assert.equal(html.includes('>XCWeb 工坊<'), false)
  assert.equal(JSON.stringify(MULTI_FILE_PROJECT), filesSnapshot, '不得原地修改入参 VFS')

  const miss = patch.applyUiPatchOperationsToVfs(MULTI_FILE_PROJECT, [], [
    { op: 'update_text', selector: '#definitely-not-exist', text: 'x' },
  ])
  assert.equal(miss.ok, false)
  assert.ok(miss.error)
})

test('computeUnifiedDiff: 输出标准行级 unified diff', () => {
  const diff = patch.computeUnifiedDiff('a\nb\nc\n', 'a\nB\nc\nd\n', 'index.html')
  assert.match(diff, /^--- a\/index\.html/m)
  assert.match(diff, /^\+\+\+ b\/index\.html/m)
  assert.match(diff, /^@@ /m)
  assert.match(diff, /^-b$/m)
  assert.match(diff, /^\+B$/m)
  assert.match(diff, /^\+d$/m)
  assert.match(diff, /^ a$/m)
  assert.equal(patch.computeUnifiedDiff('same\n', 'same\n', 'x.css').includes('@@'), false)
})

test('uiStudioBridge: 伪造 origin=null 但 source 不匹配或 token 错误时必须拒绝', () => {
  const iframeWin = { name: 'studio-iframe' }
  const attackerWin = { name: 'attacker' }
  const token = bridge.createStudioBridgeToken()
  assert.ok(typeof token === 'string' && token.length >= 16)
  assert.notEqual(token, bridge.createStudioBridgeToken())

  const verify = bridge.createStudioMessageVerifier(() => iframeWin, token)
  const ok = { origin: 'null', source: iframeWin, data: { type: 'XC_STUDIO_READY', token } }
  assert.equal(verify(ok), true)
  assert.equal(verify({ origin: 'null', source: attackerWin, data: { type: 'XC_STUDIO_SELECT', token } }), false)
  assert.equal(verify({ origin: 'null', source: iframeWin, data: { type: 'XC_STUDIO_SELECT', token: 'forged' } }), false)
  assert.equal(verify({ origin: 'null', source: iframeWin, data: null }), false)
  assert.equal(verify({ origin: 'null', source: null, data: { type: 'XC_STUDIO_SELECT', token } }), false)

  const detached = bridge.createStudioMessageVerifier(() => null, token)
  assert.equal(detached({ origin: 'null', source: null, data: { token } }), false)

  const script = bridge.buildStudioInspectorScript(token)
  assert.ok(script.startsWith('<script data-xc-studio-internal="true"'))
  assert.ok(script.includes(token))
  assert.equal(/<script[^>]+src=/.test(script), false, '检查器脚本不得引入外部依赖')
  const body = script.replace(/^<script[^>]*>/, '').replace(/<\/script>\s*$/, '')
  assert.doesNotThrow(() => new vm.Script(body), '注入 iframe 的检查器脚本需语法完整可解析')
  for (const type of ['XC_STUDIO_READY', 'XC_STUDIO_SELECT', 'XC_STUDIO_HOVER', 'XC_STUDIO_BOX_DRAG_UPDATE', 'XC_STUDIO_ERROR', 'XC_STUDIO_APPLY_OVERRIDES', 'XC_STUDIO_SET_MODE']) {
    assert.ok(body.includes(type), `检查器脚本需支持 ${type} 协议`)
  }
})

test('uiStudioStore: 手工调参覆盖层、拖动不入栈、Undo/Redo 快照栈与 40 步上限', async () => {
  const { createPinia, setActivePinia } = await import('pinia')
  const { useUiStudioStore } = await import('../src/stores/uiStudioStore.ts')
  setActivePinia(createPinia())
  const store = useUiStudioStore()

  await store.loadTemplate('saas-landing', { isDark: true })
  assert.equal(store.snapshots.length, 1)
  assert.equal(store.snapshots[0].source, 'init')
  assert.equal(store.canUndo, false)
  assert.ok(store.compiledSrcdoc.includes('data-xc-node'))
  assert.ok(store.dependencies.some((d) => d.status === 'resolved_local'))

  // 连续拖拽：仅更新覆盖层 CSS，不写入快照
  const revBeforeDrag = store.compileRevision
  for (const px of ['10px', '14px', '18px']) {
    store.applyManualStyleChange({ selector: '.btn', styles: { paddingTop: px }, recordSnapshot: false })
  }
  assert.equal(store.snapshots.length, 1, '拖拽过程中不得产生历史快照')
  assert.match(store.overridesCssText, /\.btn\s*\{[^}]*padding-top:\s*18px\s*!important/)
  assert.ok(store.compileRevision > revBeforeDrag, '覆盖层变化需递增 compileRevision')

  // 松手提交：写入快照，before 取拖拽开始前状态
  store.applyManualStyleChange({ selector: '.btn', styles: { paddingTop: '20px' }, recordSnapshot: true })
  assert.equal(store.snapshots.length, 2)
  const snap = store.snapshots[1]
  assert.equal(snap.source, 'manual')
  assert.deepEqual(snap.overridesBefore, [])
  assert.equal(snap.overridesAfter[0].styles['padding-top'], '20px')

  assert.equal(await store.undo(), true)
  assert.equal(store.overrideRules.length, 0)
  assert.equal(store.canRedo, true)
  assert.equal(await store.redo(), true)
  assert.equal(store.overrideRules[0].styles['padding-top'], '20px')
  assert.equal(await store.redo(), false)

  // AI Patch：写入 VFS 与快照并可撤销
  const htmlBefore = store.files.find((f) => f.path === store.entryFile).content
  const firstHeading = htmlBefore.match(/<h1[^>]*>/)
  assert.ok(firstHeading, 'saas-landing 模板需包含 h1')
  const res = await store.applyPatchBundle({
    summary: 'AI 强化标题',
    operations: [{ op: 'update_text', selector: 'h1', text: 'QA 验收标题' }],
  }, 'ai', 'h1')
  assert.equal(res.ok, true, res.error)
  assert.ok(res.snapshotId)
  assert.equal(store.snapshots.at(-1).source, 'ai')
  assert.ok(store.files.find((f) => f.path === store.entryFile).content.includes('QA 验收标题'))
  await store.undo()
  assert.equal(store.files.find((f) => f.path === store.entryFile).content, htmlBefore)
  assert.equal(store.overrideRules[0].styles['padding-top'], '20px', '撤销 AI 补丁不得回退手工覆盖层')

  // 从历史中间点提交新修改会截断 redo 分支
  store.applyManualStyleChange({ selector: '.btn', styles: { borderRadius: '9px' } })
  assert.equal(store.canRedo, false)

  for (let i = 0; i < 45; i++) {
    store.applyManualStyleChange({ selector: '.btn', styles: { marginTop: `${i}px` } })
  }
  assert.equal(store.snapshots.length, 40, '快照栈最多保留 40 步')
  assert.equal(store.snapshotIndex, 39)

  const exported = await store.exportSingleHtml()
  assert.doesNotMatch(exported, /data-xc-node|data-xc-studio-internal|xc-studio-overrides/)
  assert.match(exported, /margin-top:\s*44px/)
})

test('uiStudioStore: loadFromChatArtifact 导入 html 片段 / css / vue 并生成 import 快照', async () => {
  const { createPinia, setActivePinia } = await import('pinia')
  const { useUiStudioStore } = await import('../src/stores/uiStudioStore.ts')
  setActivePinia(createPinia())
  const store = useUiStudioStore()

  await store.loadFromChatArtifact('<div class="card"><button class="cta">提交</button></div>', 'html', '对话卡片')
  assert.equal(store.projectTitle, '对话卡片')
  assert.equal(store.entryFile, 'index.html')
  assert.equal(store.snapshots.length, 1)
  assert.equal(store.snapshots[0].source, 'import')
  assert.ok(store.files[0].content.includes('<!DOCTYPE html>'), '片段需包裹为完整文档')
  assert.ok(store.compiledSrcdoc.includes('class="cta"'))
  assert.equal(store.messages.length, 0)

  await store.loadFromChatArtifact('.btn { color: red; }', 'css', '样式导入')
  assert.ok(store.files.some((f) => f.path === 'styles/main.css' && f.content.includes('color: red')))
  assert.ok(store.compiledSrcdoc.includes('color: red'))

  const vueSrc = '<template><div class="p">{{ n }}</div></template>\n<script setup>\nimport { ref } from \'vue\'\nconst n = ref(1)\n</script>\n<style scoped>.p{color:blue}</style>'
  await store.loadFromChatArtifact(vueSrc, 'vue', 'Vue 导入')
  assert.equal(store.entryFile, 'app.vue')
  assert.equal(store.files[0].kind, 'vue')
  assert.ok(store.dependencies.some((d) => d.status === 'compiled_sfc'))
  assert.match(store.compiledSrcdoc, /\.p\[data-v-[0-9a-f]+\]/)
})

test('uiStudio 源码纯净度：无 Emoji、iframe 禁用 allow-same-origin', () => {
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
  const studioFiles = [
    'types/uiStudio.ts',
    'utils/uiStudioTemplates.ts',
    'utils/uiStudioSfcCompiler.ts',
    'utils/uiStudioCompiler.ts',
    'utils/uiStudioPatch.ts',
    'utils/uiStudioIdb.ts',
    'utils/uiStudioBridge.ts',
    'utils/uiStudioAgentPrompt.ts',
    'stores/uiStudioStore.ts',
    'composables/useUiStudioStream.ts',
    'components/studio/UiFileSidebar.vue',
    'components/studio/UiCanvasStage.vue',
    'components/studio/UiBoxModelPanel.vue',
    'components/studio/UiApiInspectorPanel.vue',
    'components/studio/UiAgentChatPanel.vue',
    'components/studio/UiDiffModal.vue',
    'components/studio/UiStudioWorkspace.vue',
  ]
  for (const rel of studioFiles) {
    const abs = path.join(SRC_DIR, rel)
    assert.ok(fs.existsSync(abs), `缺少 UI Studio 文件: ${rel}`)
    const text = fs.readFileSync(abs, 'utf8')
    assert.equal(emoji.test(text), false, `${rel} 不得包含 Emoji`)
  }
  const canvas = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiCanvasStage.vue'), 'utf8')
  assert.equal(canvas.includes('allow-same-origin'), false)
  assert.ok(canvas.includes('allow-scripts'))
  assert.ok(canvas.includes('createStudioMessageVerifier'))

  const viteCfg = fs.readFileSync(path.resolve(__dirname, '../vite.config.ts'), 'utf8')
  assert.ok(viteCfg.includes('vendor-vue-browser-compiler'))
})

test('沙箱运行时垫片、场景切换与灰阶配色回归校验', async () => {
  const token = bridge.createStudioBridgeToken()
  const shimTag = bridge.buildStudioSandboxRuntimeShim(token)
  assert.ok(shimTag.startsWith('<script data-xc-studio-internal="true"'))
  const shimBody = shimTag.replace(/^<script[^>]*>/, '').replace(/<\/script>\s*$/, '')
  assert.doesNotThrow(() => new vm.Script(shimBody), '运行时垫片脚本需语法完整可解析')

  const inspectorBody = bridge
    .buildStudioInspectorScript(token)
    .replace(/^<script[^>]*>/, '')
    .replace(/<\/script>\s*$/, '')
  for (const proto of ['XC_STUDIO_SCENES', 'XC_STUDIO_ACTIVATE_SCENE', 'XC_STUDIO_MOCK_NOTICE', 'XC_STUDIO_SCENE_ACTIVATED']) {
    assert.ok(inspectorBody.includes(proto) || shimBody.includes(proto), `需支持 ${proto} 协议`)
  }

  // 验证站内根路径 /css/main.css 可从子目录正确归一到根目录
  assert.equal(sfc.resolveRelativeStudioPath('pages/sub/index.html', '/css/main.css'), 'css/main.css')

  // 验证垫片插入在 importmap 之后且严格位于可执行脚本之前，导出时完全剥离
  const compiled = await compiler.compileStudioProject({
    files: MULTI_FILE_PROJECT,
    entryFile: 'index.html',
    bridgeToken: token,
    overrideRules: [],
    cdnMappings: {},
    isDark: true,
  })
  const doc = compiled.srcdoc
  const mapEnd = doc.indexOf('</script>', doc.indexOf('type="importmap"'))
  const shimPos = doc.indexOf('window.__XC_STUDIO_SHIM_ACTIVE__')
  const appScriptPos = doc.indexOf('booted-marker-7731')
  assert.ok(mapEnd > 0 && shimPos > mapEnd && appScriptPos > shimPos, '垫片需位于 importmap 之后且先于业务脚本执行')

  const withSceneForce = doc.replace('</head>', '<style id="xc-studio-scene-force" data-xc-studio-internal="true">.x{display:flex}</style></head>')
  const clean = compiler.stripStudioArtifactsFromHtml(withSceneForce)
  assert.equal(clean.includes('__XC_STUDIO_SHIM_ACTIVE__'), false)
  assert.equal(clean.includes('xc-studio-scene-force'), false)

  // 验证石墨灰深色主题与左侧栏默认折叠 / 引导接入 / 零 Emoji
  const styleCss = fs.readFileSync(path.join(SRC_DIR, 'style.css'), 'utf8')
  assert.ok(styleCss.includes('--bg-page: #18191C'), '深色主底色应为石墨灰而非纯黑')
  assert.equal(/--bg-page:\s*#000000/i.test(styleCss), false)

  const sidebar = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiFileSidebar.vue'), 'utf8')
  for (const railId of ['rail-tab-scenes', 'rail-tab-files', 'rail-tab-import', 'rail-tab-deps']) {
    assert.ok(sidebar.includes(railId), `左侧窄图标轨应包含 ${railId}`)
  }
  assert.match(sidebar, /isSourceEditorOpen\s*=\s*ref<boolean>\(false\)/)
  assert.ok(sidebar.includes('页面与模态框视图'))

  const onboarding = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiStudioOnboarding.vue'), 'utf8')
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(onboarding), false, '引导组件不得包含 Emoji')
  assert.ok(onboarding.includes('tour-spotlight-frame') && onboarding.includes('tour-dim-mask'), '引导应采用区域高光框选与四周暗化层')
  assert.equal(onboarding.includes('flex items-center justify-center p-4 bg-black/55'), false, '引导不应退化为居中模态弹窗遮罩')

  const workspace = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiStudioWorkspace.vue'), 'utf8')
  assert.ok(workspace.includes('UiStudioOnboarding'))
  assert.ok(workspace.includes('xcweb_ui_studio_onboarding_v2') && workspace.includes('pendingFirstLoginTour'), '引导完成状态应升级为 v2 并响应首次登录标记')
  assert.ok(workspace.includes('resize-left-handle') && workspace.includes('resize-right-handle'), '工作区应支持左右栏拖拽调宽分隔条')
  assert.ok(workspace.includes('leftSidebarWidth') && workspace.includes('rightPanelWidth'))

  const authStoreSrc = fs.readFileSync(path.join(SRC_DIR, 'stores/authStore.ts'), 'utf8')
  assert.ok(authStoreSrc.includes('loginCount <= 1') && authStoreSrc.includes('pendingFirstLoginTour'), '登录返回 loginCount <= 1 时应触发新版指引向导')

  // 验证自定义暗灰下拉框与品牌化 select 规则
  assert.ok(sidebar.includes('scene-picker-trigger') && sidebar.includes('role="combobox"') && sidebar.includes('role="listbox"'))
  assert.equal(/<select[^>]*aria-label="选择要预览的页面或模态框"/.test(sidebar), false, '场景切换不得继续使用原生未美化 select')
  assert.ok(styleCss.includes('.studio-branded-select') && styleCss.includes('appearance: base-select'))
  const boxPanelSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiBoxModelPanel.vue'), 'utf8')
  assert.ok(boxPanelSrc.includes('studio-branded-select'))

  // 验证 postToIframe 剥离 Vue Proxy 且 applySceneActivation 检查计算样式保留原生布局
  const canvasSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiCanvasStage.vue'), 'utf8')
  assert.ok(canvasSrc.includes('JSON.parse(') && canvasSrc.includes('JSON.stringify('), 'postToIframe 需剥离 Vue 响应式 Proxy 防 DataCloneError')
  assert.ok(inspectorBody.includes('window.getComputedStyle(viewTargetEl)') || inspectorBody.includes('getComputedStyle(parentEl)'), 'applySceneActivation 需按 computedStyle 决定是否补充 display 以保留 grid/flex 布局')
})

test('元素接口调用分析、保图标改字与引导防遮挡回归校验', () => {
  const token = bridge.createStudioBridgeToken()
  const shimBody = bridge
    .buildStudioSandboxRuntimeShim(token)
    .replace(/^<script[^>]*>/, '')
    .replace(/<\/script>\s*$/, '')
  const inspectorBody = bridge
    .buildStudioInspectorScript(token)
    .replace(/^<script[^>]*>/, '')
    .replace(/<\/script>\s*$/, '')

  assert.doesNotThrow(() => new vm.Script(shimBody), '垫片脚本应可完整解析')
  assert.doesNotThrow(() => new vm.Script(inspectorBody), '探针脚本应可完整解析')
  for (const proto of [
    'XC_STUDIO_API_TRACE',
    'XC_STUDIO_PROBE_ELEMENT_API',
    'XC_STUDIO_PROBE_DONE',
    'XC_STUDIO_UPDATE_TEXT',
    'XC_STUDIO_INLINE_TEXT_COMMIT',
  ]) {
    assert.ok(
      shimBody.includes(proto) || inspectorBody.includes(proto),
      `桥接脚本应支持 ${proto}`,
    )
  }

  // 1. 测试静态调用链分析：API_CONFIG.baseURL + addEventListener 多跳 + 内联事件 + 表单 action
  const mockFiles = [
    {
      path: 'index.html',
      kind: 'html',
      updatedAt: 1,
      content: `<form id="loginForm" action="/api/fallback" method="POST"><button id="btnLogin" type="button">登录</button></form><button id="btnStats" onclick="loadDashboard()">统计</button>`,
    },
    {
      path: 'js/state.js',
      kind: 'js',
      updatedAt: 1,
      content: `var API_CONFIG = { baseURL: '/api/v1' };`,
    },
    {
      path: 'js/auth.js',
      kind: 'js',
      updatedAt: 1,
      content: `
function performLogin(payload) {
  return fetch(API_CONFIG.baseURL + '/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}
function handleLoginSubmit() {
  return performLogin({ account: 'demo' });
}
function loadDashboard() {
  return fetch(API_CONFIG.baseURL + '/stats/overview');
}
$('#btnLogin').addEventListener('click', handleLoginSubmit);
`,
    },
  ]

  const loginBtnCalls = apiInspector.analyzeElementApiCalls(
    {
      xcNodeId: 'n1',
      selector: '#btnLogin',
      tagName: 'button',
      idAttr: 'btnLogin',
      classList: ['btn'],
      textPreview: '登录',
      outerHTML: '<button id="btnLogin" type="button">登录</button>',
      rect: { width: 120, height: 40, top: 0, left: 0 },
      computedStyles: {},
      boxModel: {
        margin: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
        border: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
        padding: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
        width: '120px',
        height: '40px',
        boxSizing: 'border-box',
      },
      parentLayout: {
        tagName: 'form',
        display: 'block',
        flexDirection: 'row',
        justifyContent: 'normal',
        alignItems: 'normal',
        gap: '0px',
        gridTemplateColumns: 'none',
      },
    },
    mockFiles,
  )
  assert.ok(
    loginBtnCalls.some((c) => c.method === 'POST' && c.url === '/api/v1/auth/login'),
    `应解析多跳 POST /api/v1/auth/login，实际: ${JSON.stringify(loginBtnCalls)}`,
  )

  const inlineStatsCalls = apiInspector.analyzeElementApiCalls(
    {
      xcNodeId: 'n2',
      selector: '#btnStats',
      tagName: 'button',
      idAttr: 'btnStats',
      classList: [],
      textPreview: '统计',
      inlineHandlers: { onclick: 'loadDashboard()' },
      formAction: '/api/v1/export',
      formMethod: 'POST',
      outerHTML: '<button id="btnStats" onclick="loadDashboard()">统计</button>',
      rect: { width: 100, height: 36, top: 0, left: 0 },
      computedStyles: {},
      boxModel: {
        margin: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
        border: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
        padding: { top: '0px', right: '0px', bottom: '0px', left: '0px' },
        width: '100px',
        height: '36px',
        boxSizing: 'border-box',
      },
      parentLayout: {
        tagName: 'body',
        display: 'block',
        flexDirection: 'row',
        justifyContent: 'normal',
        alignItems: 'normal',
        gap: '0px',
        gridTemplateColumns: 'none',
      },
    },
    mockFiles,
  )
  assert.ok(
    inlineStatsCalls.some((c) => c.method === 'GET' && c.url === '/api/v1/stats/overview'),
    `应解析内联 onclick 调用链 GET /api/v1/stats/overview，实际: ${JSON.stringify(inlineStatsCalls)}`,
  )
  assert.ok(
    inlineStatsCalls.some((c) => c.method === 'POST' && c.url === '/api/v1/export'),
    '应识别 formAction + formMethod',
  )

  // 2. 验证 update_text 保留按钮内 <svg> 子图标
  const vfsWithSvgBtn = [
    {
      path: 'index.html',
      kind: 'html',
      updatedAt: 1,
      content: '<html><body><button id="saveBtn"><svg viewBox="0 0 16 16"><path d="M0 0"></path></svg> 原按钮文字</button></body></html>',
    },
  ]
  const textPatchRes = patch.applyUiPatchOperationsToVfs(vfsWithSvgBtn, [], [
    { op: 'update_text', selector: '#saveBtn', text: '保存并提交' },
  ])
  assert.equal(textPatchRes.ok, true)
  const patchedHtml = textPatchRes.files[0].content
  assert.ok(patchedHtml.includes('<svg viewBox="0 0 16 16"><path d="M0 0"></path></svg>'), 'update_text 不得破坏按钮内 <svg> 子元素')
  assert.ok(patchedHtml.includes('保存并提交'), 'update_text 应替换为新文字')
  assert.equal(patchedHtml.includes('原按钮文字'), false)

  // 3. 验证 UI 组件源码回归契约与零 Emoji
  const onboardingSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiStudioOnboarding.vue'), 'utf8')
  assert.ok(onboardingSrc.includes('tourCardRef') && onboardingSrc.includes('measuredCardSize'), '引导卡应实测渲染高度并钳制进可视区')
  assert.equal(onboardingSrc.includes('nextBtnRef.value?.focus'), false, '引导弹窗不得直接聚焦下一步按钮引发黑框')
  assert.ok(onboardingSrc.includes('border-0 outline-none focus:outline-none'), '引导按钮应显式清除原生黑框')

  const boxPanelSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiBoxModelPanel.vue'), 'utf8')
  for (const tid of ['element-text-input', 'save-element-text-btn', 'element-api-summary-bar']) {
    assert.ok(boxPanelSrc.includes(tid), `右侧属性检查器应包含 ${tid}`)
  }

  const apiPanelSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiApiInspectorPanel.vue'), 'utf8')
  for (const tid of ['element-api-panel', 'probe-element-api-btn']) {
    assert.ok(apiPanelSrc.includes(tid), `右侧独立接口检查器应包含 ${tid}`)
  }

  const workspaceSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiStudioWorkspace.vue'), 'utf8')
  assert.ok(workspaceSrc.includes('UiApiInspectorPanel') && workspaceSrc.includes('studio-tab-api'), '工作台右栏应挂载独立「接口」页签')
  assert.ok(workspaceSrc.includes('studio-mode') && workspaceSrc.includes('h-11') && workspaceSrc.includes('flex-nowrap'), '画布单行 44px 工具栏应整合入统一 TopBar')

  const canvasStageSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiCanvasStage.vue'), 'utf8')
  assert.ok(canvasStageSrc.includes('data-testid="canvas-status-bar"') && canvasStageSrc.includes('h-8'), '画布集成面包屑状态条需常驻固定高度防页面蹿动')
  assert.ok(canvasStageSrc.includes('data-testid="canvas-selection-slot"') && canvasStageSrc.includes('未选中元素'), '右上元素状态槽需常驻并在空闲时显示默认占位')
  assert.equal(/data-testid="canvas-status-bar"[\s\S]{0,120}v-if=/.test(canvasStageSrc), false, '画布状态条不得绑定 v-if 条件销毁')

  const inspectorSrc = fs.readFileSync(path.join(SRC_DIR, 'utils/uiStudioApiInspector.ts'), 'utf8')
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(inspectorSrc), false, '接口分析工具不得包含 Emoji')

  // 4. 验证顶栏已移除主工作台切换，改为左侧新建对话上方 contextual 入口，且工坊全面遵循主站主题令牌
  const topBarSrc = fs.readFileSync(path.join(SRC_DIR, 'components/layout/TopBar.vue'), 'utf8')
  assert.equal(topBarSrc.includes('主工作台切换'), false, 'TopBar 不得保留旧版双模式切换胶囊')

  const chatSidebarSrc = fs.readFileSync(path.join(SRC_DIR, 'components/layout/Sidebar.vue'), 'utf8')
  const switchToStudioIdx = chatSidebarSrc.indexOf('workspace-switch-to-studio')
  const newChatIdx = chatSidebarSrc.indexOf('新建认知对话')
  assert.ok(switchToStudioIdx > 0 && newChatIdx > switchToStudioIdx, '对话模式左侧栏应在新建对话上方展示 UI 工坊入口')
  assert.ok(chatSidebarSrc.includes('UI 工坊'), '对话模式入口文案应为 UI 工坊')

  const studioSidebarSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiFileSidebar.vue'), 'utf8')
  assert.ok(studioSidebarSrc.includes('workspace-switch-to-chat') && studioSidebarSrc.includes('对话'), 'UI 工坊左侧栏应展示返回对话入口')
  assert.ok(studioSidebarSrc.includes('h-14') && studioSidebarSrc.includes('w-16'), 'UI 工坊左侧栏应与主对话 Sidebar 等高对齐并支持 w-16 折叠')
  assert.equal(studioSidebarSrc.includes('w-12 shrink-0'), false, 'UI 工坊左侧栏不应保留旧版双层 48px 竖轨')

  const appSrc = fs.readFileSync(path.join(SRC_DIR, 'App.vue'), 'utf8')
  assert.ok(appSrc.includes("configStore.activeWorkspace === 'chat'") && appSrc.includes('<TopBar v-if='), '对话与工坊应各自挂载单一 TopBar 防止重复扫屏 ID')

  const studioVueFiles = [
    'components/studio/UiAgentChatPanel.vue',
    'components/studio/UiApiInspectorPanel.vue',
    'components/studio/UiBoxModelPanel.vue',
    'components/studio/UiCanvasStage.vue',
    'components/studio/UiDiffModal.vue',
    'components/studio/UiFileSidebar.vue',
    'components/studio/UiStudioOnboarding.vue',
    'components/studio/UiStudioWorkspace.vue',
  ]
  for (const rel of studioVueFiles) {
    const content = fs.readFileSync(path.join(SRC_DIR, rel), 'utf8')
    assert.equal(
      /#(1F2127|1B1D22|18191C|262932|2A2D34|212328|2E323D|0B0C0F)\b/i.test(content),
      false,
      `${rel} 不得硬编码仅深色生效的 IDE 色值，应复用主站主题令牌`,
    )
  }
})

test('窄屏防裁切布局与 srcdocRevision 防白屏/防旧模板残影回归', async () => {
  const workspaceSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiStudioWorkspace.vue'), 'utf8')
  assert.ok(workspaceSrc.includes('flex flex-row overflow-hidden bg-page text-main'), '外层工作区需始终横向排布，防止窄屏侧栏独占 100% 高度裁切右侧')
  assert.equal(workspaceSrc.includes('flex-col lg:flex-row overflow-hidden bg-page text-main'), false)
  assert.ok(workspaceSrc.includes('isFileSidebarCollapsed.value = true'), '进入窄屏时需自动收起左侧面板')

  const sidebarSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiFileSidebar.vue'), 'utf8')
  assert.ok(sidebarSrc.includes('absolute inset-y-0 left-0 w-72 max-w-[85vw] z-40'), '窄屏展开态需转为悬浮抽屉层')

  const canvasSrc = fs.readFileSync(path.join(SRC_DIR, 'components/studio/UiCanvasStage.vue'), 'utf8')
  assert.ok(canvasSrc.includes(':key="store.srcdocRevision"'), 'iframe 需绑定 srcdocRevision 重建隔离合成层防止白屏或残影')
  assert.equal(canvasSrc.includes('allow-same-origin'), false)

  const { createPinia, setActivePinia } = await import('pinia')
  const { useUiStudioStore } = await import('../src/stores/uiStudioStore.ts')
  setActivePinia(createPinia())
  const store = useUiStudioStore()
  await store.loadTemplate('saas-landing', { isDark: true })
  const revAfterLoad = store.srcdocRevision
  assert.ok(revAfterLoad >= 1)
  store.applyManualStyleChange({
    selector: '.hero',
    styles: { 'padding-top': '32px' },
    recordSnapshot: false,
  })
  assert.equal(store.srcdocRevision, revAfterLoad, '手动调参不得触发 iframe 重建，保持零重载热更新')
  await store.loadTemplate('metrics-dashboard', { isDark: true })
  assert.ok(store.srcdocRevision > revAfterLoad, '切换模板重建 srcdoc 时必须递增 srcdocRevision')
})
