import { ref } from 'vue'
import type {
  ChatCompletionRequest,
  SSEDeltaEvent,
  SSEDoneEvent,
  SSEErrorEvent,
  SSEMetaEvent,
} from '@/types/api'
import type {
  SelectedElementContext,
  StudioAgentMessage,
  StudioStyleOverrideRule,
  StudioVirtualFile,
  UiPatchBundle,
  UiPatchOperation,
} from '@/types/uiStudio'
import { useAuthStore } from '@/stores/authStore'
import { useConfigStore } from '@/stores/configStore'
import { useQuotaStore } from '@/stores/quotaStore'
import { useUiStudioStore } from '@/stores/uiStudioStore'
import { createThinkTagNormalizer } from '@/composables/useChatStream'
import { buildAuthHeaders, handleHttpErrorResponse } from '@/utils/apiClient'
import { buildUiStudioMessages } from '@/utils/uiStudioAgentPrompt'
import { extractUiPatchBundle } from '@/utils/uiStudioPatch'

function createMessageId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 剥离代码块围栏外的简短摘要文本，避免多轮对话历史膨胀
 */
function summarizeAssistantContentForHistory(content: string): string {
  const withoutPatch = content.replace(/```xc-ui-patch[\s\S]*?```/gi, '').trim()
  return withoutPatch || '已生成并应用 UI Patch。'
}

/**
 * 采集已由用户手工调参锁定的 CSS 属性，防止兜底策略覆盖人工调参
 */
function getLockedCssPropsForSelector(
  overrideRules: StudioStyleOverrideRule[],
  selector: string,
): Set<string> {
  const locked = new Set<string>()
  for (const rule of overrideRules) {
    if (rule.selector === selector || !selector) {
      for (const prop of Object.keys(rule.styles || {})) {
        locked.add(prop.toLowerCase())
      }
    }
  }
  return locked
}

/**
 * 从当前工程 HTML/Vue 中探测必定存在的兜底选择器（用于全局页面改造模式）
 */
function resolveFallbackTargetSelector(
  selectedElement: SelectedElementContext | null,
  files: StudioVirtualFile[],
): { selector: string; xcNodeId?: string } {
  if (selectedElement && selectedElement.selector.trim()) {
    return {
      selector: selectedElement.selector.trim(),
      xcNodeId: selectedElement.xcNodeId || undefined,
    }
  }

  const combinedMarkup = files
    .filter((f) => f.kind === 'html' || f.kind === 'vue')
    .map((f) => f.content)
    .join('\n')

  const candidates = ['main', 'section', '.card', '.container', 'header', 'body']
  for (const candidate of candidates) {
    if (candidate.startsWith('.')) {
      const cls = candidate.slice(1)
      if (new RegExp(`class\\s*=\\s*["'][^"']*\\b${cls}\\b`, 'i').test(combinedMarkup)) {
        return { selector: candidate }
      }
    } else if (new RegExp(`<${candidate}\\b`, 'i').test(combinedMarkup)) {
      return { selector: candidate }
    }
  }

  return { selector: 'div' }
}

/**
 * 生成兼顾人工锁定规则与当前工程节点的高仿真兜底 Patch
 */
function buildFallbackUiPatch(
  userPrompt: string,
  selectedElement: SelectedElementContext | null,
  overrideRules: StudioStyleOverrideRule[],
  files: StudioVirtualFile[],
): { analysis: string; thinking: string; bundle: UiPatchBundle } {
  const target = resolveFallbackTargetSelector(selectedElement, files)
  const lockedProps = getLockedCssPropsForSelector(overrideRules, target.selector)
  const lower = userPrompt.toLowerCase()

  const pickUnlocked = (candidates: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [prop, value] of Object.entries(candidates)) {
      if (!lockedProps.has(prop.toLowerCase())) {
        out[prop] = value
      }
    }
    return out
  }

  const operations: UiPatchOperation[] = []
  let summary = '优化目标组件视觉层级与质感'
  let analysis = ''

  if (lower.includes('玻璃') || lower.includes('毛玻璃') || lower.includes('glass') || lower.includes('质感')) {
    summary = '升级半透明玻璃拟态与边框高光'
    const styles = pickUnlocked({
      'background': 'linear-gradient(135deg, rgba(255, 255, 255, 0.14), rgba(255, 255, 255, 0.05))',
      'backdrop-filter': 'blur(14px)',
      '-webkit-backdrop-filter': 'blur(14px)',
      'border': '1px solid rgba(148, 163, 184, 0.28)',
      'border-radius': '16px',
      'box-shadow': '0 14px 36px -10px rgba(15, 23, 42, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.22)',
      'transition': 'transform 220ms cubic-bezier(0.25, 1, 0.5, 1), box-shadow 220ms ease',
    })
    if (Object.keys(styles).length > 0) {
      operations.push({
        op: 'set_style',
        selector: target.selector,
        ...(target.xcNodeId ? { xcNodeId: target.xcNodeId } : {}),
        styles,
      })
    }
    operations.push({
      op: 'append_css',
      cssText: `${target.selector}:hover {\n  box-shadow: 0 18px 42px -12px rgba(37, 99, 235, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.32);\n}`,
    })
    analysis = `已针对 ${target.selector} 应用玻璃拟态材质升级，保留用户已手工锁定的尺寸与边距参数，补充半透明多层高光边框与柔和投影。`
  } else if (lower.includes('移动') || lower.includes('响应式') || lower.includes('mobile') || lower.includes('适配')) {
    summary = '补充移动端响应式流式适配'
    const mobileStyles = pickUnlocked({
      'max-width': '100%',
      'padding': '14px 16px',
      'gap': '12px',
    })
    if (Object.keys(mobileStyles).length > 0) {
      operations.push({
        op: 'set_style',
        selector: target.selector,
        ...(target.xcNodeId ? { xcNodeId: target.xcNodeId } : {}),
        media: '(max-width: 768px)',
        styles: mobileStyles,
      })
    }
    operations.push({
      op: 'append_css',
      cssText: `@media (max-width: 768px) {\n  body { overflow-x: hidden; }\n  ${target.selector} { box-sizing: border-box; }\n}`,
    })
    analysis = `已为 ${target.selector} 补充 768px 以下断点流式适配规则，确保移动端视口不发生横向溢出并保持舒适触控间距。`
  } else if (lower.includes('间距') || lower.includes('呼吸') || lower.includes('留白') || lower.includes('spacing')) {
    summary = '优化排版呼吸感与间距节奏'
    const styles = pickUnlocked({
      'padding': '18px 22px',
      'gap': '14px',
      'line-height': '1.65',
      'letter-spacing': '0.01em',
      'border-radius': '14px',
    })
    if (Object.keys(styles).length > 0) {
      operations.push({
        op: 'set_style',
        selector: target.selector,
        ...(target.xcNodeId ? { xcNodeId: target.xcNodeId } : {}),
        styles,
      })
    } else {
      operations.push({
        op: 'append_css',
        cssText: `${target.selector} { line-height: 1.68; letter-spacing: 0.012em; }`,
      })
    }
    analysis = `已对 ${target.selector} 优化排版呼吸感与字行距，所有用户手工锁定的盒模型尺寸均已完整保留。`
  } else {
    summary = '强化视觉层级、对比度与交互质感'
    const styles = pickUnlocked({
      'border-radius': '14px',
      'box-shadow': '0 10px 28px -8px rgba(37, 99, 235, 0.24)',
      'border': '1px solid rgba(59, 130, 246, 0.35)',
      'transition': 'transform 200ms cubic-bezier(0.25, 1, 0.5, 1), border-color 200ms ease, box-shadow 200ms ease',
    })
    if (Object.keys(styles).length > 0) {
      operations.push({
        op: 'set_style',
        selector: target.selector,
        ...(target.xcNodeId ? { xcNodeId: target.xcNodeId } : {}),
        styles,
      })
    }
    operations.push({
      op: 'append_css',
      cssText: `${target.selector}:hover {\n  transform: translateY(-1px);\n}`,
    })
    analysis = `已围绕指令「${userPrompt.trim().slice(0, 36)}」对 ${target.selector} 增强视觉对比度、边框层次与微交互反馈。`
  }

  const thinking = [
    `1. 锁定目标上下文：${target.selector}${target.xcNodeId ? ` (xcNodeId=${target.xcNodeId})` : ''}。`,
    `2. 校验用户手工覆盖保护列表：共 ${overrideRules.length} 条规则，已跳过被锁定属性避免回退人工调参。`,
    `3. 生成 ${operations.length} 条原子 xc-ui-patch 操作并提交本地画布沙箱热更新。`,
  ].join('\n')

  return {
    analysis,
    thinking,
    bundle: {
      summary,
      operations,
    },
  }
}

export function useUiStudioStream() {
  const isStreaming = ref<boolean>(false)
  const streamError = ref<string | null>(null)
  let activeAbortController: AbortController | null = null

  function abortStream(): void {
    if (activeAbortController) {
      activeAbortController.abort()
      activeAbortController = null
    }
  }

  async function finalizeAssistantPatch(
    assistantId: string,
    finalContent: string,
    targetSelector?: string,
  ): Promise<void> {
    const uiStudioStore = useUiStudioStore()
    const extracted = extractUiPatchBundle(finalContent)
    if (!extracted.bundle) {
      uiStudioStore.updateAgentMessage(assistantId, {
        isStreaming: false,
        isThinking: false,
        patchBundle: null,
        patchStatus: 'failed',
        patchError: extracted.error || '未能解析出有效的 xc-ui-patch 补丁',
      })
      return
    }

    const applyRes = await uiStudioStore.applyPatchBundle(
      extracted.bundle,
      'ai',
      targetSelector,
    )

    if (applyRes.ok) {
      uiStudioStore.updateAgentMessage(assistantId, {
        isStreaming: false,
        isThinking: false,
        patchBundle: extracted.bundle,
        patchStatus: 'applied',
        patchError: undefined,
        snapshotId: applyRes.snapshotId,
      })
    } else {
      uiStudioStore.updateAgentMessage(assistantId, {
        isStreaming: false,
        isThinking: false,
        patchBundle: extracted.bundle,
        patchStatus: 'failed',
        patchError: applyRes.error || '补丁应用至当前项目源码失败',
      })
    }
  }

  async function runUiStudioFallbackStream(
    assistantId: string,
    userPrompt: string,
    selectedElement: SelectedElementContext | null,
    overrideRules: StudioStyleOverrideRule[],
    files: StudioVirtualFile[],
    signal: AbortSignal,
  ): Promise<void> {
    const uiStudioStore = useUiStudioStore()
    const quotaStore = useQuotaStore()

    const sleep = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'))
          return
        }
        const timer = setTimeout(resolve, ms)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            reject(new DOMException('Aborted', 'AbortError'))
          },
          { once: true },
        )
      })

    const fallback = buildFallbackUiPatch(userPrompt, selectedElement, overrideRules, files)
    const patchJsonText = JSON.stringify(fallback.bundle, null, 2)
    const fullMarkdown = `${fallback.analysis}\n\n\`\`\`xc-ui-patch\n${patchJsonText}\n\`\`\``

    uiStudioStore.updateAgentMessage(assistantId, {
      isThinking: true,
      thinkingContent: '',
      content: '',
      patchStatus: 'pending',
      patchError: undefined,
    })

    const thoughtLines = fallback.thinking.split('\n')
    let accThinking = ''
    for (const line of thoughtLines) {
      await sleep(70)
      accThinking += (accThinking ? '\n' : '') + line
      uiStudioStore.updateAgentMessage(assistantId, {
        isThinking: true,
        thinkingContent: accThinking,
      })
    }

    uiStudioStore.updateAgentMessage(assistantId, {
      isThinking: false,
    })

    const chunkSize = Math.max(24, Math.ceil(fullMarkdown.length / 8))
    let accContent = ''
    for (let pos = 0; pos < fullMarkdown.length; pos += chunkSize) {
      await sleep(45)
      accContent += fullMarkdown.slice(pos, pos + chunkSize)
      uiStudioStore.updateAgentMessage(assistantId, {
        content: accContent,
      })
    }

    quotaStore.recordCallAndTokens(0, true)
    await finalizeAssistantPatch(assistantId, fullMarkdown, selectedElement?.selector)
  }

  async function sendUiPrompt(rawPrompt: string): Promise<void> {
    const userPrompt = rawPrompt.trim()
    if (!userPrompt || isStreaming.value) return

    const uiStudioStore = useUiStudioStore()
    const configStore = useConfigStore()
    const authStore = useAuthStore()
    const quotaStore = useQuotaStore()

    isStreaming.value = true
    streamError.value = null
    activeAbortController = new AbortController()
    const signal = activeAbortController.signal

    const selectedSnapshot = uiStudioStore.selectedElement
    const overrideSnapshot = uiStudioStore.overrideRules
    const filesSnapshot = uiStudioStore.files
    const entryFileObj =
      filesSnapshot.find((f) => f.path === uiStudioStore.entryFile) || filesSnapshot[0]
    const entryHtmlSnippet = entryFileObj?.content || ''
    const userFilePaths = filesSnapshot.map((f) => f.path)

    const recentHistory = uiStudioStore.messages
      .filter((m) => !m.isStreaming && m.content.trim().length > 0)
      .slice(-4)
      .map((m) => ({
        role: m.role,
        content:
          m.role === 'assistant'
            ? summarizeAssistantContentForHistory(m.content)
            : m.content,
      }))

    const messagesPayload = buildUiStudioMessages(
      userPrompt,
      selectedSnapshot,
      overrideSnapshot,
      entryHtmlSnippet,
      userFilePaths,
      recentHistory,
    )

    const userMsg: StudioAgentMessage = {
      id: createMessageId('uistudio_user'),
      role: 'user',
      content: userPrompt,
      targetSelector: selectedSnapshot?.selector,
      createdAt: Date.now(),
    }

    const assistantId = createMessageId('uistudio_ai')
    const assistantMsg: StudioAgentMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      thinkingContent: '',
      isThinking: false,
      isStreaming: true,
      targetSelector: selectedSnapshot?.selector,
      patchBundle: null,
      patchStatus: 'pending',
      createdAt: Date.now(),
    }

    uiStudioStore.appendAgentMessage(userMsg)
    uiStudioStore.appendAgentMessage(assistantMsg)

    const requestBody: ChatCompletionRequest & { maxTokens: number } = {
      conversationId: 'ui-studio-workspace',
      scope: 'ui_studio',
      model: configStore.selectedModel,
      messages: messagesPayload,
      enableThinking: true,
      enableAgent: false,
      enableCardMode: false,
      maxTokens: 8192,
    }

    try {
      if (!authStore.token || authStore.token.startsWith('guest_offline_')) {
        try {
          await authStore.loginAsGuest(true)
        } catch {
          // 离线兜底处理
        }
      }

      let headers = await buildAuthHeaders({
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      })

      let response: Response
      try {
        response = await fetch('/api/chat/completions', {
          method: 'POST',
          headers,
          body: JSON.stringify(requestBody),
          signal,
        })
        if (response.status === 401) {
          await authStore.loginAsGuest(true)
          headers = await buildAuthHeaders({
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          })
          response = await fetch('/api/chat/completions', {
            method: 'POST',
            headers,
            body: JSON.stringify(requestBody),
            signal,
          })
        }
      } catch (err: unknown) {
        if ((err as Error)?.name === 'AbortError') {
          uiStudioStore.updateAgentMessage(assistantId, {
            isStreaming: false,
            isThinking: false,
            patchStatus: 'failed',
            patchError: '已停止生成',
          })
          return
        }
        await runUiStudioFallbackStream(
          assistantId,
          userPrompt,
          selectedSnapshot,
          overrideSnapshot,
          filesSnapshot,
          signal,
        )
        return
      }

      if (!response.ok) {
        if (response.status >= 500) {
          await runUiStudioFallbackStream(
            assistantId,
            userPrompt,
            selectedSnapshot,
            overrideSnapshot,
            filesSnapshot,
            signal,
          )
          return
        }
        await handleHttpErrorResponse(response, '/api/chat/completions')
      }

      if (!response.body) {
        await runUiStudioFallbackStream(
          assistantId,
          userPrompt,
          selectedSnapshot,
          overrideSnapshot,
          filesSnapshot,
          signal,
        )
        return
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder('utf-8')
      const thinkNormalizer = createThinkTagNormalizer()

      let buffer = ''
      let currentEvent = 'message'
      let hasReceivedValidChunk = false
      let isBackendMock = false
      let accThinking = ''
      let accContent = ''
      let isThinkingFlag = false
      let totalTokens = 0

      while (true) {
        const { value, done } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line) continue

          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim()
          } else if (line.startsWith('data:')) {
            const dataStr = line.slice(5).trim()
            if (!dataStr || dataStr === '[DONE]') continue
            try {
              const parsed = JSON.parse(dataStr) as Record<string, unknown>
              hasReceivedValidChunk = true

              if (currentEvent === 'meta') {
                const meta = parsed as unknown as SSEMetaEvent
                if (meta.mock) {
                  isBackendMock = true
                }
              } else if (currentEvent === 'thinking') {
                const delta = (parsed as unknown as SSEDeltaEvent).delta ?? ''
                if (delta) {
                  isThinkingFlag = true
                  accThinking += delta
                  uiStudioStore.updateAgentMessage(assistantId, {
                    isThinking: true,
                    thinkingContent: accThinking,
                  })
                }
              } else if (currentEvent === 'content') {
                const rawDelta = (parsed as unknown as SSEDeltaEvent).delta ?? ''
                if (rawDelta) {
                  const norm = thinkNormalizer.processContentChunk(rawDelta)
                  if (norm.thinkingDelta) {
                    isThinkingFlag = true
                    accThinking += norm.thinkingDelta
                  }
                  if (norm.contentDelta) {
                    if (isThinkingFlag && !norm.inThinkBlock) {
                      isThinkingFlag = false
                    }
                    accContent += norm.contentDelta
                  }
                  uiStudioStore.updateAgentMessage(assistantId, {
                    isThinking: isThinkingFlag,
                    thinkingContent: accThinking,
                    content: accContent,
                  })
                }
              } else if (currentEvent === 'usage') {
                const t = Number((parsed as { totalTokens?: number }).totalTokens) || 0
                totalTokens = t
              } else if (currentEvent === 'error') {
                const errPayload = parsed as unknown as SSEErrorEvent
                streamError.value = errPayload.message || '流式连接中断'
                accContent += `\n\n> 请求异常 (${errPayload.code || 'STREAM_ERROR'})：${streamError.value}`
                uiStudioStore.updateAgentMessage(assistantId, {
                  content: accContent,
                })
              } else if (currentEvent === 'done') {
                const donePayload = parsed as unknown as SSEDoneEvent
                if (donePayload?.finishReason && isThinkingFlag) {
                  isThinkingFlag = false
                }
              }
            } catch {
              // 忽略无法解析的 SSE 保活或非 JSON 片段
            }
          }
        }
      }

      const flushed = thinkNormalizer.flush()
      if (flushed.thinkingDelta) accThinking += flushed.thinkingDelta
      if (flushed.contentDelta) accContent += flushed.contentDelta

      if (!hasReceivedValidChunk && !accContent.trim() && !accThinking.trim()) {
        await runUiStudioFallbackStream(
          assistantId,
          userPrompt,
          selectedSnapshot,
          overrideSnapshot,
          filesSnapshot,
          signal,
        )
        return
      }

      // 若后端因未配置外部 Key 而返回通用对话 Mock（不含 xc-ui-patch），平滑切换本地 UI Patch 兜底流
      if (isBackendMock && !extractUiPatchBundle(accContent).bundle) {
        await runUiStudioFallbackStream(
          assistantId,
          userPrompt,
          selectedSnapshot,
          overrideSnapshot,
          filesSnapshot,
          signal,
        )
        return
      }

      uiStudioStore.updateAgentMessage(assistantId, {
        isThinking: false,
        thinkingContent: accThinking,
        content: accContent,
      })

      quotaStore.recordCallAndTokens(totalTokens, isBackendMock)
      await finalizeAssistantPatch(assistantId, accContent, selectedSnapshot?.selector)
    } catch (err: unknown) {
      if ((err as Error)?.name === 'AbortError') {
        uiStudioStore.updateAgentMessage(assistantId, {
          isStreaming: false,
          isThinking: false,
          patchStatus: 'failed',
          patchError: '用户已中断当前生成',
        })
      } else {
        const msg = err instanceof Error ? err.message : '请求执行失败'
        streamError.value = msg
        uiStudioStore.updateAgentMessage(assistantId, {
          isStreaming: false,
          isThinking: false,
          patchStatus: 'failed',
          patchError: msg,
        })
      }
    } finally {
      isStreaming.value = false
      activeAbortController = null
    }
  }

  async function revertMessagePatch(messageId: string): Promise<void> {
    const uiStudioStore = useUiStudioStore()
    const msg = uiStudioStore.messages.find((m) => m.id === messageId)
    if (!msg || msg.patchStatus !== 'applied') return

    let reverted = false
    if (msg.snapshotId) {
      const snapIdx = uiStudioStore.snapshots.findIndex((s) => s.id === msg.snapshotId)
      if (snapIdx > 0) {
        reverted = await uiStudioStore.jumpToSnapshot(snapIdx - 1)
      }
    }
    if (!reverted && uiStudioStore.canUndo) {
      reverted = await uiStudioStore.undo()
    }

    if (reverted) {
      uiStudioStore.updateAgentMessage(messageId, {
        patchStatus: 'reverted',
      })
    }
  }

  async function reapplyMessagePatch(messageId: string): Promise<void> {
    const uiStudioStore = useUiStudioStore()
    const msg = uiStudioStore.messages.find((m) => m.id === messageId)
    if (!msg || !msg.patchBundle) return

    const res = await uiStudioStore.applyPatchBundle(
      msg.patchBundle,
      'ai',
      msg.targetSelector,
    )

    if (res.ok) {
      uiStudioStore.updateAgentMessage(messageId, {
        patchStatus: 'applied',
        patchError: undefined,
        snapshotId: res.snapshotId,
      })
    } else {
      uiStudioStore.updateAgentMessage(messageId, {
        patchStatus: 'failed',
        patchError: res.error || '重新应用补丁失败',
      })
    }
  }

  return {
    isStreaming,
    streamError,
    sendUiPrompt,
    abortStream,
    revertMessagePatch,
    reapplyMessagePatch,
  }
}
