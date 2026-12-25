import type {
  BoxSides,
  CanvasInteractionMode,
  SelectedElementContext,
  StudioSceneItem,
  StudioSceneKind,
  StudioSceneSubKind,
} from '../types/uiStudio.ts'

export type {
  BoxSides,
  CanvasInteractionMode,
  SelectedElementContext,
  StudioSceneItem,
  StudioSceneKind,
  StudioSceneSubKind,
}

export interface StudioBridgeReadyMessage {
  type: 'XC_STUDIO_READY'
  token: string
  title?: string
  hasBody?: boolean
}

export interface StudioBridgeHoverMessage {
  type: 'XC_STUDIO_HOVER'
  token: string
  element: {
    xcNodeId: string
    selector: string
    tagName: string
    rect: { width: number; height: number; top: number; left: number }
  } | null
}

export interface StudioBridgeSelectMessage {
  type: 'XC_STUDIO_SELECT'
  token: string
  element: SelectedElementContext
}

export interface StudioBridgeBoxDragMessage {
  type: 'XC_STUDIO_BOX_DRAG_UPDATE'
  token: string
  xcNodeId: string
  selector: string
  prop: string
  value: string
  styles: Record<string, string>
  commit: boolean
  element?: SelectedElementContext
}

export interface StudioBridgeErrorMessage {
  type: 'XC_STUDIO_ERROR'
  token: string
  message: string
  source?: string
  lineno?: number
  colno?: number
}

export interface StudioBridgeScenesMessage {
  type: 'XC_STUDIO_SCENES'
  token: string
  scenes: StudioSceneItem[]
}

export interface StudioBridgeMockNoticeMessage {
  type: 'XC_STUDIO_MOCK_NOTICE'
  token: string
  url: string
  method: string
}

export interface StudioBridgeSceneActivatedMessage {
  type: 'XC_STUDIO_SCENE_ACTIVATED'
  token: string
  sceneId: string | null
}

export interface StudioBridgeApiTraceMessage {
  type: 'XC_STUDIO_API_TRACE'
  token: string
  method: string
  url: string
  trigger?: string
  xcNodeId?: string
  selector?: string
  elementLabel?: string
}

export interface StudioBridgeProbeDoneMessage {
  type: 'XC_STUDIO_PROBE_DONE'
  token: string
  xcNodeId?: string
  selector?: string
  tracedCount?: number
}

export interface StudioBridgeInlineTextCommitMessage {
  type: 'XC_STUDIO_INLINE_TEXT_COMMIT'
  token: string
  xcNodeId?: string
  selector?: string
  text: string
}

export type StudioBridgeInboundMessage =
  | StudioBridgeReadyMessage
  | StudioBridgeHoverMessage
  | StudioBridgeSelectMessage
  | StudioBridgeBoxDragMessage
  | StudioBridgeErrorMessage
  | StudioBridgeScenesMessage
  | StudioBridgeMockNoticeMessage
  | StudioBridgeSceneActivatedMessage
  | StudioBridgeApiTraceMessage
  | StudioBridgeProbeDoneMessage
  | StudioBridgeInlineTextCommitMessage

export type StudioBridgeOutboundMessage =
  | { type: 'XC_STUDIO_SET_MODE'; token: string; mode: CanvasInteractionMode }
  | { type: 'XC_STUDIO_APPLY_OVERRIDES'; token: string; cssText: string }
  | { type: 'XC_STUDIO_SYNC_THEME'; token: string; theme: string }
  | {
      type: 'XC_STUDIO_HIGHLIGHT_NODE'
      token: string
      xcNodeId?: string
      selector?: string
      refreshContext?: boolean
    }
  | { type: 'XC_STUDIO_ACTIVATE_SCENE'; token: string; scene: StudioSceneItem | null }
  | { type: 'XC_STUDIO_RESCAN_SCENES'; token: string }
  | {
      type: 'XC_STUDIO_UPDATE_TEXT'
      token: string
      xcNodeId?: string
      selector?: string
      text: string
    }
  | {
      type: 'XC_STUDIO_PROBE_ELEMENT_API'
      token: string
      xcNodeId?: string
      selector?: string
    }

export type StudioMessageVerifier = ((event: MessageEvent) => boolean) & {
  reset: () => void
}

interface OpaqueOriginLike {
  opaque?: boolean
  isSameOrigin?: (other: OpaqueOriginLike) => boolean
}

interface OriginConstructorLike {
  from?: (value: unknown) => OpaqueOriginLike
}

/**
 * 生成本次沙箱会话唯一桥接令牌
 */
export function createStudioBridgeToken(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `xc_studio_${cryptoObj.randomUUID().replace(/-/g, '')}`
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoObj.getRandomValues(bytes)
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `xc_studio_${hex}`
  }
  const timePart = Date.now().toString(36)
  const randPart = Math.random().toString(36).slice(2, 12)
  return `xc_studio_${timePart}_${randPart}`
}

/**
 * 创建隔离沙箱 postMessage 校验器：
 * 1. 先严格校验 event.source === getIframeWindow() 与 payload.token === expectedToken；
 * 2. 若运行环境支持标准 Origin API，首次合法 XC_STUDIO_READY 钉住不透明 Origin，
 *    后续所有消息校验 Origin.from(event).isSameOrigin(pinnedOrigin)；
 * 3. 若环境不支持 Origin API（如 Firefox / Node 单测），降级保留 source + token 校验；
 * 4. 严禁直接因 event.origin === 'null' 放行。
 */
export function createStudioMessageVerifier(
  getIframeWindow: () => Window | null,
  expectedToken: string,
): StudioMessageVerifier {
  let pinnedOrigin: OpaqueOriginLike | null = null

  const verify = ((event: MessageEvent): boolean => {
    if (!event || typeof event !== 'object') return false
    const expectedWindow = getIframeWindow()
    if (!expectedWindow || event.source !== expectedWindow) return false

    const payload = event.data as Record<string, unknown> | null | undefined
    if (!payload || typeof payload !== 'object') return false
    if (!expectedToken || payload.token !== expectedToken) return false

    const msgType = typeof payload.type === 'string' ? payload.type : ''
    if (!msgType.startsWith('XC_STUDIO_')) return false

    const originCtor =
      typeof globalThis !== 'undefined' && 'Origin' in globalThis
        ? (globalThis as unknown as { Origin?: OriginConstructorLike }).Origin
        : undefined

    if (originCtor && typeof originCtor.from === 'function') {
      let incomingOrigin: OpaqueOriginLike
      try {
        incomingOrigin = originCtor.from(event)
      } catch {
        return false
      }

      if (!incomingOrigin || typeof incomingOrigin.isSameOrigin !== 'function') {
        return false
      }

      if (pinnedOrigin === null) {
        if (msgType !== 'XC_STUDIO_READY') {
          return false
        }
        pinnedOrigin = incomingOrigin
        return true
      }

      try {
        return Boolean(incomingOrigin.isSameOrigin(pinnedOrigin))
      } catch {
        return false
      }
    }

    return true
  }) as StudioMessageVerifier

  verify.reset = () => {
    pinnedOrigin = null
  }

  return verify
}

/**
 * 构建预置于用户脚本之前的沙箱安全运行时垫片：
 * 1. 无 allow-same-origin 沙箱中访问 localStorage / sessionStorage / document.cookie / indexedDB / history 会抛 SecurityError，
 *    通过内存版隔离 Storage 与异常保护彻底避免预览时崩溃；
 * 2. 对缺少后端的相对路径 /api 请求及失败请求返回温和离线 JSON 模拟响应，并通过 XC_STUDIO_MOCK_NOTICE 通知宿主。
 */
export function buildStudioSandboxRuntimeShim(bridgeToken: string): string {
  const safeTokenLiteral = JSON.stringify(String(bridgeToken ?? '')).replace(/</g, '\\u003c')

  const shimBody = `(function () {
  if (window.__XC_STUDIO_SHIM_ACTIVE__) return;
  window.__XC_STUDIO_SHIM_ACTIVE__ = true;

  var TOKEN = ${safeTokenLiteral};
  var notifiedMockUrls = {};
  window.__XC_STUDIO_ACTIVE_PROBE__ = window.__XC_STUDIO_ACTIVE_PROBE__ || null;
  window.__XC_STUDIO_LAST_INTERACT__ = window.__XC_STUDIO_LAST_INTERACT__ || null;

  function notifyMock(url, method) {
    try {
      var key = String(method || 'GET').toUpperCase() + ' ' + String(url || '');
      if (notifiedMockUrls[key]) return;
      notifiedMockUrls[key] = true;
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          type: 'XC_STUDIO_MOCK_NOTICE',
          token: TOKEN,
          url: String(url || ''),
          method: String(method || 'GET').toUpperCase()
        }, '*');
      }
    } catch (_err) {
      // 忽略通知发送异常
    }
  }

  function emitApiTrace(url, method) {
    try {
      var cleanUrl = String(url || '').trim();
      var cleanMethod = String(method || 'GET').toUpperCase();
      if (!cleanUrl) return;
      var probe = window.__XC_STUDIO_ACTIVE_PROBE__ || window.__XC_STUDIO_LAST_INTERACT__ || null;
      var payload = {
        type: 'XC_STUDIO_API_TRACE',
        token: TOKEN,
        url: cleanUrl,
        method: cleanMethod
      };
      if (probe && (!probe.expiresAt || Date.now() <= probe.expiresAt)) {
        if (probe.xcNodeId) payload.xcNodeId = String(probe.xcNodeId);
        if (probe.selector) payload.selector = String(probe.selector);
        if (probe.elementLabel) payload.elementLabel = String(probe.elementLabel);
        if (probe.trigger) payload.trigger = String(probe.trigger);
      }
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, '*');
      }
    } catch (_traceErr) {
      // 忽略追踪上报异常
    }
  }

  try {
    document.addEventListener('click', function (ev) {
      if (window.__XC_STUDIO_ACTIVE_PROBE__) return;
      var target = ev && ev.target;
      if (!target || target.nodeType !== 1) return;
      if (target.closest && target.closest('[data-xc-studio-internal="true"]')) return;
      var anchor = target.closest ? (target.closest('button,a,[role="button"],input[type="submit"],form') || target) : target;
      var rawSel = anchor.id ? '#' + anchor.id : anchor.tagName.toLowerCase();
      window.__XC_STUDIO_LAST_INTERACT__ = {
        xcNodeId: anchor.getAttribute('data-xc-node') || ('path:' + rawSel),
        selector: rawSel,
        elementLabel: (anchor.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40) || rawSel,
        trigger: 'click',
        expiresAt: Date.now() + 900
      };
    }, { capture: true, passive: true });
  } catch (_clkErr) {
    // 忽略事件挂接异常
  }

  function createMemoryStorage() {
    var store = Object.create(null);
    var base = {
      getItem: function (key) {
        var k = String(key);
        return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null;
      },
      setItem: function (key, value) {
        store[String(key)] = String(value);
      },
      removeItem: function (key) {
        delete store[String(key)];
      },
      clear: function () {
        var keys = Object.keys(store);
        for (var i = 0; i < keys.length; i++) {
          delete store[keys[i]];
        }
      },
      key: function (index) {
        var keys = Object.keys(store);
        return index >= 0 && index < keys.length ? keys[index] : null;
      }
    };
    Object.defineProperty(base, 'length', {
      enumerable: false,
      configurable: true,
      get: function () {
        return Object.keys(store).length;
      }
    });
    if (typeof Proxy === 'function') {
      return new Proxy(base, {
        get: function (target, prop) {
          if (prop in target) {
            var v = target[prop];
            return typeof v === 'function' ? v.bind(target) : v;
          }
          var key = String(prop);
          return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : undefined;
        },
        set: function (_target, prop, value) {
          store[String(prop)] = String(value);
          return true;
        },
        deleteProperty: function (_target, prop) {
          delete store[String(prop)];
          return true;
        },
        has: function (target, prop) {
          return prop in target || Object.prototype.hasOwnProperty.call(store, String(prop));
        },
        ownKeys: function () {
          return Object.keys(store);
        },
        getOwnPropertyDescriptor: function (target, prop) {
          if (Object.prototype.hasOwnProperty.call(store, String(prop))) {
            return {
              enumerable: true,
              configurable: true,
              writable: true,
              value: store[String(prop)]
            };
          }
          return Object.getOwnPropertyDescriptor(target, prop);
        }
      });
    }
    return base;
  }

  var memLocalStorage = createMemoryStorage();
  var memSessionStorage = createMemoryStorage();

  function installStorageShim(name, memStore) {
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get: function () {
          return memStore;
        }
      });
    } catch (_err) {
      // 忽略只读环境定义失败
    }
  }

  installStorageShim('localStorage', memLocalStorage);
  installStorageShim('sessionStorage', memSessionStorage);

  // 隔离沙箱内读取 document.cookie 同样可能抛出 SecurityError，提供内存兜底
  try {
    var memCookieMap = Object.create(null);
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      enumerable: true,
      get: function () {
        var pairs = [];
        var keys = Object.keys(memCookieMap);
        for (var i = 0; i < keys.length; i++) {
          pairs.push(keys[i] + '=' + memCookieMap[keys[i]]);
        }
        return pairs.join('; ');
      },
      set: function (raw) {
        var firstPart = String(raw || '').split(';')[0];
        var eqIdx = firstPart.indexOf('=');
        if (eqIdx > 0) {
          var ck = firstPart.slice(0, eqIdx).trim();
          var cv = firstPart.slice(eqIdx + 1).trim();
          if (ck) memCookieMap[ck] = cv;
        }
      }
    });
  } catch (_cookieErr) {
    // 忽略不可重定义场景
  }

  // 防护 history.pushState / replaceState 在 about:srcdoc 上触发 SecurityError
  try {
    if (window.history) {
      var origPush = window.history.pushState;
      var origReplace = window.history.replaceState;
      if (typeof origPush === 'function') {
        window.history.pushState = function () {
          try {
            return origPush.apply(window.history, arguments);
          } catch (_e) {
            return undefined;
          }
        };
      }
      if (typeof origReplace === 'function') {
        window.history.replaceState = function () {
          try {
            return origReplace.apply(window.history, arguments);
          } catch (_e) {
            return undefined;
          }
        };
      }
    }
  } catch (_histErr) {
    // 忽略
  }

  // 防护无同源授权时访问 indexedDB 抛出 SecurityError
  try {
    var _probeIdb = window.indexedDB;
    if (!_probeIdb) {
      throw new Error('empty');
    }
  } catch (_idbErr) {
    try {
      Object.defineProperty(window, 'indexedDB', {
        configurable: true,
        get: function () {
          return {
            open: function () {
              var req = { result: null, error: new Error('Offline sandbox'), onerror: null, onsuccess: null };
              setTimeout(function () {
                if (typeof req.onerror === 'function') req.onerror({ target: req });
              }, 0);
              return req;
            }
          };
        }
      });
    } catch (_idbDefErr) {
      // 忽略
    }
  }

  var MOCK_PAYLOAD_OBJ = {
    ok: true,
    success: true,
    code: 0,
    initialized: true,
    needsInit: false,
    needsSetup: false,
    loggedIn: false,
    data: {},
    list: [],
    items: [],
    rows: [],
    records: [],
    users: [],
    total: 0,
    studioMock: true,
    message: 'UI Studio 离线预览模拟响应'
  };
  var MOCK_JSON_TEXT = JSON.stringify(MOCK_PAYLOAD_OBJ);

  function isRelativeApiOrLocalUrl(rawUrl) {
    var u = String(rawUrl || '').trim().toLowerCase();
    if (!u) return true;
    if (u.indexOf('http://') === 0 || u.indexOf('https://') === 0 || u.indexOf('data:') === 0 || u.indexOf('blob:') === 0 || u.indexOf('//') === 0) {
      return false;
    }
    return true;
  }

  function createSyntheticResponse() {
    if (typeof Response === 'function') {
      return new Response(MOCK_JSON_TEXT, {
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Type': 'application/json;charset=utf-8' }
      });
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: function () { return 'application/json'; } },
      json: function () { return Promise.resolve(JSON.parse(MOCK_JSON_TEXT)); },
      text: function () { return Promise.resolve(MOCK_JSON_TEXT); },
      clone: function () { return createSyntheticResponse(); }
    };
  }

  // 安全包装 fetch，拦截相对后端接口或离线异常，防止点击按钮时报未捕获网络错误，并采集运行时接口调用
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      var urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      var methodStr = init && init.method
        ? String(init.method).toUpperCase()
        : (input && typeof input === 'object' && input.method ? String(input.method).toUpperCase() : 'GET');
      emitApiTrace(urlStr, methodStr);
      if (isRelativeApiOrLocalUrl(urlStr)) {
        notifyMock(urlStr, methodStr);
        return Promise.resolve(createSyntheticResponse());
      }
      try {
        return origFetch(input, init).catch(function () {
          notifyMock(urlStr, methodStr);
          return createSyntheticResponse();
        });
      } catch (_fetchErr) {
        notifyMock(urlStr, methodStr);
        return Promise.resolve(createSyntheticResponse());
      }
    };
  }

  // 安全包装 XMLHttpRequest，防止旧式或混合 XHR 相对接口在无后端时触发异常，并采集运行时接口调用
  if (typeof window.XMLHttpRequest === 'function') {
    var XhrProto = window.XMLHttpRequest.prototype;
    var origOpen = XhrProto.open;
    var origSend = XhrProto.send;
    XhrProto.open = function (method, url) {
      this.__xcMethod = String(method || 'GET').toUpperCase();
      this.__xcUrl = String(url || '');
      this.__xcMocked = isRelativeApiOrLocalUrl(this.__xcUrl);
      if (this.__xcMocked) {
        return;
      }
      return origOpen.apply(this, arguments);
    };
    XhrProto.send = function () {
      if (this.__xcUrl) {
        emitApiTrace(this.__xcUrl, this.__xcMethod || 'GET');
      }
      if (this.__xcMocked) {
        var self = this;
        notifyMock(this.__xcUrl, this.__xcMethod);
        setTimeout(function () {
          try {
            Object.defineProperty(self, 'readyState', { configurable: true, get: function () { return 4; } });
            Object.defineProperty(self, 'status', { configurable: true, get: function () { return 200; } });
            Object.defineProperty(self, 'statusText', { configurable: true, get: function () { return 'OK'; } });
            Object.defineProperty(self, 'responseText', { configurable: true, get: function () { return MOCK_JSON_TEXT; } });
            Object.defineProperty(self, 'response', { configurable: true, get: function () { return MOCK_JSON_TEXT; } });
          } catch (_defErr) {
            // 忽略只读字段赋值失败
          }
          if (typeof self.onreadystatechange === 'function') {
            try { self.onreadystatechange(new Event('readystatechange')); } catch (_e1) {}
          }
          try { self.dispatchEvent(new Event('readystatechange')); } catch (_e2) {}
          if (typeof self.onload === 'function') {
            try { self.onload(new Event('load')); } catch (_e3) {}
          }
          try { self.dispatchEvent(new Event('load')); } catch (_e4) {}
          try { self.dispatchEvent(new Event('loadend')); } catch (_e5) {}
        }, 0);
        return;
      }
      return origSend.apply(this, arguments);
    };
  }
})();`

  return `<script data-xc-studio-internal="true">\n${shimBody}\n</` + `script>`
}

/**
 * 构建注入到隔离 srcdoc iframe 内的调试与交互脚本
 * 注意：零外部依赖、零 Emoji，避免出现字面结束 script 标签序列
 */
export function buildStudioInspectorScript(bridgeToken: string): string {
  const safeTokenLiteral = JSON.stringify(String(bridgeToken ?? '')).replace(/</g, '\\u003c')

  const scriptBody = `(function () {
  if (window.__XC_STUDIO_BRIDGE_ACTIVE__) return;
  window.__XC_STUDIO_BRIDGE_ACTIVE__ = true;

  var TOKEN = ${safeTokenLiteral};
  var mode = 'inspect';
  var selectedEl = null;
  var hoveredEl = null;
  var dragState = null;
  var suppressClickUntil = 0;
  var hoverRaf = 0;
  var pendingHoverEl = null;
  var layoutRaf = 0;
  var pendingHighlight = null;
  var highlightRetryTimer = 0;
  var isProbingClickBypass = false;
  var probeResetTimer = 0;
  var inlineEditingEl = null;
  var inlineOrigText = '';
  var inlineOrigContentEditable = null;
  var inlineBlurHandler = null;
  var inlineKeyHandler = null;
  var initialDataView = document.documentElement ? document.documentElement.getAttribute('data-view') : null;

  var NON_PICKABLE_TAGS = {
    HTML: true,
    HEAD: true,
    SCRIPT: true,
    STYLE: true,
    LINK: true,
    META: true,
    TITLE: true,
    NOSCRIPT: true
  };

  function postToHost(payload) {
    if (!window.parent || window.parent === window) return;
    try {
      payload.token = TOKEN;
      window.parent.postMessage(payload, '*');
    } catch (_err) {
      // 忽略跨帧通信异常
    }
  }

  function safeCssEscape(str) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(str);
    }
    return String(str).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
  }

  function isInternalNode(node) {
    if (!node || node.nodeType !== 1) return false;
    var el = node;
    if (
      el.id === 'xc-studio-inspector-overlay' ||
      el.id === 'xc-studio-overrides' ||
      el.id === 'xc-studio-drag-preview'
    ) {
      return true;
    }
    if (typeof el.closest === 'function' && el.closest('[data-xc-studio-internal="true"]')) {
      return true;
    }
    return false;
  }

  function resolvePickableTarget(rawTarget) {
    var node = rawTarget;
    if (node && node.nodeType === 3) {
      node = node.parentElement;
    }
    if (!node || node.nodeType !== 1) return null;
    if (isInternalNode(node)) return null;
    if (NON_PICKABLE_TAGS[node.tagName]) return null;
    return node;
  }

  function buildElementSegment(el, forceNth) {
    var tag = el.tagName.toLowerCase();
    var classes = [];
    if (el.classList && el.classList.length) {
      for (var i = 0; i < el.classList.length; i++) {
        var cls = el.classList[i];
        if (!cls || cls.indexOf('xc-studio-') === 0) continue;
        classes.push('.' + safeCssEscape(cls));
        if (classes.length >= 2) break;
      }
    }
    var seg = tag + classes.join('');
    if (forceNth && el.parentElement) {
      var siblings = el.parentElement.children;
      var sameTagCount = 0;
      var indexInTag = 0;
      for (var j = 0; j < siblings.length; j++) {
        if (siblings[j].tagName === el.tagName) {
          sameTagCount++;
          if (siblings[j] === el) {
            indexInTag = sameTagCount;
          }
        }
      }
      if (sameTagCount > 1 && indexInTag > 0) {
        seg += ':nth-of-type(' + indexInTag + ')';
      }
    }
    return seg;
  }

  function isUniqueSelector(sel, target) {
    try {
      var list = document.querySelectorAll(sel);
      return list.length === 1 && list[0] === target;
    } catch (_err) {
      return false;
    }
  }

  function buildCompactSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    var tag = el.tagName.toLowerCase();
    if (tag === 'body') return 'body';

    if (el.id) {
      var idSel = '#' + safeCssEscape(el.id);
      if (isUniqueSelector(idSel, el)) return idSel;
    }

    var maxPreferredDepth = 4;
    var parts = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && cur.tagName !== 'HTML') {
      if (cur.tagName === 'BODY') {
        parts.unshift('body');
        break;
      }
      if (cur !== el && cur.id) {
        var ancestorIdSel = '#' + safeCssEscape(cur.id);
        parts.unshift(ancestorIdSel);
        var candidateWithId = parts.join(' > ');
        if (isUniqueSelector(candidateWithId, el)) {
          return candidateWithId;
        }
      } else {
        var seg = buildElementSegment(cur, false);
        parts.unshift(seg);
        var candidate = parts.join(' > ');
        if (parts.length <= maxPreferredDepth && isUniqueSelector(candidate, el)) {
          return candidate;
        }
      }
      cur = cur.parentElement;
      if (parts.length >= 6) break;
    }

    // 补充 nth-of-type 确保在同构兄弟节点场景仍可精确定位
    var exactParts = [];
    cur = el;
    while (cur && cur.nodeType === 1 && cur.tagName !== 'HTML') {
      if (cur.tagName === 'BODY') {
        exactParts.unshift('body');
        break;
      }
      if (cur !== el && cur.id) {
        exactParts.unshift('#' + safeCssEscape(cur.id));
        var idChain = exactParts.join(' > ');
        if (isUniqueSelector(idChain, el)) return idChain;
      } else {
        exactParts.unshift(buildElementSegment(cur, true));
        var exactChain = exactParts.join(' > ');
        if (isUniqueSelector(exactChain, el)) return exactChain;
      }
      cur = cur.parentElement;
      if (exactParts.length >= 8) break;
    }

    return exactParts.join(' > ') || parts.join(' > ') || tag;
  }

  function readPrimaryElementText(el) {
    if (!el) return '';
    if (!el.children || el.children.length === 0) {
      return (el.textContent || '').replace(/\\s+/g, ' ').trim();
    }
    if (el.__xcPrimaryTextNode && el.__xcPrimaryTextNode.parentNode === el) {
      return String(el.__xcPrimaryTextNode.nodeValue || '').replace(/\\s+/g, ' ').trim();
    }
    var children = el.childNodes;
    for (var i = 0; i < children.length; i++) {
      var node = children[i];
      if (node.nodeType === 3 && /\\S/.test(node.nodeValue || '')) {
        el.__xcPrimaryTextNode = node;
        return String(node.nodeValue || '').replace(/\\s+/g, ' ').trim();
      }
    }
    return '';
  }

  function applyLiveElementText(el, nextText) {
    if (!el) return;
    var safeStr = String(nextText == null ? '' : nextText);
    if (!el.children || el.children.length === 0) {
      el.textContent = safeStr;
      return;
    }
    if (el.__xcPrimaryTextNode && el.__xcPrimaryTextNode.parentNode === el) {
      var cachedRaw = String(el.__xcPrimaryTextNode.nodeValue || '');
      var cLead = /^\\s*/.exec(cachedRaw);
      var cTrail = /\\s*$/.exec(cachedRaw);
      el.__xcPrimaryTextNode.nodeValue = (cLead ? cLead[0] : '') + safeStr + (cTrail ? cTrail[0] : '');
      return;
    }
    var children = el.childNodes;
    for (var i = 0; i < children.length; i++) {
      var node = children[i];
      if (node.nodeType === 3 && /\\S/.test(node.nodeValue || '')) {
        el.__xcPrimaryTextNode = node;
        var raw = String(node.nodeValue || '');
        var leadMatch = /^\\s*/.exec(raw);
        var trailMatch = /\\s*$/.exec(raw);
        node.nodeValue = (leadMatch ? leadMatch[0] : '') + safeStr + (trailMatch ? trailMatch[0] : '');
        return;
      }
    }
    var created = document.createTextNode(safeStr);
    el.__xcPrimaryTextNode = created;
    el.appendChild(created);
  }

  function trimOuterHtml(el) {
    try {
      var raw = el.outerHTML || '';
      var cleaned = raw.replace(/\\sdata-xc-node="[^"]*"/g, '');
      if (cleaned.length <= 2048) return cleaned;
      return cleaned.slice(0, 2045) + '...';
    } catch (_err) {
      return '';
    }
  }

  function roundMetric(num) {
    return Math.round((Number(num) || 0) * 100) / 100;
  }

  function extractSelectedContext(el) {
    var rect = el.getBoundingClientRect();
    var cs = window.getComputedStyle(el);
    var selector = buildCompactSelector(el);
    var attrNodeId = el.getAttribute('data-xc-node');
    var xcNodeId = attrNodeId && attrNodeId.trim() ? attrNodeId.trim() : 'path:' + selector;

    var classList = [];
    if (el.classList) {
      for (var i = 0; i < el.classList.length; i++) {
        var c = el.classList[i];
        if (c && c.indexOf('xc-studio-') !== 0) classList.push(c);
      }
    }

    var textPreview = (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
    var directPrimaryText = readPrimaryElementText(el);
    var fullText = directPrimaryText || (el.textContent || '').replace(/\\s+/g, ' ').trim();
    var hasChildElements = Boolean(el.children && el.children.length > 0);
    var nonTextTagRe = /^(html|head|body|script|style|link|meta|svg|path|circle|rect|line|polygon|polyline|video|audio|canvas|iframe|hr|br|input|textarea|select|option|img|source|embed|object|table|tbody|thead|tr|ul|ol)$/i;
    var isTextEditable = !nonTextTagRe.test(el.tagName) && (!hasChildElements || directPrimaryText.length > 0);

    var inlineHandlers = {};
    var handlerAttrs = ['onclick', 'onsubmit', 'onchange', 'oninput', '@click', 'v-on:click'];
    for (var hi = 0; hi < handlerAttrs.length; hi++) {
      var hAttr = handlerAttrs[hi];
      var hCode = el.getAttribute(hAttr);
      if (hCode && hCode.trim()) {
        inlineHandlers[hAttr] = hCode.trim().slice(0, 240);
      }
    }

    var formEl = el.tagName === 'FORM'
      ? el
      : (typeof el.closest === 'function' ? el.closest('form') : null);
    var formAction = formEl ? (formEl.getAttribute('action') || '') : '';
    var formMethod = formEl ? (formEl.getAttribute('method') || 'GET').toUpperCase() : '';

    var ancestorInteractiveIds = [];
    var anc = el;
    var ancDepth = 0;
    while (anc && anc.nodeType === 1 && anc.tagName !== 'BODY' && ancDepth < 5) {
      if (anc.id && anc.id.trim()) {
        ancestorInteractiveIds.push(anc.id.trim());
      }
      anc = anc.parentElement;
      ancDepth++;
    }

    var computedStyles = {
      margin: cs.margin,
      marginTop: cs.marginTop,
      marginRight: cs.marginRight,
      marginBottom: cs.marginBottom,
      marginLeft: cs.marginLeft,
      border: cs.border,
      borderTopWidth: cs.borderTopWidth,
      borderRightWidth: cs.borderRightWidth,
      borderBottomWidth: cs.borderBottomWidth,
      borderLeftWidth: cs.borderLeftWidth,
      padding: cs.padding,
      paddingTop: cs.paddingTop,
      paddingRight: cs.paddingRight,
      paddingBottom: cs.paddingBottom,
      paddingLeft: cs.paddingLeft,
      width: cs.width,
      maxWidth: cs.maxWidth,
      height: cs.height,
      display: cs.display,
      color: cs.color,
      backgroundColor: cs.backgroundColor,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      borderRadius: cs.borderRadius,
      gap: cs.gap,
      position: cs.position,
      transform: cs.transform,
      flexDirection: cs.flexDirection,
      justifyContent: cs.justifyContent,
      alignItems: cs.alignItems,
      boxSizing: cs.boxSizing
    };

    var parentEl = el.parentElement;
    var pcs = parentEl ? window.getComputedStyle(parentEl) : null;

    return {
      xcNodeId: xcNodeId,
      selector: selector,
      tagName: el.tagName.toLowerCase(),
      idAttr: el.id || '',
      classList: classList,
      textPreview: textPreview,
      fullText: fullText,
      hasChildElements: hasChildElements,
      isTextEditable: isTextEditable,
      inlineHandlers: inlineHandlers,
      formAction: formAction || undefined,
      formMethod: formMethod || undefined,
      ancestorInteractiveIds: ancestorInteractiveIds,
      outerHTML: trimOuterHtml(el),
      rect: {
        width: roundMetric(rect.width),
        height: roundMetric(rect.height),
        top: roundMetric(rect.top),
        left: roundMetric(rect.left)
      },
      computedStyles: computedStyles,
      boxModel: {
        margin: {
          top: cs.marginTop,
          right: cs.marginRight,
          bottom: cs.marginBottom,
          left: cs.marginLeft
        },
        border: {
          top: cs.borderTopWidth,
          right: cs.borderRightWidth,
          bottom: cs.borderBottomWidth,
          left: cs.borderLeftWidth
        },
        padding: {
          top: cs.paddingTop,
          right: cs.paddingRight,
          bottom: cs.paddingBottom,
          left: cs.paddingLeft
        },
        width: cs.width,
        height: cs.height,
        boxSizing: cs.boxSizing
      },
      parentLayout: {
        tagName: parentEl ? parentEl.tagName.toLowerCase() : '',
        display: pcs ? pcs.display : 'block',
        flexDirection: pcs ? pcs.flexDirection : 'row',
        justifyContent: pcs ? pcs.justifyContent : 'normal',
        alignItems: pcs ? pcs.alignItems : 'normal',
        gap: pcs ? pcs.gap : 'normal',
        gridTemplateColumns: pcs ? pcs.gridTemplateColumns : 'none'
      }
    };
  }

  // 构建调试叠加层 DOM
  var overlay = document.createElement('div');
  overlay.id = 'xc-studio-inspector-overlay';
  overlay.setAttribute('data-xc-studio-internal', 'true');
  overlay.style.cssText =
    'position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;';

  var hoverBox = document.createElement('div');
  hoverBox.setAttribute('data-xc-studio-internal', 'true');
  hoverBox.style.cssText =
    'position:fixed;display:none;pointer-events:none;border:1.5px dashed #06b6d4;background:rgba(6,182,212,0.08);border-radius:3px;box-sizing:border-box;transition:all 60ms ease-out;';

  var hoverLabel = document.createElement('div');
  hoverLabel.setAttribute('data-xc-studio-internal', 'true');
  hoverLabel.style.cssText =
    'position:absolute;left:0;top:-22px;padding:2px 6px;border-radius:4px;background:#0891b2;color:#ffffff;font-size:10px;line-height:14px;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.28);';
  hoverBox.appendChild(hoverLabel);

  var selectBox = document.createElement('div');
  selectBox.setAttribute('data-xc-studio-internal', 'true');
  selectBox.style.cssText =
    'position:fixed;display:none;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,0.05);border-radius:3px;box-sizing:border-box;box-shadow:0 0 0 1px rgba(255,255,255,0.65),0 4px 14px rgba(37,99,235,0.25);';

  var selectLabel = document.createElement('div');
  selectLabel.setAttribute('data-xc-studio-internal', 'true');
  selectLabel.style.cssText =
    'position:absolute;left:0;top:-24px;max-width:320px;overflow:hidden;text-overflow:ellipsis;padding:2px 8px;border-radius:4px;background:#2563eb;color:#ffffff;font-size:10px;font-weight:600;line-height:16px;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
  selectBox.appendChild(selectLabel);

  var dragHud = document.createElement('div');
  dragHud.setAttribute('data-xc-studio-internal', 'true');
  dragHud.style.cssText =
    'position:fixed;display:none;pointer-events:none;padding:3px 8px;border-radius:6px;background:#0f172a;color:#38bdf8;border:1px solid rgba(56,189,248,0.45);font-size:11px;font-weight:600;line-height:16px;white-space:nowrap;box-shadow:0 6px 16px rgba(0,0,0,0.35);z-index:2147483647;';

  function createHandle(edge, cursor, titleText, posStyle) {
    var h = document.createElement('div');
    h.setAttribute('data-xc-studio-internal', 'true');
    h.setAttribute('data-edge', edge);
    h.setAttribute('title', titleText);
    h.style.cssText =
      'position:absolute;pointer-events:auto;touch-action:none;background:#ffffff;border:1.5px solid #2563eb;border-radius:999px;box-shadow:0 1px 4px rgba(0,0,0,0.32);cursor:' +
      cursor +
      ';' +
      posStyle;
    h.addEventListener('pointerdown', onHandlePointerDown);
    return h;
  }

  var handleTop = createHandle(
    'top',
    'ns-resize',
    '上下拖动调节上外边距，按住 Shift 调上内边距',
    'width:28px;height:7px;left:50%;top:-5px;transform:translateX(-50%);',
  );
  var handleBottom = createHandle(
    'bottom',
    'ns-resize',
    '上下拖动调节高度，按住 Shift 调下内边距',
    'width:28px;height:7px;left:50%;bottom:-5px;transform:translateX(-50%);',
  );
  var handleLeft = createHandle(
    'left',
    'ew-resize',
    '左右拖动调节左外边距，按住 Shift 调左内边距',
    'width:7px;height:28px;left:-5px;top:50%;transform:translateY(-50%);',
  );
  var handleRight = createHandle(
    'right',
    'ew-resize',
    '左右拖动调节宽度，按住 Shift 调右内边距',
    'width:7px;height:28px;right:-5px;top:50%;transform:translateY(-50%);',
  );

  selectBox.appendChild(handleTop);
  selectBox.appendChild(handleBottom);
  selectBox.appendChild(handleLeft);
  selectBox.appendChild(handleRight);

  overlay.appendChild(hoverBox);
  overlay.appendChild(selectBox);
  overlay.appendChild(dragHud);

  function mountOverlay() {
    var root = document.documentElement;
    if (root && !overlay.isConnected) {
      root.appendChild(overlay);
    }
  }
  mountOverlay();

  function positionBox(box, labelEl, el, text) {
    if (!el || !el.isConnected) {
      box.style.display = 'none';
      return;
    }
    var r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
    if (labelEl) {
      labelEl.textContent = text;
      labelEl.style.top = r.top < 26 ? '4px' : '-24px';
    }
  }

  function syncOverlayBoxes() {
    if (mode !== 'inspect') {
      hoverBox.style.display = 'none';
      selectBox.style.display = 'none';
      dragHud.style.display = 'none';
      return;
    }
    if (hoveredEl && hoveredEl !== selectedEl && hoveredEl.isConnected && !dragState) {
      var hr = hoveredEl.getBoundingClientRect();
      var hName =
        hoveredEl.tagName.toLowerCase() +
        (hoveredEl.id ? '#' + hoveredEl.id : '') +
        ' ' +
        Math.round(hr.width) +
        'x' +
        Math.round(hr.height);
      positionBox(hoverBox, hoverLabel, hoveredEl, hName);
    } else {
      hoverBox.style.display = 'none';
    }

    if (selectedEl && selectedEl.isConnected) {
      var sr = selectedEl.getBoundingClientRect();
      var selText =
        buildCompactSelector(selectedEl) +
        ' | ' +
        Math.round(sr.width) +
        'x' +
        Math.round(sr.height);
      positionBox(selectBox, selectLabel, selectedEl, selText);
    } else {
      selectBox.style.display = 'none';
    }
  }

  function scheduleLayoutSync() {
    if (layoutRaf) return;
    layoutRaf = window.requestAnimationFrame(function () {
      layoutRaf = 0;
      syncOverlayBoxes();
    });
  }

  function getOrCreateStyleEl(id) {
    var existing = document.getElementById(id);
    if (existing && existing.tagName === 'STYLE') return existing;
    var styleEl = document.createElement('style');
    styleEl.id = id;
    styleEl.setAttribute('data-xc-studio-internal', 'true');
    var parent = document.head || document.documentElement;
    if (parent) parent.appendChild(styleEl);
    return styleEl;
  }

  function cleanSingleLine(str) {
    return String(str || '').replace(/\\s+/g, ' ').trim();
  }

  function findEnclosingTopViewId(el, topViewIds) {
    var cur = el ? el.parentElement : null;
    while (cur && cur.nodeType === 1) {
      if (cur.id && topViewIds[cur.id]) return cur.id;
      cur = cur.parentElement;
    }
    return undefined;
  }

  function extractHeadingLabel(el, fallback) {
    if (!el) return fallback;
    var aria = cleanSingleLine(el.getAttribute('aria-label'));
    if (aria) return aria.slice(0, 48);
    var dataTitle = cleanSingleLine(el.getAttribute('data-title') || el.getAttribute('title'));
    if (dataTitle) return dataTitle.slice(0, 48);

    var headingSelectors = [
      '.modal-h h3',
      '.modal-h h2',
      '.modal-h h1',
      '.modal-title',
      '.card-h h2',
      '.card-h h3',
      'h1',
      'h2',
      'h3'
    ];
    for (var i = 0; i < headingSelectors.length; i++) {
      var h = el.querySelector(headingSelectors[i]);
      if (h) {
        var txt = cleanSingleLine(h.textContent);
        if (txt) return txt.slice(0, 48);
      }
    }
    return fallback;
  }

  function collectNavLabelMap() {
    var map = {};
    var navEls = document.querySelectorAll('[data-nav], [data-page], [data-tab], [data-view-target], [aria-controls]');
    for (var i = 0; i < navEls.length; i++) {
      var navEl = navEls[i];
      if (isInternalNode(navEl)) continue;
      var txt = cleanSingleLine(navEl.textContent);
      if (!txt) continue;
      var keys = [
        navEl.getAttribute('data-nav'),
        navEl.getAttribute('data-page'),
        navEl.getAttribute('data-tab'),
        navEl.getAttribute('data-view-target'),
        navEl.getAttribute('aria-controls')
      ];
      for (var j = 0; j < keys.length; j++) {
        var k = cleanSingleLine(keys[j]);
        if (k && !map[k]) {
          map[k] = txt.slice(0, 40);
        }
      }
    }
    return map;
  }

  function inferDataViewValue(el) {
    var dv = cleanSingleLine(el.getAttribute('data-view') || el.getAttribute('data-page'));
    if (dv) return dv;
    var id = el.id || '';
    if (id.indexOf('view') === 0 && id.length > 4) {
      return id.slice(4).toLowerCase();
    }
    if (el.classList.contains('wizard')) return 'wizard';
    if (el.classList.contains('login')) return 'login';
    if (el.classList.contains('app')) return 'app';
    return undefined;
  }

  function isElementVisibleQuick(el) {
    if (!el || !el.isConnected) return false;
    if (el.hidden) return false;
    try {
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      return true;
    } catch (_err) {
      return false;
    }
  }

  function scanDocumentScenes() {
    var scenes = [];
    var seenSelectors = {};
    var navMap = collectNavLabelMap();
    var topViewIds = {};

    function addScene(item) {
      if (!item || !item.selector || seenSelectors[item.selector]) return;
      seenSelectors[item.selector] = true;
      scenes.push(item);
    }

    // 1. 扫描顶级视图（例如向导页、登录页、主工作台视图；排除 html/body 自身含 data-view 状态属性）
    var viewCandidates = document.querySelectorAll('[id^="view"], [data-view], .wizard, .login, .app');
    for (var i = 0; i < viewCandidates.length; i++) {
      var vEl = viewCandidates[i];
      if (!vEl || vEl === document.documentElement || vEl === document.body) continue;
      if (vEl.tagName === 'HTML' || vEl.tagName === 'BODY') continue;
      if (isInternalNode(vEl)) continue;
      var vCls = String(vEl.className || '');
      if (vCls.indexOf('overlay') >= 0 || vCls.indexOf('loading') >= 0 || vCls.indexOf('modal') >= 0) {
        continue;
      }
      var vSel = vEl.id ? '#' + safeCssEscape(vEl.id) : buildCompactSelector(vEl);
      var dvVal = inferDataViewValue(vEl);
      if (vEl.id) topViewIds[vEl.id] = true;
      var defaultViewLabel =
        dvVal === 'wizard'
          ? '系统初始化引导页'
          : dvVal === 'login'
            ? '用户登录页'
            : dvVal === 'app'
              ? '主应用工作台外壳'
              : vEl.id || '顶级视图';
      var viewLabel =
        dvVal === 'app'
          ? cleanSingleLine(vEl.getAttribute('aria-label')) || defaultViewLabel
          : extractHeadingLabel(vEl, defaultViewLabel);
      addScene({
        id: 'scene-view-' + (vEl.id || i),
        kind: 'page',
        subKind: 'view',
        label: viewLabel,
        selector: vSel,
        elementId: vEl.id || undefined,
        dataViewValue: dvVal,
        isDefaultVisible: isElementVisibleQuick(vEl)
      });
    }

    // 2. 扫描应用内子页面与分页滑块（pane-* / tabpanel / fill-page-slide / [data-page]）
    var paneCandidates = document.querySelectorAll('.app-pane, [id^="pane-"], [role="tabpanel"], .tab-pane, .fill-page-slide, [data-page]');
    for (var p = 0; p < paneCandidates.length; p++) {
      var pEl = paneCandidates[p];
      if (isInternalNode(pEl)) continue;
      var isSlide = pEl.classList.contains('fill-page-slide') || pEl.hasAttribute('data-step');
      var pId = pEl.id || '';
      var navKey = cleanSingleLine(pEl.getAttribute('data-pane') || pEl.getAttribute('data-page') || pEl.getAttribute('data-tab') || pId.replace(/^pane-/, ''));
      var fallbackPaneLabel = navKey ? navMap[navKey] || navKey : '子页面 #' + (p + 1);
      if (isSlide && !navMap[navKey]) {
        var stepIdx = pEl.getAttribute('data-step');
        fallbackPaneLabel = stepIdx !== null ? '填报步骤第 ' + (Number(stepIdx) + 1) + ' 步' : '分页视图 #' + (p + 1);
      }
      var pLabel = (navKey && navMap[navKey]) ? navMap[navKey] : extractHeadingLabel(pEl, fallbackPaneLabel);
      var pSel = pId ? '#' + safeCssEscape(pId) : buildCompactSelector(pEl);
      addScene({
        id: 'scene-pane-' + (pId || p),
        kind: 'page',
        subKind: isSlide ? 'slide' : 'pane',
        label: pLabel,
        selector: pSel,
        elementId: pId || undefined,
        parentViewId: findEnclosingTopViewId(pEl, topViewIds),
        navKey: navKey || undefined,
        isDefaultVisible: isElementVisibleQuick(pEl)
      });
    }

    // 3. 扫描所有模态框 / 抽屉 / 对话框 / 选择面板（精确过滤内部子节点，防误报）
    var modalCandidates = document.querySelectorAll(
      'dialog, .modal-overlay, .drawer-overlay, .custom-picker-panel, [role="dialog"], [aria-modal="true"], .modal[id], [id^="modal"], [id^="dlg"]'
    );
    for (var m = 0; m < modalCandidates.length; m++) {
      var mEl = modalCandidates[m];
      if (isInternalNode(mEl)) continue;
      var mId = mEl.id || '';
      var mRole = (mEl.getAttribute('role') || '').toLowerCase();
      var isModalRoot =
        mEl.tagName === 'DIALOG' ||
        mEl.classList.contains('modal-overlay') ||
        mEl.classList.contains('drawer-overlay') ||
        mEl.classList.contains('custom-picker-panel') ||
        mEl.classList.contains('modal') ||
        mRole === 'dialog' ||
        mEl.getAttribute('aria-modal') === 'true';

      if (!isModalRoot) {
        continue;
      }

      if (mEl.parentElement && mEl.parentElement.closest('.modal-card')) {
        continue;
      }

      var subKind = mEl.classList.contains('drawer-overlay')
        ? 'drawer'
        : mEl.tagName === 'DIALOG'
          ? 'dialog'
          : 'modal';
      var mLabel = extractHeadingLabel(mEl, mId || '模态弹窗 #' + (m + 1));
      var mSel = mId ? '#' + safeCssEscape(mId) : buildCompactSelector(mEl);
      addScene({
        id: 'scene-modal-' + (mId || m),
        kind: 'modal',
        subKind: subKind,
        label: mLabel,
        selector: mSel,
        elementId: mId || undefined,
        parentViewId: findEnclosingTopViewId(mEl, topViewIds),
        isDefaultVisible: isElementVisibleQuick(mEl)
      });
    }

    postToHost({
      type: 'XC_STUDIO_SCENES',
      scenes: scenes
    });
  }

  function applySceneActivation(scene) {
    var forceEl = getOrCreateStyleEl('xc-studio-scene-force');
    forceEl.textContent = '';
    if (!scene || !scene.selector) {
      if (document.documentElement) {
        if (initialDataView !== null) {
          document.documentElement.setAttribute('data-view', initialDataView);
        } else {
          document.documentElement.removeAttribute('data-view');
        }
      }
      scheduleLayoutSync();
      postToHost({ type: 'XC_STUDIO_SCENE_ACTIVATED', sceneId: null });
      return;
    }

    var cssLines = [];
    var sel = scene.selector;

    if (scene.kind === 'modal') {
      if (document.documentElement && document.getElementById('viewApp')) {
        document.documentElement.setAttribute('data-view', 'app');
      }
      var modalTargetEl = null;
      try { modalTargetEl = document.querySelector(sel); } catch (_mErr) {}
      var modalDisplay = modalTargetEl && modalTargetEl.classList && modalTargetEl.classList.contains('modal-overlay') ? 'flex' : 'block';
      cssLines.push(
        '.modal-overlay:not(' + sel + '), [role="dialog"]:not(' + sel + '), dialog[open]:not(' + sel + '), .drawer-overlay:not(' + sel + '), .custom-picker-panel:not(' + sel + ') { display: none !important; }'
      );
      cssLines.push(
        sel + ', ' + sel + '[hidden] { display: ' + modalDisplay + ' !important; visibility: visible !important; opacity: 1 !important; pointer-events: auto !important; z-index: 100900 !important; }'
      );
    } else if (scene.subKind === 'view') {
      cssLines.push('.modal-overlay, [role="dialog"], dialog[open], .drawer-overlay, .custom-picker-panel { display: none !important; }');
      if (document.documentElement && scene.dataViewValue) {
        document.documentElement.setAttribute('data-view', scene.dataViewValue);
      }
      var viewTargetEl = null;
      try { viewTargetEl = document.querySelector(sel); } catch (_vErr) {}
      cssLines.push(
        '[id^="view"]:not(' + sel + '):not(.login-loading-overlay), .wizard:not(' + sel + '), .login:not(' + sel + '), .app:not(' + sel + ') { display: none !important; }'
      );
      var curViewDisplay = viewTargetEl ? window.getComputedStyle(viewTargetEl).display : 'none';
      if (!viewTargetEl || curViewDisplay === 'none') {
        var viewDisplay = (scene.dataViewValue === 'wizard' || scene.dataViewValue === 'login') ? 'flex' : 'block';
        cssLines.push(
          sel + ', ' + sel + '[hidden] { display: ' + viewDisplay + ' !important; visibility: visible !important; opacity: 1 !important; }'
        );
      } else {
        // 保留宿主原有 grid / flex 布局声明，仅确保可见
        cssLines.push(
          sel + ', ' + sel + '[hidden] { visibility: visible !important; opacity: 1 !important; }'
        );
      }
    } else {
      cssLines.push('.modal-overlay, [role="dialog"], dialog[open], .drawer-overlay, .custom-picker-panel { display: none !important; }');
      var parentEl = scene.parentViewId ? document.getElementById(scene.parentViewId) : null;
      var parentDataView = parentEl ? inferDataViewValue(parentEl) : undefined;
      if (document.documentElement) {
        if (parentEl && parentDataView) {
          document.documentElement.setAttribute('data-view', parentDataView);
        } else if (document.getElementById('viewApp')) {
          document.documentElement.setAttribute('data-view', 'app');
        }
      }
      if (parentEl && scene.parentViewId) {
        var parentSel = '#' + safeCssEscape(scene.parentViewId);
        if (!parentDataView) {
          cssLines.push(
            '[id^="view"]:not(' + parentSel + '):not(.login-loading-overlay), .wizard:not(' + parentSel + '), .login:not(' + parentSel + '), .app:not(' + parentSel + ') { display: none !important; }'
          );
        }
        var curParentDisplay = window.getComputedStyle(parentEl).display;
        if (curParentDisplay === 'none') {
          cssLines.push(parentSel + ', ' + parentSel + '[hidden] { display: block !important; visibility: visible !important; opacity: 1 !important; }');
        } else {
          cssLines.push(parentSel + ' { visibility: visible !important; opacity: 1 !important; }');
        }
      }
      var targetEl = null;
      try { targetEl = document.querySelector(sel); } catch (_tErr) {}
      if (scene.subKind === 'slide') {
        var parentPane = targetEl ? targetEl.closest('.app-pane, [id^="pane-"], [role="tabpanel"], .tab-pane') : null;
        if (parentPane && parentPane.id) {
          var paneSel = '#' + safeCssEscape(parentPane.id);
          cssLines.push('.app-pane:not(' + paneSel + '), [id^="pane-"]:not(' + paneSel + ') { display: none !important; }');
          cssLines.push(paneSel + ', ' + paneSel + '[hidden] { display: block !important; visibility: visible !important; }');
        }
        cssLines.push('.fill-page-slide:not(' + sel + ') { display: none !important; }');
        cssLines.push(sel + ', ' + sel + '[hidden] { display: block !important; visibility: visible !important; opacity: 1 !important; }');
      } else {
        cssLines.push('.app-pane:not(' + sel + '), [id^="pane-"]:not(' + sel + '), [role="tabpanel"]:not(' + sel + '), .tab-pane:not(' + sel + ') { display: none !important; }');
        cssLines.push(sel + ', ' + sel + '[hidden] { display: block !important; visibility: visible !important; opacity: 1 !important; }');
      }

      if (scene.navKey) {
        var navBtns = document.querySelectorAll('.nav-item[data-nav]');
        for (var nb = 0; nb < navBtns.length; nb++) {
          var btn = navBtns[nb];
          if (btn && btn.classList) {
            btn.classList.toggle('active', btn.getAttribute('data-nav') === scene.navKey);
          }
        }
      }
      var pageTitleEl = document.getElementById('pageTitle');
      if (pageTitleEl && scene.label) {
        pageTitleEl.textContent = scene.label;
      }
    }

    forceEl.textContent = cssLines.join('\\n');
    if (selectedEl && !isElementVisibleQuick(selectedEl)) {
      selectedEl = null;
    }
    try { window.scrollTo(0, 0); } catch (_scrollErr) {}
    scheduleLayoutSync();
    postToHost({ type: 'XC_STUDIO_SCENE_ACTIVATED', sceneId: scene.id });
  }

  function clearDragPreviewStyle() {
    var el = document.getElementById('xc-studio-drag-preview');
    if (el && el.parentNode) {
      el.parentNode.removeChild(el);
    }
  }

  function setDragPreviewStyle(selector, prop, val) {
    if (!selector) return;
    var styleEl = getOrCreateStyleEl('xc-studio-drag-preview');
    styleEl.textContent = selector + ' { ' + prop + ': ' + val + ' !important; }';
  }

  function resolveEdgeProperty(edge, usePadding) {
    if (edge === 'top') return usePadding ? { css: 'padding-top', camel: 'paddingTop', axis: 'y' } : { css: 'margin-top', camel: 'marginTop', axis: 'y' };
    if (edge === 'bottom') return usePadding ? { css: 'padding-bottom', camel: 'paddingBottom', axis: 'y' } : { css: 'height', camel: 'height', axis: 'y' };
    if (edge === 'left') return usePadding ? { css: 'padding-left', camel: 'paddingLeft', axis: 'x' } : { css: 'margin-left', camel: 'marginLeft', axis: 'x' };
    return usePadding ? { css: 'padding-right', camel: 'paddingRight', axis: 'x' } : { css: 'width', camel: 'width', axis: 'x' };
  }

  function onHandlePointerDown(e) {
    if (mode !== 'inspect' || !selectedEl || !selectedEl.isConnected) return;
    e.preventDefault();
    e.stopPropagation();

    var handle = e.currentTarget;
    var edge = handle.getAttribute('data-edge') || 'right';
    var propInfo = resolveEdgeProperty(edge, Boolean(e.shiftKey));
    var cs = window.getComputedStyle(selectedEl);
    var rect = selectedEl.getBoundingClientRect();
    var startNum = parseFloat(cs[propInfo.camel]);
    if (isNaN(startNum)) {
      startNum = propInfo.css === 'width' ? rect.width : propInfo.css === 'height' ? rect.height : 0;
    }

    var selector = buildCompactSelector(selectedEl);
    var attrNodeId = selectedEl.getAttribute('data-xc-node');
    var xcNodeId = attrNodeId && attrNodeId.trim() ? attrNodeId.trim() : 'path:' + selector;

    dragState = {
      pointerId: e.pointerId,
      handle: handle,
      edge: edge,
      cssProp: propInfo.css,
      axis: propInfo.axis,
      startX: e.clientX,
      startY: e.clientY,
      startVal: startNum,
      lastVal: Math.round(startNum),
      selector: selector,
      xcNodeId: xcNodeId,
      rafPending: false
    };

    try {
      handle.setPointerCapture(e.pointerId);
    } catch (_err) {
      // 忽略不支持指针捕获的上下文
    }

    window.addEventListener('pointermove', onDragPointerMove, true);
    window.addEventListener('pointerup', onDragPointerEnd, true);
    window.addEventListener('pointercancel', onDragPointerEnd, true);
  }

  function emitDragUpdate(commit) {
    if (!dragState || !selectedEl || !selectedEl.isConnected) return;
    var valStr = dragState.lastVal + 'px';
    var stylesObj = {};
    stylesObj[dragState.cssProp] = valStr;
    var payload = {
      type: 'XC_STUDIO_BOX_DRAG_UPDATE',
      xcNodeId: dragState.xcNodeId,
      selector: dragState.selector,
      prop: dragState.cssProp,
      value: valStr,
      styles: stylesObj,
      commit: Boolean(commit)
    };
    if (commit) {
      payload.element = extractSelectedContext(selectedEl);
    }
    postToHost(payload);
  }

  function onDragPointerMove(e) {
    if (!dragState || !selectedEl || !selectedEl.isConnected) return;
    e.preventDefault();
    var delta = dragState.axis === 'x' ? e.clientX - dragState.startX : e.clientY - dragState.startY;
    var rawNext = Math.round(dragState.startVal + delta);
    var minVal = dragState.cssProp.indexOf('margin') === 0 ? -160 : 0;
    var nextVal = Math.max(minVal, Math.min(2400, rawNext));
    dragState.lastVal = nextVal;

    var valStr = nextVal + 'px';
    setDragPreviewStyle(dragState.selector, dragState.cssProp, valStr);

    dragHud.style.display = 'block';
    dragHud.textContent = dragState.cssProp + ': ' + valStr;
    dragHud.style.left = Math.min(window.innerWidth - 140, Math.max(8, e.clientX + 14)) + 'px';
    dragHud.style.top = Math.min(window.innerHeight - 36, Math.max(8, e.clientY + 14)) + 'px';

    scheduleLayoutSync();

    if (!dragState.rafPending) {
      dragState.rafPending = true;
      window.requestAnimationFrame(function () {
        if (!dragState) return;
        dragState.rafPending = false;
        emitDragUpdate(false);
      });
    }
  }

  function onDragPointerEnd(e) {
    if (!dragState) return;
    e.preventDefault();
    e.stopPropagation();

    try {
      dragState.handle.releasePointerCapture(dragState.pointerId);
    } catch (_err) {
      // 忽略释放异常
    }

    window.removeEventListener('pointermove', onDragPointerMove, true);
    window.removeEventListener('pointerup', onDragPointerEnd, true);
    window.removeEventListener('pointercancel', onDragPointerEnd, true);

    suppressClickUntil = Date.now() + 180;
    dragHud.style.display = 'none';
    emitDragUpdate(true);
    dragState = null;
    scheduleLayoutSync();
  }

  function onDocumentMouseMove(e) {
    if (mode !== 'inspect' || dragState) return;
    pendingHoverEl = resolvePickableTarget(e.target);
    if (hoverRaf) return;
    hoverRaf = window.requestAnimationFrame(function () {
      hoverRaf = 0;
      if (mode !== 'inspect' || dragState) return;
      var nextEl = pendingHoverEl;
      if (nextEl === hoveredEl) return;
      hoveredEl = nextEl;
      syncOverlayBoxes();
      if (hoveredEl && hoveredEl.isConnected) {
        var r = hoveredEl.getBoundingClientRect();
        var sel = buildCompactSelector(hoveredEl);
        var attrId = hoveredEl.getAttribute('data-xc-node');
        postToHost({
          type: 'XC_STUDIO_HOVER',
          element: {
            xcNodeId: attrId && attrId.trim() ? attrId.trim() : 'path:' + sel,
            selector: sel,
            tagName: hoveredEl.tagName.toLowerCase(),
            rect: {
              width: roundMetric(r.width),
              height: roundMetric(r.height),
              top: roundMetric(r.top),
              left: roundMetric(r.left)
            }
          }
        });
      } else {
        postToHost({ type: 'XC_STUDIO_HOVER', element: null });
      }
    });
  }

  function onDocumentMouseLeave() {
    if (mode !== 'inspect' || dragState) return;
    if (!hoveredEl) return;
    hoveredEl = null;
    syncOverlayBoxes();
    postToHost({ type: 'XC_STUDIO_HOVER', element: null });
  }

  function finishInlineTextEdit(commit) {
    var el = inlineEditingEl;
    if (!el) return;
    inlineEditingEl = null;
    if (inlineBlurHandler) {
      el.removeEventListener('blur', inlineBlurHandler, true);
      inlineBlurHandler = null;
    }
    if (inlineKeyHandler) {
      el.removeEventListener('keydown', inlineKeyHandler, true);
      inlineKeyHandler = null;
    }
    if (inlineOrigContentEditable === null) {
      el.removeAttribute('contenteditable');
    } else {
      el.setAttribute('contenteditable', inlineOrigContentEditable);
    }
    el.removeAttribute('data-xc-inline-editing');
    el.style.outline = '';
    var nextText = commit ? readPrimaryElementText(el) : inlineOrigText;
    if (!commit) {
      applyLiveElementText(el, inlineOrigText);
    }
    scheduleLayoutSync();
    if (commit && nextText !== inlineOrigText) {
      var ctx = extractSelectedContext(el);
      postToHost({
        type: 'XC_STUDIO_INLINE_TEXT_COMMIT',
        xcNodeId: ctx.xcNodeId,
        selector: ctx.selector,
        text: nextText
      });
      postToHost({
        type: 'XC_STUDIO_SELECT',
        element: ctx
      });
    }
  }

  function onDocumentDblClickCapture(e) {
    if (mode !== 'inspect') return;
    var raw = e.target;
    if (isInternalNode(raw)) return;
    var picked = resolvePickableTarget(raw);
    if (!picked) return;
    if (picked.children && picked.children.length > 0) return;
    var nonTextRe = /^(html|head|body|script|style|link|meta|svg|path|circle|rect|line|polygon|polyline|video|audio|canvas|iframe|hr|br|input|textarea|select|option|img|source|embed|object)$/i;
    if (nonTextRe.test(picked.tagName)) return;

    e.preventDefault();
    e.stopPropagation();

    if (inlineEditingEl && inlineEditingEl !== picked) {
      finishInlineTextEdit(true);
    }
    selectedEl = picked;
    hoveredEl = null;
    syncOverlayBoxes();

    inlineEditingEl = picked;
    inlineOrigText = readPrimaryElementText(picked);
    inlineOrigContentEditable = picked.getAttribute('contenteditable');
    picked.setAttribute('contenteditable', 'true');
    picked.setAttribute('data-xc-inline-editing', 'true');
    picked.style.outline = '2px solid #38bdf8';

    inlineBlurHandler = function () {
      finishInlineTextEdit(true);
    };
    inlineKeyHandler = function (ke) {
      if (ke.key === 'Escape') {
        ke.preventDefault();
        ke.stopPropagation();
        finishInlineTextEdit(false);
      } else if (ke.key === 'Enter' && !ke.shiftKey) {
        ke.preventDefault();
        ke.stopPropagation();
        finishInlineTextEdit(true);
      }
    };
    picked.addEventListener('blur', inlineBlurHandler, true);
    picked.addEventListener('keydown', inlineKeyHandler, true);
    try {
      picked.focus();
      if (window.getSelection && document.createRange) {
        var range = document.createRange();
        range.selectNodeContents(picked);
        var sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    } catch (_focusErr) {
      // 忽略焦点选中异常
    }
  }

  function onDocumentClickCapture(e) {
    if (isProbingClickBypass) {
      var bypassTarget = e.target;
      if (bypassTarget && bypassTarget.closest && bypassTarget.closest('a[href]')) {
        e.preventDefault();
      }
      return;
    }
    if (inlineEditingEl && (e.target === inlineEditingEl || (inlineEditingEl.contains && inlineEditingEl.contains(e.target)))) {
      return;
    }
    if (inlineEditingEl) {
      finishInlineTextEdit(true);
    }
    if (mode !== 'inspect') return;
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    var raw = e.target;
    if (isInternalNode(raw)) return;
    var picked = resolvePickableTarget(raw);
    if (!picked) return;

    // 拾取模式屏蔽链接跳转与按钮默认提交，防止误离开预览画布
    e.preventDefault();
    e.stopPropagation();
    pendingHighlight = null;
    selectedEl = picked;
    hoveredEl = null;
    syncOverlayBoxes();
    postToHost({
      type: 'XC_STUDIO_SELECT',
      element: extractSelectedContext(picked)
    });
  }

  function onDocumentSubmitCapture(e) {
    if (isProbingClickBypass) {
      e.preventDefault();
      return;
    }
    if (mode === 'inspect') {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function findTargetElement(xcNodeId, selector) {
    if (xcNodeId && xcNodeId.indexOf('path:') !== 0) {
      try {
        var byNode = document.querySelector('[data-xc-node="' + safeCssEscape(xcNodeId) + '"]');
        if (byNode) return byNode;
      } catch (_err) {
        // 忽略无效选择器
      }
    }
    if (selector) {
      try {
        var bySel = document.querySelector(selector);
        if (bySel) return bySel;
      } catch (_err2) {
        // 忽略无效选择器
      }
    }
    return null;
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.token !== TOKEN) return;

    if (data.type === 'XC_STUDIO_SET_MODE') {
      if (inlineEditingEl) finishInlineTextEdit(true);
      mode = data.mode === 'preview' ? 'preview' : 'inspect';
      if (mode === 'preview') {
        hoveredEl = null;
      }
      syncOverlayBoxes();
      return;
    }

    if (data.type === 'XC_STUDIO_APPLY_OVERRIDES') {
      var styleEl = getOrCreateStyleEl('xc-studio-overrides');
      styleEl.textContent = typeof data.cssText === 'string' ? data.cssText : '';
      clearDragPreviewStyle();
      scheduleLayoutSync();
      return;
    }

    if (data.type === 'XC_STUDIO_SYNC_THEME') {
      var theme = typeof data.theme === 'string' ? data.theme : 'dark';
      if (document.documentElement) {
        document.documentElement.setAttribute('data-xc-host-theme', theme);
      }
      overlay.setAttribute('data-host-theme', theme);
      return;
    }

    if (data.type === 'XC_STUDIO_HIGHLIGHT_NODE') {
      var target = findTargetElement(data.xcNodeId, data.selector);
      if (target) {
        pendingHighlight = null;
        selectedEl = target;
        syncOverlayBoxes();
        if (data.refreshContext) {
          postToHost({
            type: 'XC_STUDIO_SELECT',
            element: extractSelectedContext(target)
          });
        }
      } else if (!data.xcNodeId && !data.selector) {
        pendingHighlight = null;
        selectedEl = null;
        syncOverlayBoxes();
      } else {
        // Vue SFC 等异步模块挂载可能略晚于经典探针脚本，延迟重试一次定位
        pendingHighlight = {
          xcNodeId: data.xcNodeId,
          selector: data.selector,
          refreshContext: Boolean(data.refreshContext)
        };
        if (highlightRetryTimer) window.clearTimeout(highlightRetryTimer);
        highlightRetryTimer = window.setTimeout(function () {
          highlightRetryTimer = 0;
          if (!pendingHighlight) return;
          var retryTarget = findTargetElement(pendingHighlight.xcNodeId, pendingHighlight.selector);
          if (retryTarget) {
            var shouldRefresh = pendingHighlight.refreshContext;
            pendingHighlight = null;
            selectedEl = retryTarget;
            syncOverlayBoxes();
            if (shouldRefresh) {
              postToHost({
                type: 'XC_STUDIO_SELECT',
                element: extractSelectedContext(retryTarget)
              });
            }
          }
        }, 120);
      }
      return;
    }

    if (data.type === 'XC_STUDIO_ACTIVATE_SCENE') {
      applySceneActivation(data.scene || null);
      return;
    }

    if (data.type === 'XC_STUDIO_RESCAN_SCENES') {
      scanDocumentScenes();
      return;
    }

    if (data.type === 'XC_STUDIO_UPDATE_TEXT') {
      var textTarget = findTargetElement(data.xcNodeId, data.selector);
      if (textTarget) {
        applyLiveElementText(textTarget, typeof data.text === 'string' ? data.text : '');
        selectedEl = textTarget;
        scheduleLayoutSync();
      }
      return;
    }

    if (data.type === 'XC_STUDIO_PROBE_ELEMENT_API') {
      var probeTarget = findTargetElement(data.xcNodeId, data.selector);
      if (!probeTarget) {
        postToHost({
          type: 'XC_STUDIO_PROBE_DONE',
          xcNodeId: data.xcNodeId,
          selector: data.selector,
          tracedCount: 0
        });
        return;
      }
      var probeCtx = extractSelectedContext(probeTarget);
      window.__XC_STUDIO_ACTIVE_PROBE__ = {
        xcNodeId: probeCtx.xcNodeId,
        selector: probeCtx.selector,
        elementLabel: probeCtx.textPreview || probeCtx.selector,
        trigger: 'probe',
        expiresAt: Date.now() + 900
      };
      isProbingClickBypass = true;
      try {
        probeTarget.click();
      } catch (_probeClickErr) {
        // 忽略探针触发点击异常
      } finally {
        isProbingClickBypass = false;
      }
      if (probeResetTimer) window.clearTimeout(probeResetTimer);
      probeResetTimer = window.setTimeout(function () {
        probeResetTimer = 0;
        window.__XC_STUDIO_ACTIVE_PROBE__ = null;
        scheduleLayoutSync();
        postToHost({
          type: 'XC_STUDIO_PROBE_DONE',
          xcNodeId: probeCtx.xcNodeId,
          selector: probeCtx.selector
        });
      }, 420);
    }
  });

  window.addEventListener('error', function (evt) {
    var msg = evt && evt.message ? String(evt.message) : '页面脚本运行异常';
    postToHost({
      type: 'XC_STUDIO_ERROR',
      message: msg,
      source: evt && evt.filename ? String(evt.filename) : '',
      lineno: evt && typeof evt.lineno === 'number' ? evt.lineno : 0,
      colno: evt && typeof evt.colno === 'number' ? evt.colno : 0
    });
  });

  window.addEventListener('unhandledrejection', function (evt) {
    var reason = evt ? evt.reason : null;
    var msg = reason && reason.message ? String(reason.message) : String(reason || '未捕获的异步 Promise 异常');
    postToHost({
      type: 'XC_STUDIO_ERROR',
      message: msg
    });
  });

  document.addEventListener('mousemove', onDocumentMouseMove, { capture: true, passive: true });
  document.addEventListener('mouseleave', onDocumentMouseLeave, true);
  document.addEventListener('click', onDocumentClickCapture, true);
  document.addEventListener('dblclick', onDocumentDblClickCapture, true);
  document.addEventListener('submit', onDocumentSubmitCapture, true);
  window.addEventListener('scroll', scheduleLayoutSync, { capture: true, passive: true });
  window.addEventListener('resize', scheduleLayoutSync, { passive: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      mountOverlay();
      scheduleLayoutSync();
      scanDocumentScenes();
    });
  } else {
    setTimeout(scanDocumentScenes, 40);
  }

  postToHost({
    type: 'XC_STUDIO_READY',
    title: document.title || '',
    hasBody: Boolean(document.body)
  });
})();`

  return `<script data-xc-studio-internal="true">\n${scriptBody}\n</` + `script>`
}
