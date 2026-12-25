<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { marked } from 'marked'
import hljs from '@/utils/hljs'
import { sanitizeHtml } from '@/utils/sanitizeHtml'
import { apiRequest } from '@/utils/apiClient'
import { useConfigStore } from '@/stores/configStore'
import { Play, Wand2, Pencil, Eye, RotateCcw, Check, AlertCircle, Cloud, X, Copy } from 'lucide-vue-next'

export type ArtifactSaveStatus = 'cloud' | 'local' | 'offline_error' | 'incognito'

const props = withDefaults(
  defineProps<{
    code: string
    lang?: string
    title?: string
    mode?: 'card' | 'page'
    defaultView?: 'preview' | 'code'
    isStreaming?: boolean
    editable?: boolean
    saveHandler?: (newCode: string) => Promise<ArtifactSaveStatus>
  }>(),
  {
    lang: 'html',
    title: '',
    mode: 'card',
    defaultView: 'preview',
    isStreaming: false,
    editable: false,
    saveHandler: undefined,
  },
)

const draftCode = ref<string>(props.code || '')
const appliedCode = ref<string>(props.code || '')
const isEditingCode = ref<boolean>(false)
const isSavingCode = ref<boolean>(false)
const copiedCode = ref<boolean>(false)
let copyResetTimer: ReturnType<typeof setTimeout> | null = null
const saveFeedback = ref<{ type: ArtifactSaveStatus; text: string } | null>(null)

async function handleCopyCode() {
  const textToCopy = isEditingCode.value ? draftCode.value : appliedCode.value
  if (!textToCopy) return
  try {
    await navigator.clipboard.writeText(textToCopy)
  } catch {
    const helper = document.createElement('textarea')
    helper.value = textToCopy
    helper.style.position = 'fixed'
    helper.style.opacity = '0'
    document.body.appendChild(helper)
    helper.select()
    document.execCommand('copy')
    document.body.removeChild(helper)
  }
  copiedCode.value = true
  if (copyResetTimer !== null) clearTimeout(copyResetTimer)
  copyResetTimer = setTimeout(() => {
    copiedCode.value = false
    copyResetTimer = null
  }, 1600)
}
let saveFeedbackTimer: ReturnType<typeof setTimeout> | null = null

const isDirty = computed<boolean>(
  () => props.editable && !props.isStreaming && draftCode.value !== appliedCode.value,
)

function toggleEditMode() {
  if (!props.editable || props.isStreaming) return
  if (isEditingCode.value) {
    isEditingCode.value = false
    if (isWebRunnable.value) {
      activeTab.value = 'preview'
    }
    return
  }
  draftCode.value = appliedCode.value
  isEditingCode.value = true
  if (isWebRunnable.value) {
    activeTab.value = 'code'
  }
}

function showSaveFeedback(status: ArtifactSaveStatus) {
  if (saveFeedbackTimer !== null) {
    clearTimeout(saveFeedbackTimer)
    saveFeedbackTimer = null
  }
  if (copyResetTimer !== null) {
    clearTimeout(copyResetTimer)
    copyResetTimer = null
  }
  const textMap: Record<ArtifactSaveStatus, string> = {
    cloud: '已运行并同步云端',
    local: '已运行并存本地',
    offline_error: '已存本地（云端同步失败）',
    incognito: '已运行（无痕未同步）',
  }
  saveFeedback.value = { type: status, text: textMap[status] }
  if (status !== 'offline_error') {
    saveFeedbackTimer = setTimeout(() => {
      saveFeedback.value = null
      saveFeedbackTimer = null
    }, 3200)
  }
}

async function persistEditedCode(nextCode: string) {
  if (!props.saveHandler) return
  isSavingCode.value = true
  try {
    const status = await props.saveHandler(nextCode)
    showSaveFeedback(status)
  } catch {
    showSaveFeedback('offline_error')
  } finally {
    isSavingCode.value = false
  }
}

watch(
  () => props.code,
  (next) => {
    const safeNext = next || ''
    if (props.isStreaming) {
      draftCode.value = safeNext
      appliedCode.value = safeNext
      return
    }
    if (safeNext !== appliedCode.value && !isDirty.value) {
      draftCode.value = safeNext
      appliedCode.value = safeNext
    }
  },
)

const isMarkdownDoc = computed<boolean>(() => {
  const l = (props.lang || '').toLowerCase().trim()
  return l === 'markdown' || l === 'md'
})

const isCppLang = computed<boolean>(() => {
  const l = (props.lang || '').toLowerCase().trim()
  return ['cpp', 'c++', 'cc', 'cxx', 'c'].includes(l)
})

const cppStdin = ref<string>('')
const isCppStdinOpen = ref<boolean>(false)
const isCppRunning = ref<boolean>(false)
const cppRunResult = ref<{
  success: boolean
  isolationMode: string
  isolationLabel: string
  stdout: string
  stderr: string
  exitCode: number
  durationMs: number
} | null>(null)

async function handleRunCpp() {
  if (isCppRunning.value || !draftCode.value.trim()) return
  const hadEdit = draftCode.value !== appliedCode.value
  appliedCode.value = draftCode.value
  isEditingCode.value = false
  isCppRunning.value = true
  try {
    const runPromise = apiRequest<{
      success: boolean
      isolationMode: string
      isolationLabel: string
      stdout: string
      stderr: string
      exitCode: number
      durationMs: number
    }>('/api/sandbox/cpp/run', {
      method: 'POST',
      body: JSON.stringify({
        code: appliedCode.value,
        stdin: cppStdin.value,
      }),
    })
    const tasks: Array<Promise<unknown>> = [runPromise]
    if (props.editable && (hadEdit || props.saveHandler)) {
      tasks.push(persistEditedCode(appliedCode.value))
    }
    const [res] = await Promise.all(tasks)
    cppRunResult.value = res as typeof cppRunResult.value
  } catch (err: unknown) {
    const e = err as Error
    cppRunResult.value = {
      success: false,
      isolationMode: 'ERROR',
      isolationLabel: '请求异常',
      stdout: '',
      stderr: e?.message || '沙盒接口调用失败',
      exitCode: -1,
      durationMs: 0,
    }
  } finally {
    isCppRunning.value = false
  }
}

async function handleRunAndSaveWeb() {
  if (props.isStreaming) return
  appliedCode.value = draftCode.value
  consoleLogs.value = []
  isEditingCode.value = false
  activeTab.value = 'preview'
  iframeKey.value++
  await persistEditedCode(appliedCode.value)
}

async function handleRunAndSave() {
  if (isCppLang.value) {
    await handleRunCpp()
  } else if (isWebRunnable.value) {
    await handleRunAndSaveWeb()
  } else {
    appliedCode.value = draftCode.value
    isEditingCode.value = false
    await persistEditedCode(appliedCode.value)
  }
}

function handleRevertDraft() {
  draftCode.value = appliedCode.value
}

function handleEditorKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
    e.preventDefault()
    void handleRunAndSave()
    return
  }
  if (e.key === 'Tab') {
    e.preventDefault()
    const el = e.target as HTMLTextAreaElement
    const start = el.selectionStart
    const end = el.selectionEnd
    draftCode.value = `${draftCode.value.slice(0, start)}  ${draftCode.value.slice(end)}`
    requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = start + 2
    })
  }
}

const renderedMarkdownHtml = computed<string>(() => {
  if (!isMarkdownDoc.value || !appliedCode.value) return ''
  const parsed = marked.parse(appliedCode.value, { async: false })
  return typeof parsed === 'string' ? sanitizeHtml(parsed) : ''
})

// 判断是否为支持网页沙箱或 Markdown 预览的语言
const isWebRunnable = computed<boolean>(() => {
  const l = (props.lang || '').toLowerCase().trim()
  if (['html', 'htm', 'svg', 'javascript', 'js', 'css', 'vue', 'markdown', 'md'].includes(l)) {
    return true
  }
  const trimmed = appliedCode.value.trim()
  return (
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<svg') ||
    (trimmed.startsWith('<div') && trimmed.includes('</')) ||
    (trimmed.startsWith('<canvas') && trimmed.includes('</'))
  )
})

// 当前视图：流式生成期间展示实时源码视图，闭合后默认切回沙箱预览 'preview'
const activeTab = ref<'preview' | 'code'>(
  props.isStreaming ? 'code' : isWebRunnable.value ? (props.defaultView || 'preview') : 'code',
)

watch(
  () => props.isStreaming,
  (streaming, prevStreaming) => {
    if (streaming) {
      activeTab.value = 'code'
    } else if (prevStreaming && isWebRunnable.value) {
      activeTab.value = 'preview'
      iframeKey.value++
    }
  },
)

const configStore = useConfigStore()
const isDarkTheme = computed<boolean>(() => configStore.theme !== 'light')
const sandboxInitialDark = ref<boolean>(isDarkTheme.value)
const iframeRef = ref<HTMLIFrameElement | null>(null)
const isFullscreen = ref<boolean>(false)
const iframeKey = ref<number>(0)

function syncSandboxTheme(dark = isDarkTheme.value) {
  if (isWebRunnable.value && !isMarkdownDoc.value) {
    iframeRef.value?.contentWindow?.postMessage(
      { type: 'XCWEB_THEME_UPDATE', isDark: dark },
      '*',
    )
  }
}

// 切换明暗主题时通过 postMessage 原位同步沙盒 CSS 变量，避免销毁重建 iframe 导致页面卡顿与状态丢失
watch(isDarkTheme, (dark) => {
  syncSandboxTheme(dark)
})

watch(
  () => [appliedCode.value, props.lang, props.mode, iframeKey.value],
  () => {
    sandboxInitialDark.value = isDarkTheme.value
  },
)
const contentHeight = ref<number>(0)
const isCardMode = computed<boolean>(() => props.mode !== 'page')
const consoleLogs = ref<Array<{ type: string; text: string; time: string }>>([])
const isConsoleOpen = ref<boolean>(false)

// 自动提炼标题
const displayTitle = computed<string>(() => {
  if (props.title) return props.title
  const l = (props.lang || '').toUpperCase()
  
  // 尝试从 HTML <title> 中提取
  const titleMatch = appliedCode.value.match(/<title>(.*?)<\/title>/i)
  if (titleMatch && titleMatch[1]) {
    return titleMatch[1].trim()
  }

  if (l === 'HTML' || l === 'HTM') return '网页交互演示 · Artifact'
  if (l === 'SVG') return '矢量图形预览 · SVG Artifact'
  if (l === 'JS' || l === 'JAVASCRIPT') return '脚本执行环境 · JS Sandbox'
  if (l === 'CSS') return '样式效果预览 · CSS Artifact'
  return `${l || 'Code'} 运行沙箱 · Artifact`
})

// 构造安全沙箱注入 HTML（读取初始主题快照避免切换主题时 srcdoc 变动触发整页重载）
const sandboxedSrc = computed<string>(() => {
  const rawCode = appliedCode.value || ''
  const l = (props.lang || '').toLowerCase().trim()

  const initDark = sandboxInitialDark.value
  const scheme = initDark ? 'dark' : 'light'

  const commonScrollbarHidingStyle = `
  <style id="xcweb-seamless-reset">
    :root, html, body {
      color-scheme: ${scheme} !important;
      overflow-x: hidden !important;
      scrollbar-width: none !important; /* Firefox */
      -ms-overflow-style: none !important; /* IE/Edge */
    }
    html::-webkit-scrollbar,
    body::-webkit-scrollbar,
    *::-webkit-scrollbar {
      display: none !important;
      width: 0 !important;
      height: 0 !important;
    }
  </style>${
    isCardMode.value
      ? `
  <style id="xcweb-card-normalize">
    :root, html, body {
      --xc-text: ${initDark ? '#fafafa' : '#0f172a'};
      --xc-text-muted: ${initDark ? '#a1a1aa' : '#475569'};
      --xc-surface: ${initDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(255, 255, 255, 0.88)'};
      --xc-border: ${initDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.12)'};
      --xc-accent: ${initDark ? '#3b82f6' : '#2563eb'};
      color-scheme: ${scheme} !important;
      color: var(--xc-text) !important;
      background: transparent !important;
      background-image: none !important;
      margin: 0 !important;
      padding: 0 !important;
      min-height: 0 !important;
      height: auto !important;
      display: flow-root !important;
      overflow-x: hidden !important;
      overflow-y: auto !important;
    }
    html, body, h1, h2, h3, h4, h5, h6, p, span, div, li, td, th, label, input, textarea, select, strong, em, small, a, button {
      color: var(--xc-text) !important;
    }
    input, textarea, select {
      background: var(--xc-surface) !important;
      border-color: var(--xc-border) !important;
    }
    body > div:only-of-type {
      margin-left: auto !important;
      margin-right: auto !important;
      box-sizing: border-box !important;
    }
    .xcweb-editable {
      cursor: text;
      border-radius: 6px;
      transition: background 0.15s ease, outline-color 0.15s ease;
    }
    .xcweb-editable:hover {
      background: rgba(6, 182, 212, 0.08);
    }
    .xcweb-editable:focus {
      outline: 1px dashed rgba(6, 182, 212, 0.7) !important;
      background: rgba(6, 182, 212, 0.14) !important;
    }
    .xcweb-clickable-card {
      cursor: pointer;
      transition: border-color 0.2s ease, box-shadow 0.2s ease, background 0.2s ease, transform 0.15s ease;
    }
    .xcweb-clickable-card:hover {
      border-color: rgba(6, 182, 212, 0.45) !important;
    }
    [data-xcweb-active="1"] {
      border-color: rgba(6, 182, 212, 0.8) !important;
      background: rgba(6, 182, 212, 0.12) !important;
      box-shadow: 0 0 18px rgba(6, 182, 212, 0.18) !important;
    }
  </style>`
      : ''
  }`

  // 1. 若为 SVG
  if (l === 'svg' || rawCode.trim().startsWith('<svg')) {
    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  ${commonScrollbarHidingStyle}
  <style>
    body {
      margin: 0;
      padding: ${isCardMode.value ? '12px' : '24px'};
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: ${isCardMode.value ? '0' : '100vh'};
      background: ${isCardMode.value ? 'transparent' : '#1e2025'};
      box-sizing: border-box;
      overflow-x: hidden !important;
    }
    svg {
      max-width: 100%;
      height: auto;
      filter: drop-shadow(0 10px 25px rgba(6, 182, 212, 0.15));
    }
  </style>
  <script>
    window.addEventListener('load', function() {
      try {
        var h = Math.ceil(document.body ? document.body.getBoundingClientRect().height : 200);
        window.parent.postMessage({ type: 'XCWEB_SANDBOX_RESIZE', height: h }, '*');
      } catch (e) {}
    });
  <\/script>
</head>
<body>
  ${rawCode}
</body>
</html>`
  }

  // 2. 若为纯 JS / 算法
  if (l === 'javascript' || l === 'js') {
    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  ${commonScrollbarHidingStyle}
  <style>
    body {
      margin: 0;
      padding: 16px;
      font-family: Consolas, Monaco, "Courier New", monospace;
      background: #1e2025;
      color: #38bdf8;
      font-size: 13px;
      line-height: 1.6;
      overflow-x: hidden !important;
    }
    .log-line { margin: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.05); padding-bottom: 2px; }
    .log-error { color: #f87171; }
    .log-warn { color: #fbbf24; }
  </style>
  <script>
    function emitParent(type, text) {
      try {
        window.parent.postMessage({ type: 'XCWEB_SANDBOX_LOG', logType: type, text: text }, '*');
      } catch(e) {}
    }
    const origLog = console.log;
    console.log = function(...args) {
      origLog.apply(console, args);
      const str = args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ');
      emitParent('log', str);
      const el = document.createElement('div');
      el.className = 'log-line';
      el.textContent = '> ' + str;
      document.body.appendChild(el);
    };
    console.error = function(...args) {
      const str = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
      emitParent('error', str);
      const el = document.createElement('div');
      el.className = 'log-line log-error';
      el.textContent = '[Error] ' + str;
      document.body.appendChild(el);
    };
  <\/script>
</head>
<body>
  <div style="color: #64748b; font-size: 11px; margin-bottom: 12px; border-bottom: 1px solid #1e293b; padding-bottom: 6px;">
    // JavaScript 实时控制台执行环境 (JS Sandbox Console)
  </div>
  <script>
    try {
      ${rawCode}
    } catch(err) {
      console.error(err.message);
    }
  <\/script>
</body>
</html>`
  }

  const sandboxBootstrapScript = `
  <script>
    (function() {
      function createMemStorage() {
        var store = Object.create(null);
        return {
          getItem: function(k) { return Object.prototype.hasOwnProperty.call(store, String(k)) ? store[String(k)] : null; },
          setItem: function(k, v) { store[String(k)] = String(v); },
          removeItem: function(k) { delete store[String(k)]; },
          clear: function() { store = Object.create(null); },
          key: function(i) { var keys = Object.keys(store); return i >= 0 && i < keys.length ? keys[i] : null; },
          get length() { return Object.keys(store).length; }
        };
      }
      try {
        void window.localStorage.length;
      } catch (e) {
        try { Object.defineProperty(window, 'localStorage', { value: createMemStorage(), configurable: true }); } catch (_) {}
      }
      try {
        void window.sessionStorage.length;
      } catch (e) {
        try { Object.defineProperty(window, 'sessionStorage', { value: createMemStorage(), configurable: true }); } catch (_) {}
      }
      try {
        void document.cookie;
      } catch (e) {
        var _memCookie = '';
        try {
          Object.defineProperty(document, 'cookie', {
            get: function() { return _memCookie; },
            set: function(v) { _memCookie = String(v || ''); },
            configurable: true
          });
        } catch (_) {}
      }

      function emit(type, text) {
        try {
          window.parent.postMessage({ type: 'XCWEB_SANDBOX_LOG', logType: type, text: text }, '*');
        } catch (e) {}
      }
      ['log', 'info', 'warn', 'error'].forEach(function(lvl) {
        var orig = console[lvl];
        console[lvl] = function() {
          orig && orig.apply(console, arguments);
          var args = Array.prototype.slice.call(arguments);
          var msg = args.map(function(a) { return typeof a === 'object' ? JSON.stringify(a) : String(a); }).join(' ');
          emit(lvl, msg);
        };
      });
      window.addEventListener('error', function(e) {
        if (e && e.target && e.target.tagName === 'IMG') return;
        emit('error', (e.message || 'Script Error') + ' line ' + (e.lineno || 0));
      });
      window.addEventListener('unhandledrejection', function(e) {
        emit('error', 'Unhandled Promise: ' + (e.reason && e.reason.message ? e.reason.message : String(e.reason || 'Unknown')));
      });

      var fallbackImgUri = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#06b6d4"/><stop offset="100%" stop-color="#2563eb"/></linearGradient></defs><rect width="64" height="64" rx="12" fill="url(#g)"/><circle cx="32" cy="24" r="10" fill="rgba(255,255,255,0.9)"/><path d="M16 52c0-9 7-15 16-15s16 6 16 15" fill="rgba(255,255,255,0.9)"/></svg>'
      );
      var blockedImgHosts = /(?:picsum\\.photos|via\\.placeholder\\.com|source\\.unsplash\\.com|placekitten\\.com)/i;

      function patchImage(img) {
        if (!img || img.tagName !== 'IMG' || img.dataset.xcwebFallback) return;
        var src = img.getAttribute('src') || '';
        if (blockedImgHosts.test(src)) {
          img.dataset.xcwebFallback = '1';
          img.setAttribute('src', fallbackImgUri);
        }
      }

      document.addEventListener('error', function(e) {
        var t = e.target;
        if (t && t.tagName === 'IMG' && !t.dataset.xcwebFallback) {
          t.dataset.xcwebFallback = '1';
          t.src = fallbackImgUri;
        }
      }, true);

      var isCardMode = ${isCardMode.value ? 'true' : 'false'};
      var lastReportedHeight = 0;

      function deMonolithCard() {
        if (!isCardMode || !document.body) return;
        var topEls = [];
        for (var i = 0; i < document.body.children.length; i++) {
          var ch = document.body.children[i];
          if (ch && ch.tagName !== 'SCRIPT' && ch.tagName !== 'STYLE') {
            topEls.push(ch);
          }
        }
        if (topEls.length !== 1) return;
        var root = topEls[0];
        if (!root || root.dataset.xcwebDemonolith === '1') return;
        var nestedCount = root.querySelectorAll('div, section, article, ul, li').length;
        var rect = root.getBoundingClientRect();
        var clsName = typeof root.className === 'string' ? root.className : '';
        var isMonolithicShell =
          root.children.length >= 2 &&
          nestedCount >= 5 &&
          (rect.width >= 360 || new RegExp('(container|wrapper|board|layout|panel|pomodoro)', 'i').test(clsName));
        if (!isMonolithicShell) return;

        root.dataset.xcwebDemonolith = '1';
        if (root.style) {
          root.style.setProperty('background', 'transparent', 'important');
          root.style.setProperty('background-image', 'none', 'important');
          root.style.setProperty('border-color', 'transparent', 'important');
          root.style.setProperty('box-shadow', 'none', 'important');
          root.style.setProperty('width', '100%', 'important');
          root.style.setProperty('max-width', '100%', 'important');
          root.style.setProperty('padding-left', '0', 'important');
          root.style.setProperty('padding-right', '0', 'important');
          root.style.setProperty('padding-top', '10px', 'important');
        }

        // Sub-cards that had dark alpha against the old colored container get translucent glass framing
        var subCards = root.querySelectorAll('.step-item, .timer-box, .tip-box');
        for (var s = 0; s < subCards.length; s++) {
          var sub = subCards[s];
          if (!sub || !sub.style) continue;
          if (!sub.style.border) {
            sub.style.setProperty('border', '1px solid rgba(255, 255, 255, 0.12)');
          }
          var cs = window.getComputedStyle ? window.getComputedStyle(sub) : null;
          if (cs && cs.backgroundColor && cs.backgroundColor.indexOf('rgba(0, 0, 0') === 0) {
            sub.style.setProperty('background', 'rgba(255, 255, 255, 0.04)');
          }
        }
      }

      function enableCardInteractivity() {
        if (!isCardMode || !document.body) return;
        var editableSel = 'h1, h2, h3, h4, p, strong, .subtitle, .time-display, .timer-label, .tip-box span:last-child, li, td, th';
        var nodes = document.body.querySelectorAll(editableSel);
        for (var i = 0; i < nodes.length; i++) {
          var el = nodes[i];
          if (!el || el.closest('button, a, input, textarea, select')) continue;
          if (el.querySelector('button, a, input, textarea, select, div, section')) continue;
          if (!el.hasAttribute('contenteditable')) {
            el.setAttribute('contenteditable', 'true');
            el.setAttribute('spellcheck', 'false');
          }
          if (el.classList) el.classList.add('xcweb-editable');
          if (!el.dataset.xcwebEditBound) {
            el.dataset.xcwebEditBound = '1';
            el.addEventListener('input', function() { reportHeight(); });
          }
        }

        var clickableSel = '.step-item, .timer-box, .card-item, .feature-card, [class*="-card"], [class*="-item"], [class*="-box"]';
        var cards = document.body.querySelectorAll(clickableSel);
        for (var j = 0; j < cards.length; j++) {
          var card = cards[j];
          if (!card || card.dataset.xcwebDemonolith === '1' || card.dataset.xcwebClickBound) continue;
          if (card.closest('button, a') || card.querySelector('button, input, textarea, select')) continue;
          card.dataset.xcwebClickBound = '1';
          if (card.classList) card.classList.add('xcweb-clickable-card');
          card.addEventListener('click', function(ev) {
            var target = ev.currentTarget;
            if (!target) return;
            var isNowActive = target.getAttribute('data-xcweb-active') !== '1';
            target.setAttribute('data-xcweb-active', isNowActive ? '1' : '0');
          });
        }
      }

      function normalizeCardBody() {
        if (!isCardMode) return;
        var bgRegex = new RegExp('^bg-(slate|gray|zinc|neutral|stone|white|black)(-[0-9]+)?(/[0-9]+)?$');
        var targets = [document.documentElement, document.body];
        for (var i = 0; i < targets.length; i++) {
          var el = targets[i];
          if (!el) continue;
          if (el.classList) {
            el.classList.remove('h-screen', 'min-h-screen', 'h-full', 'min-h-full');
            var toRemove = [];
            for (var c = 0; c < el.classList.length; c++) {
              var cls = el.classList[c];
              if (bgRegex.test(cls)) {
                toRemove.push(cls);
              }
            }
            for (var r = 0; r < toRemove.length; r++) {
              el.classList.remove(toRemove[r]);
            }
          }
          if (el.style) {
            if (el.style.getPropertyValue('background') !== 'transparent') {
              el.style.setProperty('background', 'transparent', 'important');
            }
            if (el.style.getPropertyValue('background-image') !== 'none') {
              el.style.setProperty('background-image', 'none', 'important');
            }
            if (el.style.getPropertyValue('margin') !== '0px') {
              el.style.setProperty('margin', '0', 'important');
            }
            if (el.style.getPropertyValue('padding') !== '0px') {
              el.style.setProperty('padding', '0', 'important');
            }
            if (el.style.getPropertyValue('min-height') !== '0px') {
              el.style.setProperty('min-height', '0', 'important');
            }
            if (el.style.getPropertyValue('height') !== 'auto') {
              el.style.setProperty('height', 'auto', 'important');
            }
          }
        }
        deMonolithCard();
        enableCardInteractivity();
      }

      function reportHeight() {
        if (!isCardMode || !document.body) return;
        try {
          var bodyRect = document.body.getBoundingClientRect();
          var maxBottom = bodyRect.height || 0;
          var children = document.body.children;
          for (var i = 0; i < children.length; i++) {
            var ch = children[i];
            if (!ch || ch.tagName === 'SCRIPT' || ch.tagName === 'STYLE') continue;
            var rect = ch.getBoundingClientRect();
            if (rect && rect.bottom > maxBottom) {
              maxBottom = rect.bottom;
            }
          }
          var measured = Math.ceil(maxBottom);
          if (measured >= 40 && Math.abs(measured - lastReportedHeight) >= 2) {
            lastReportedHeight = measured;
            window.parent.postMessage({ type: 'XCWEB_SANDBOX_RESIZE', height: measured }, '*');
          }
        } catch (e) {}
      }

      function setupResizeObservers() {
        normalizeCardBody();
        reportHeight();
        setTimeout(function() { normalizeCardBody(); reportHeight(); }, 120);
        setTimeout(function() { normalizeCardBody(); reportHeight(); }, 450);
        if (typeof ResizeObserver !== 'undefined' && document.body) {
          var ro = new ResizeObserver(function() { reportHeight(); });
          ro.observe(document.body);
          if (document.body.firstElementChild) {
            ro.observe(document.body.firstElementChild);
          }
        }
      }

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setupResizeObservers);
      } else {
        setupResizeObservers();
      }
      window.addEventListener('load', setupResizeObservers);

      if (typeof MutationObserver !== 'undefined') {
        var obs = new MutationObserver(function(mutations) {
          var hasDomChanges = false;
          for (var i = 0; i < mutations.length; i++) {
            var m = mutations[i];
            if (m.type === 'attributes' && m.target) {
              patchImage(m.target);
            } else if (m.addedNodes && m.addedNodes.length > 0) {
              hasDomChanges = true;
              for (var j = 0; j < m.addedNodes.length; j++) {
                var n = m.addedNodes[j];
                if (!n || n.nodeType !== 1) continue;
                if (n.tagName === 'IMG') {
                  patchImage(n);
                } else if (n.querySelectorAll) {
                  var imgs = n.querySelectorAll('img');
                  for (var k = 0; k < imgs.length; k++) patchImage(imgs[k]);
                }
              }
            }
          }
          if (hasDomChanges) {
            enableCardInteractivity();
            reportHeight();
          }
        });
        obs.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['src']
        });
      }

      document.addEventListener('click', function(e) {
        if (e.defaultPrevented) return;
        var el = e.target && e.target.closest ? e.target.closest('a') : null;
        if (!el) return;
        var href = (el.getAttribute('href') || '').trim();
        if (!href || href === '#' || href.charAt(0) === '#' || /^javascript:/i.test(href) || !/^https?:\\/\\//i.test(href)) {
          e.preventDefault();
        } else {
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noopener noreferrer');
        }
      });

      document.addEventListener('submit', function(e) {
        if (e.defaultPrevented) return;
        var form = e.target;
        var action = form && form.getAttribute ? (form.getAttribute('action') || '').trim() : '';
        if (!action || action === '#') {
          e.preventDefault();
        }
      });

      window.addEventListener('message', function(e) {
        if (!e || e.source !== window.parent || !e.data || e.data.type !== 'XCWEB_THEME_UPDATE') return;
        var dark = Boolean(e.data.isDark);
        var root = document.documentElement;
        if (!root || !root.style) return;
        root.style.setProperty('color-scheme', dark ? 'dark' : 'light', 'important');
        root.style.setProperty('--xc-text', dark ? '#fafafa' : '#0f172a');
        root.style.setProperty('--xc-text-muted', dark ? '#a1a1aa' : '#475569');
        root.style.setProperty('--xc-surface', dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(255, 255, 255, 0.88)');
        root.style.setProperty('--xc-border', dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.12)');
        root.style.setProperty('--xc-accent', dark ? '#3b82f6' : '#2563eb');
      });
    })();
  <\/script>`

  // 3. 若为完整 HTML（已包含 <!DOCTYPE 或 <html）
  const hasHtmlTag = /<html(\s|>)/i.test(rawCode) || /^\s*<!doctype\s+html/i.test(rawCode)
  if (hasHtmlTag) {
    const injectionScript = `${commonScrollbarHidingStyle}${sandboxBootstrapScript}`
    if (/<head(\s[^>]*)?>/i.test(rawCode)) {
      return rawCode.replace(/<head(\s[^>]*)?>/i, (match) => match + injectionScript)
    }
    if (/<html(\s[^>]*)?>/i.test(rawCode)) {
      return rawCode.replace(/<html(\s[^>]*)?>/i, (match) => `${match}<head>${injectionScript}</head>`)
    }
    if (/<!doctype[^>]*>/i.test(rawCode)) {
      return rawCode.replace(/<!doctype[^>]*>/i, (match) => `${match}\n<head>${injectionScript}</head>`)
    }
    return `<head>${injectionScript}</head>` + rawCode
  }

  // 4. HTML 代码片段，包裹标准宿主环境
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${commonScrollbarHidingStyle}
  <style>
    /* 现代化轻量重置 */
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      color: #f8fafc;
      background-color: transparent;
      line-height: 1.5;
      overflow-x: hidden !important;
    }
    button, input, select, textarea { font-family: inherit; }
  </style>
  ${sandboxBootstrapScript}
</head>
<body>
  ${rawCode}
</body>
</html>`
})

// 代码高亮渲染（流式生成期间展示）
const highlightedCode = computed<string>(() => {
  if (!appliedCode.value) return ''
  try {
    const l = (props.lang || '').toLowerCase()
    if (hljs.getLanguage(l)) {
      return hljs.highlight(appliedCode.value, { language: l }).value
    }
    return hljs.highlightAuto(appliedCode.value).value
  } catch {
    return appliedCode.value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }
})

// 监听 iframe postMessage 捕获控制台输出（严格校验消息来源为当前沙箱 iframe）
function handleMessage(event: MessageEvent) {
  if (!iframeRef.value || event.source !== iframeRef.value.contentWindow) {
    return
  }
  if (event.data && event.data.type === 'XCWEB_SANDBOX_RESIZE') {
    const h = Number(event.data.height) || 0
    if (h > 0) {
      contentHeight.value = Math.max(80, Math.min(1200, h))
    }
    return
  }
  if (event.data && event.data.type === 'XCWEB_SANDBOX_LOG') {
    const now = new Date()
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
    consoleLogs.value.push({
      type: event.data.logType || 'log',
      text: event.data.text || '',
      time: timeStr,
    })
    // 限制最近 50 条日志
    if (consoleLogs.value.length > 50) {
      consoleLogs.value.shift()
    }
  }
}

function handleEscapeKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && isFullscreen.value) {
    isFullscreen.value = false
  }
}

onMounted(() => {
  window.addEventListener('message', handleMessage)
  window.addEventListener('keydown', handleEscapeKey)
})

onUnmounted(() => {
  window.removeEventListener('message', handleMessage)
  window.removeEventListener('keydown', handleEscapeKey)
  if (saveFeedbackTimer !== null) {
    clearTimeout(saveFeedbackTimer)
    saveFeedbackTimer = null
  }
  if (copyResetTimer !== null) {
    clearTimeout(copyResetTimer)
    copyResetTimer = null
  }
})
</script>

<template>
  <Teleport to="body" :disabled="!isFullscreen">
    <div
      class="code-sandbox-artifact overflow-hidden transition-all duration-300 group select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      :class="
        isFullscreen
          ? 'fixed inset-0 sm:inset-4 z-[100] flex flex-col rounded-none sm:rounded-3xl border border-white/10 bg-[#18191C]/95 backdrop-blur-2xl shadow-[0_0_80px_rgba(6,182,212,0.3)]'
          : isCardMode
            ? 'relative w-full my-2 rounded-2xl border-0 bg-transparent shadow-none'
            : 'relative w-full my-4 rounded-3xl border-0 backdrop-blur-2xl bg-[#212328]/75 shadow-[0_0_50px_-10px_rgba(6,182,212,0.18),0_20px_45px_-12px_rgba(0,0,0,0.45)]'
      "
    >
    <!-- 右上角轻量浮动工具栏：保留复制、铅笔编辑、运行并保存与 UI 工坊精修入口 -->
    <div
      class="absolute top-3 right-3 z-30 flex items-center gap-1 p-1 rounded-xl backdrop-blur-xl border text-xs shadow-lg transition-all duration-300 select-none opacity-90 group-hover:opacity-100"
      :class="
        isDarkTheme
          ? 'bg-[#2A2D34]/85 hover:bg-[#2A2D34]/95 border-white/10 text-slate-200'
          : 'bg-white/90 hover:bg-white border-slate-200 text-slate-700'
      "
      :title="displayTitle"
    >
      <!-- 流式代码生成状态徽章 -->
      <span
        v-if="isStreaming"
        class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-cyber-cyan/15 text-cyber-cyan text-[11px] font-mono animate-pulse"
      >
        <span class="w-1.5 h-1.5 rounded-full bg-cyber-cyan animate-ping" />
        <span>生成中...</span>
      </span>

      <!-- 同步保存状态微反馈 -->
      <span
        v-if="saveFeedback && !isStreaming"
        data-testid="sandbox-save-status"
        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-medium border"
        :class="
          saveFeedback.type === 'offline_error'
            ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
            : saveFeedback.type === 'cloud'
              ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
              : 'bg-cyber-cyan/15 text-cyber-cyan border-cyber-cyan/30'
        "
      >
        <AlertCircle v-if="saveFeedback.type === 'offline_error'" class="w-3 h-3 shrink-0" />
        <Cloud v-else-if="saveFeedback.type === 'cloud'" class="w-3 h-3 shrink-0" />
        <Check v-else class="w-3 h-3 shrink-0" />
        <span>{{ saveFeedback.text }}</span>
      </span>

      <!-- 未运行改动标记与还原按钮 -->
      <button
        v-if="isDirty && isEditingCode"
        type="button"
        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] text-amber-400 hover:bg-amber-500/15 transition-colors"
        title="撤销尚未运行的修改"
        @click="handleRevertDraft"
      >
        <RotateCcw class="w-3 h-3 shrink-0" />
        <span>还原</span>
      </button>

      <!-- 复制按钮：铅笔编辑按钮旁，所有非流式代码块均可一键复制 -->
      <button
        v-if="!isStreaming"
        type="button"
        data-testid="sandbox-copy-btn"
        class="inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors"
        :class="
          copiedCode
            ? 'text-emerald-400 bg-emerald-500/15'
            : 'hover:bg-black/5 dark:hover:bg-white/10 text-current opacity-85 hover:opacity-100'
        "
        :title="copiedCode ? '已复制' : '复制代码'"
        :aria-label="copiedCode ? '已复制' : '复制代码'"
        @click="handleCopyCode"
      >
        <Check v-if="copiedCode" class="w-3.5 h-3.5" />
        <Copy v-else class="w-3.5 h-3.5" />
      </button>

      <!-- 铅笔编辑按钮：仅当 AI 标注或语言识别为程序代码时展示，点击后才展开修改框 -->
      <button
        v-if="props.editable && !isStreaming"
        type="button"
        data-testid="sandbox-pencil-edit-btn"
        class="inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors"
        :class="
          isEditingCode
            ? 'bg-primary/20 text-primary-light border border-primary/35'
            : 'hover:bg-black/5 dark:hover:bg-white/10 text-current opacity-85 hover:opacity-100'
        "
        :title="isEditingCode ? '收起代码修改框' : '编辑代码'"
        :aria-label="isEditingCode ? '收起代码修改框' : '编辑代码'"
        @click="toggleEditMode"
      >
        <X v-if="isEditingCode" class="w-3.5 h-3.5" />
        <Pencil v-else class="w-3.5 h-3.5" />
      </button>

      <!-- 网页/组件产物切换预览按钮（编辑态中显示） -->
      <button
        v-if="!isStreaming && isWebRunnable && activeTab === 'code' && !isEditingCode"
        type="button"
        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 transition-colors font-medium text-[11px]"
        title="返回预览视图"
        @click="activeTab = 'preview'"
      >
        <Eye class="w-3 h-3 shrink-0" />
        <span>预览</span>
      </button>

      <!-- 运行并保存 / 保存修改（非 C++ 程序代码展开编辑态或有未保存修改时展示） -->
      <button
        v-if="props.editable && !isStreaming && !isCppLang && (isEditingCode || isDirty)"
        type="button"
        data-testid="sandbox-run-save-btn"
        :disabled="isSavingCode"
        class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-emerald-500/20 text-emerald-500 hover:bg-emerald-500/30 border border-emerald-500/35 transition-all font-medium text-[11px] disabled:opacity-50"
        title="执行修改并自动同步保存（Ctrl+Enter / Ctrl+S）"
        @click="handleRunAndSave"
      >
        <Play class="w-3 h-3 shrink-0" />
        <span>{{ isSavingCode ? '保存中...' : isWebRunnable ? '运行并保存' : '保存修改' }}</span>
      </button>

      <!-- 网页/组件产物一键导入 UI 工坊精修按钮 -->
      <button
        v-if="!isStreaming && isWebRunnable && !isMarkdownDoc"
        type="button"
        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-primary/15 text-primary-light hover:bg-primary/25 border border-primary/30 transition-all font-medium text-[11px]"
        title="导入当前页面至 UI 工坊可视化精修"
        @click="configStore.openUiStudioWithArtifact(appliedCode, props.lang, displayTitle)"
      >
        <Wand2 class="w-3 h-3 shrink-0" />
        <span>UI 工坊精修</span>
      </button>

      <!-- C/C++ 隔离沙盒运行并同步保存按钮 -->
      <button
        v-if="isCppLang && !isStreaming"
        type="button"
        data-testid="sandbox-run-cpp-btn"
        :disabled="isCppRunning || isSavingCode"
        class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-500 hover:bg-emerald-500/30 border border-emerald-500/35 transition-all font-medium text-xs disabled:opacity-50"
        title="在后端隔离沙盒中编译运行 C/C++ 并自动同步保存"
        @click="handleRunCpp"
      >
        <Play class="w-3 h-3" />
        <span>{{ isCppRunning ? '运行中...' : '运行并保存' }}</span>
      </button>

      <button
        v-if="isCppLang && !isStreaming"
        type="button"
        class="px-2 py-1 rounded-lg text-[11px] hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
        :class="isCppStdinOpen ? 'text-primary-light font-semibold' : 'opacity-75'"
        @click="isCppStdinOpen = !isCppStdinOpen"
      >
        stdin
      </button>
    </div>

    <!-- 视图 1A：Markdown 文档直接渲染预览 -->
    <div
      v-if="isMarkdownDoc"
      v-show="activeTab === 'preview'"
      class="seamless-bubble markdown-body rounded-2xl p-5 max-w-none overflow-y-auto"
      :class="isFullscreen ? 'flex-1 min-h-0' : ''"
      v-html="renderedMarkdownHtml"
    />

    <!-- 视图 1B：无感沙盒即时运行演示 (Preview View - 默认展示，纯净原生视口，自适应卡片高度，零外部边框与多余留白) -->
    <div
      v-else
      v-show="activeTab === 'preview' && isWebRunnable"
      class="relative flex flex-col w-full bg-transparent overflow-hidden"
      :class="
        isFullscreen
          ? 'flex-1 min-h-0'
          : isCardMode
            ? 'transition-[height] duration-300'
            : 'h-[480px] sm:h-[520px]'
      "
      :style="
        !isFullscreen && isCardMode
          ? { height: contentHeight > 0 ? `${Math.max(96, Math.min(760, contentHeight))}px` : '280px' }
          : undefined
      "
    >
      <!-- 核心无感沙箱 iframe：无硬边框，透明背景，彻底禁止横向溢出与原生横向滚动条 -->
      <div class="relative flex-1 w-full h-full min-h-0 overflow-hidden bg-transparent [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <iframe
          v-if="!isStreaming || activeTab === 'preview'"
          ref="iframeRef"
          :key="iframeKey"
          :srcdoc="sandboxedSrc"
          sandbox="allow-scripts allow-modals allow-forms"
          allowtransparency="true"
          class="w-full h-full border-0 bg-transparent block overflow-hidden"
          :style="{
            overflowX: 'hidden',
            scrollbarWidth: 'none',
            colorScheme: isDarkTheme ? 'dark' : 'light',
          }"
          title="XCWeb Live Immersive Sandbox"
          @load="syncSandboxTheme()"
        />
      </div>

      <!-- 实时控制台抽屉 (Console Drawer) -->
      <div
        v-if="isConsoleOpen"
        class="border-t border-white/10 bg-[#1E2025]/95 max-h-44 overflow-y-auto overflow-x-hidden p-2.5 font-mono text-xs space-y-1 transition-all z-20 shrink-0 shadow-2xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div class="flex items-center justify-between text-[10px] text-slate-400 border-b border-white/10 pb-1 mb-1">
          <span>控制台输出实时日志 (Captured Logs)</span>
          <button
            type="button"
            class="text-[10px] hover:text-white transition-colors"
            @click="consoleLogs = []"
          >
            清空
          </button>
        </div>
        <div v-if="consoleLogs.length === 0" class="text-slate-500 text-[11px] py-1 italic">
          暂无控制台日志输出...
        </div>
        <div
          v-for="(log, idx) in consoleLogs"
          :key="idx"
          class="flex items-start gap-2 leading-relaxed"
          :class="
            log.type === 'error'
              ? 'text-rose-400'
              : log.type === 'warn'
                ? 'text-amber-400'
                : 'text-slate-300'
          "
        >
          <span class="text-slate-500 text-[10px] shrink-0">{{ log.time }}</span>
          <span class="font-bold shrink-0">[{{ log.type.toUpperCase() }}]</span>
          <span class="break-all whitespace-pre-wrap">{{ log.text }}</span>
        </div>
      </div>
    </div>

    <!-- 视图 2：查看源码 (Code View - 自适应深浅主题高亮，左上角悬浮语言标识，无底部滚动条) -->
    <div
      v-show="activeTab === 'code' || !isWebRunnable"
      class="relative flex flex-col w-full rounded-2xl backdrop-blur-xl overflow-hidden transition-colors"
      :class="[
        isFullscreen ? 'flex-1 min-h-0' : 'max-h-[560px]',
        isDarkTheme
          ? 'bg-[#212328]/92 text-zinc-100 border border-white/10'
          : 'bg-[#f8fafc] text-slate-900 border border-slate-200/90 shadow-sm',
      ]"
    >
      <!-- 左上角悬浮代码格式标识框 -->
      <div
        data-testid="sandbox-lang-badge"
        class="absolute top-3 left-3 z-30 inline-flex items-center px-2.5 h-8 rounded-xl backdrop-blur-xl border text-[11px] font-mono font-semibold tracking-wider shadow-lg select-none"
        :class="
          isDarkTheme
            ? 'bg-[#2A2D34]/85 border-white/10 text-slate-200'
            : 'bg-white/90 border-slate-200 text-slate-700'
        "
      >
        {{ (props.lang || 'TEXT').toUpperCase() }}
      </div>

      <div
        v-if="isStreaming || !props.editable || !isEditingCode"
        class="overflow-y-auto overflow-x-hidden p-4 pt-14 font-mono text-xs leading-relaxed [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <pre class="hljs-pre m-0 p-0 bg-transparent whitespace-pre-wrap break-all"><code class="hljs" v-html="highlightedCode" /></pre>
      </div>
      <div v-else class="flex flex-col w-full min-h-0 flex-1">
        <div
          class="flex items-center justify-end gap-2 px-4 pt-14 pb-2 text-[10px] font-mono border-b shrink-0"
          :class="isDarkTheme ? 'border-white/10 text-slate-400 bg-black/15' : 'border-slate-200 text-slate-500 bg-slate-100/70'"
        >
          <span v-if="isDirty" class="text-amber-400 font-semibold mr-auto">存在未运行修改</span>
          <span>编辑模式（Ctrl+Enter 运行并保存）</span>
        </div>
        <textarea
          v-model="draftCode"
          data-testid="sandbox-code-editor"
          spellcheck="false"
          class="w-full flex-1 min-h-[220px] max-h-[480px] p-4 font-mono text-xs leading-relaxed bg-transparent resize-y focus:outline-none select-text"
          :class="isDarkTheme ? 'text-zinc-100 placeholder-zinc-500' : 'text-slate-900 placeholder-slate-400'"
          placeholder="在此修改代码，点击右上角「运行并保存」执行并同步云端..."
          @keydown="handleEditorKeydown"
        />
      </div>

      <!-- C/C++ 标准输入 (stdin) 可选抽屉 -->
      <div
        v-if="isCppLang && isCppStdinOpen"
        class="px-4 py-2.5 border-t border-subtle bg-elevated/60 space-y-1.5 shrink-0"
      >
        <div class="text-[11px] text-muted font-mono">标准输入 (stdin)：</div>
        <textarea
          v-model="cppStdin"
          rows="2"
          placeholder="可选：填写程序所需的标准输入内容..."
          class="w-full rounded-lg bg-card border border-subtle px-2.5 py-1.5 text-xs font-mono text-main focus:outline-none focus:border-primary/60 resize-none"
        />
      </div>

      <!-- C/C++ 隔离沙盒执行结果控制台 -->
      <div
        v-if="isCppLang && cppRunResult"
        class="px-4 py-3 border-t border-subtle text-xs font-mono space-y-2 shrink-0 max-h-56 overflow-y-auto"
        :class="isDarkTheme ? 'bg-[#1E2025]' : 'bg-slate-100/90'"
      >
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <span
              class="px-2 py-0.5 rounded-full text-[10px] font-semibold border"
              :class="
                cppRunResult.success
                  ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30'
                  : 'bg-rose-500/15 text-rose-500 border-rose-500/30'
              "
            >
              {{ cppRunResult.success ? '运行成功' : '运行失败' }} (exit {{ cppRunResult.exitCode }})
            </span>
            <span class="text-[10px] text-muted">
              {{ cppRunResult.durationMs }}ms
            </span>
          </div>
          <button
            type="button"
            class="text-[11px] text-muted hover:text-main"
            @click="cppRunResult = null"
          >
            关闭
          </button>
        </div>

        <pre
          v-if="cppRunResult.stdout"
          class="p-2.5 rounded-lg bg-card border border-subtle text-main whitespace-pre-wrap break-all m-0"
        >{{ cppRunResult.stdout }}</pre>

        <pre
          v-if="cppRunResult.stderr"
          class="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-400 whitespace-pre-wrap break-all m-0"
        >{{ cppRunResult.stderr }}</pre>
      </div>
    </div>
    </div>
  </Teleport>
</template>

<style scoped>
.hljs-pre code {
  font-family: Consolas, Monaco, "Courier New", monospace !important;
}
</style>
