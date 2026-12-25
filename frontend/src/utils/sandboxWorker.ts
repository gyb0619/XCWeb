/**
 * 自定义 JS 工具 Web Worker 隔离执行沙箱：
 * 1. 在独立 Worker 线程运行用户脚本，天然隔离宿主机 DOM、localStorage、sessionStorage 与 cookie；
 * 2. 显式遮蔽网络与存储全局对象（fetch / XMLHttpRequest / WebSocket / importScripts / indexedDB 等）；
 * 3. 配备硬超时强杀与 Blob URL 回收，防范死循环阻塞或内存泄漏；禁止回退到主线程 new Function。
 */

export interface SandboxWorkerResult {
  output: unknown
  durationMs: number
}

const SHADOWED_GLOBALS = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'BroadcastChannel',
  'navigator',
  'self',
  'globalThis',
] as const

export function buildIsolatedToolWorkerScript(handlerCode: string): string {
  const serializedCode = JSON.stringify(String(handlerCode ?? ''))
  const shadowedArgs = SHADOWED_GLOBALS.join(', ')
  const undefinedList = SHADOWED_GLOBALS.map(() => 'undefined').join(', ')

  return `(function () {
  var post = self.postMessage.bind(self);
  var userCode = ${serializedCode};
  self.onmessage = function (evt) {
    var payload = evt && evt.data ? evt.data : {};
    var args = payload && typeof payload.args === 'object' && payload.args !== null ? payload.args : {};
    try {
      var runner = new Function('args', ${SHADOWED_GLOBALS.map((g) => `'${g}'`).join(', ')}, '"use strict";\\n' + userCode);
      var result = runner.call(undefined, args, ${undefinedList});
      Promise.resolve(result).then(
        function (resolved) {
          post({ ok: true, output: resolved === undefined ? null : resolved });
        },
        function (err) {
          var msg = err && err.message ? String(err.message) : String(err || '工具执行异常');
          post({ ok: false, error: msg });
        }
      );
    } catch (err) {
      var message = err && err.message ? String(err.message) : String(err || '工具语法或运行错误');
      post({ ok: false, error: message });
    }
  };
  void (${JSON.stringify(shadowedArgs)});
})();`
}

export function executeCustomToolInWorker(
  handlerCode: string,
  args: Record<string, unknown>,
  timeoutMs = 2000,
): Promise<SandboxWorkerResult> {
  if (
    typeof Worker === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.reject(
      new Error('当前运行环境不支持 Web Worker 隔离沙箱，已拒绝在宿主机主线程执行脚本'),
    )
  }

  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const scriptText = buildIsolatedToolWorkerScript(handlerCode)
  const blob = new Blob([scriptText], { type: 'application/javascript' })
  const blobUrl = URL.createObjectURL(blob)
  const worker = new Worker(blobUrl, { type: 'classic' })

  // 保证传给 Worker 的参数为纯可克隆数据，防止携带不可序列化引用
  let safeArgs: Record<string, unknown> = {}
  try {
    safeArgs = JSON.parse(JSON.stringify(args ?? {})) as Record<string, unknown>
  } catch {
    worker.terminate()
    URL.revokeObjectURL(blobUrl)
    return Promise.reject(new Error('工具入参无法序列化为安全 JSON'))
  }

  return new Promise<SandboxWorkerResult>((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      window.clearTimeout(timerId)
      try {
        worker.terminate()
      } catch {
        // 忽略已终止状态
      }
      URL.revokeObjectURL(blobUrl)
    }

    const timerId = window.setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`工具执行超时（超过 ${timeoutMs}ms），已在隔离沙箱中强制终止`))
    }, Math.max(200, timeoutMs))

    worker.onmessage = (evt: MessageEvent<{ ok?: boolean; output?: unknown; error?: string }>) => {
      if (settled) return
      settled = true
      const elapsed = Math.max(
        1,
        Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime),
      )
      cleanup()
      const data = evt.data || {}
      if (data.ok) {
        resolve({ output: data.output, durationMs: elapsed })
      } else {
        reject(new Error(data.error || '隔离沙箱执行失败'))
      }
    }

    worker.onerror = (err: ErrorEvent) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(err?.message || '隔离沙箱运行时异常'))
    }

    worker.postMessage({ args: safeArgs })
  })
}
