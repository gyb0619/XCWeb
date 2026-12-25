<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  AlertCircle,
  X,
} from 'lucide-vue-next'
import { useConfigStore } from '@/stores/configStore'
import { useUiStudioStore } from '@/stores/uiStudioStore'
import {
  createStudioMessageVerifier,
  type StudioBridgeInboundMessage,
  type StudioMessageVerifier,
} from '@/utils/uiStudioBridge'
import type { ViewportPreset } from '@/types/uiStudio'

const props = withDefaults(
  defineProps<{
    isResizing?: boolean
  }>(),
  {
    isResizing: false,
  },
)

const store = useUiStudioStore()
const configStore = useConfigStore()

const iframeRef = ref<HTMLIFrameElement | null>(null)
const isIframeReady = ref<boolean>(false)
const isIframeDragging = ref<boolean>(false)

let messageVerifier: StudioMessageVerifier = createStudioMessageVerifier(
  () => iframeRef.value?.contentWindow ?? null,
  store.bridgeToken,
)

let refreshContextTimer: ReturnType<typeof setTimeout> | null = null

const viewportWidthPx = computed<Record<ViewportPreset, number>>(() => ({
  desktop: 1280,
  tablet: 768,
  mobile: 375,
}))

const canvasFrameStyle = computed<Record<string, string>>(() => {
  const px = viewportWidthPx.value[store.viewportPreset] || 1280
  return {
    width: `min(100%, ${px}px)`,
    transition: 'width 280ms cubic-bezier(0.25, 1, 0.5, 1)',
  }
})

const activeErrorMessage = computed<string | null>(() => {
  return store.compileError || store.runtimeError || null
})

function postToIframe(message: Record<string, unknown>) {
  const win = iframeRef.value?.contentWindow
  if (!win) return
  try {
    // 剥离 Vue 响应式 Proxy，避免 window.postMessage 抛出 DataCloneError 静默丢消息
    const plainPayload = JSON.parse(
      JSON.stringify({
        ...message,
        token: store.bridgeToken,
      }),
    )
    win.postMessage(plainPayload, '*')
  } catch {
    // 忽略沙箱卸载瞬间的通信异常
  }
}

function syncAllStateToIframe() {
  if (!isIframeReady.value) return
  postToIframe({
    type: 'XC_STUDIO_SET_MODE',
    mode: store.interactionMode,
  })
  postToIframe({
    type: 'XC_STUDIO_SYNC_THEME',
    theme: configStore.theme,
  })
  postToIframe({
    type: 'XC_STUDIO_APPLY_OVERRIDES',
    cssText: store.overridesCssText,
  })
  if (store.activeScene && store.activeScene.subKind !== 'file') {
    postToIframe({
      type: 'XC_STUDIO_ACTIVATE_SCENE',
      scene: store.activeScene,
    })
  }
  if (store.selectedElement) {
    postToIframe({
      type: 'XC_STUDIO_HIGHLIGHT_NODE',
      xcNodeId: store.selectedElement.xcNodeId,
      selector: store.selectedElement.selector,
      refreshContext: true,
    })
  }
}

// 令牌变更时重建消息校验器
watch(
  () => store.bridgeToken,
  (nextToken) => {
    messageVerifier = createStudioMessageVerifier(
      () => iframeRef.value?.contentWindow ?? null,
      nextToken,
    )
    isIframeReady.value = false
  },
)

// srcdoc 重建前同步重置 pinnedOrigin，配合 iframe :key remount 确保隔离握手与合成层全新绘制
watch(
  () => [store.srcdocRevision, store.compiledSrcdoc],
  () => {
    isIframeReady.value = false
    messageVerifier.reset()
  },
  { flush: 'sync' },
)

function handleIframeLoad() {
  // 某些受限 webview 重建 srcdoc 后可能晚一拍同步状态，确保主题与覆层能被安全补推
  if (isIframeReady.value) {
    syncAllStateToIframe()
  }
}

watch(
  () => store.interactionMode,
  (mode) => {
    postToIframe({
      type: 'XC_STUDIO_SET_MODE',
      mode,
    })
  },
)

watch(
  () => store.overridesCssText,
  (cssText) => {
    postToIframe({
      type: 'XC_STUDIO_APPLY_OVERRIDES',
      cssText,
    })
    if (refreshContextTimer) {
      clearTimeout(refreshContextTimer)
      refreshContextTimer = null
    }
    if (store.selectedElement && !isIframeDragging.value && isIframeReady.value) {
      refreshContextTimer = setTimeout(() => {
        refreshContextTimer = null
        if (!store.selectedElement || isIframeDragging.value) return
        postToIframe({
          type: 'XC_STUDIO_HIGHLIGHT_NODE',
          xcNodeId: store.selectedElement.xcNodeId,
          selector: store.selectedElement.selector,
          refreshContext: true,
        })
      }, 60)
    }
  },
)

watch(
  () => store.activeScene,
  (scene) => {
    if (!isIframeReady.value) return
    postToIframe({
      type: 'XC_STUDIO_ACTIVATE_SCENE',
      scene: scene && scene.subKind !== 'file' ? scene : null,
    })
  },
)

watch(
  () => configStore.theme,
  (theme) => {
    store.setHostTheme(theme !== 'light')
    postToIframe({
      type: 'XC_STUDIO_SYNC_THEME',
      theme,
    })
  },
  { immediate: true },
)

watch(
  () => store.liveTextDraftSignal,
  (sig) => {
    if (!sig || !isIframeReady.value) return
    postToIframe({
      type: 'XC_STUDIO_UPDATE_TEXT',
      selector: sig.selector,
      xcNodeId: sig.xcNodeId,
      text: sig.text,
    })
  },
)

watch(
  () => store.probeApiSignal,
  (sig) => {
    if (!sig) return
    if (!isIframeReady.value) {
      store.finishProbeElementApi()
      return
    }
    postToIframe({
      type: 'XC_STUDIO_PROBE_ELEMENT_API',
      selector: sig.selector,
      xcNodeId: sig.xcNodeId,
    })
  },
)

function handleIframeMessage(event: MessageEvent) {
  if (!messageVerifier(event)) return
  const payload = event.data as StudioBridgeInboundMessage | null
  if (!payload || typeof payload !== 'object') return

  switch (payload.type) {
    case 'XC_STUDIO_READY': {
      isIframeReady.value = true
      syncAllStateToIframe()
      break
    }
    case 'XC_STUDIO_HOVER': {
      store.setHoveredSelector(payload.element?.selector || '')
      break
    }
    case 'XC_STUDIO_SELECT': {
      store.setSelectedElement(payload.element)
      store.setRuntimeError(null)
      break
    }
    case 'XC_STUDIO_BOX_DRAG_UPDATE': {
      isIframeDragging.value = !payload.commit
      store.applyManualStyleChange({
        selector: payload.selector,
        xcNodeId: payload.xcNodeId,
        styles: payload.styles,
        recordSnapshot: payload.commit,
        summary: payload.commit ? `画布拖拽调整 ${payload.prop}：${payload.selector}` : undefined,
      })
      if (payload.commit && payload.element) {
        store.setSelectedElement(payload.element)
      }
      break
    }
    case 'XC_STUDIO_ERROR': {
      store.setRuntimeError(payload.message || '预览页面运行时脚本异常')
      break
    }
    case 'XC_STUDIO_SCENES': {
      store.setDiscoveredScenes(Array.isArray(payload.scenes) ? payload.scenes : [])
      break
    }
    case 'XC_STUDIO_MOCK_NOTICE': {
      const m = payload.method || 'GET'
      const u = payload.url || '/api'
      store.setMockApiNotice(`已拦截无后端请求 (${m} ${u}) 并启用离线模拟`)
      break
    }
    case 'XC_STUDIO_SCENE_ACTIVATED': {
      break
    }
    case 'XC_STUDIO_API_TRACE': {
      store.recordRuntimeApiTrace({
        method: payload.method,
        url: payload.url,
        trigger: payload.trigger,
        xcNodeId: payload.xcNodeId,
        selector: payload.selector,
        elementLabel: payload.elementLabel,
      })
      break
    }
    case 'XC_STUDIO_PROBE_DONE': {
      store.finishProbeElementApi()
      break
    }
    case 'XC_STUDIO_INLINE_TEXT_COMMIT': {
      void store.applyManualTextChange({
        selector: payload.selector || '',
        xcNodeId: payload.xcNodeId,
        text: payload.text,
        summary: `画布双击修改文字：${payload.selector || ''}`,
      })
      break
    }
  }
}

onMounted(() => {
  window.addEventListener('message', handleIframeMessage)
})

onUnmounted(() => {
  window.removeEventListener('message', handleIframeMessage)
  if (refreshContextTimer) {
    clearTimeout(refreshContextTimer)
    refreshContextTimer = null
  }
})
</script>

<template>
  <section
    data-studio-tour="canvas"
    class="flex-1 flex flex-col min-w-0 h-full bg-page relative overflow-hidden"
    aria-label="可视化预览画布工作区"
  >
    <!-- 32px 集成面包屑与元素状态槽（固定高度常驻，防悬停上下抖动） -->
    <div
      data-testid="canvas-status-bar"
      class="h-8 px-3 border-b border-subtle bg-card/45 backdrop-blur-sm flex items-center justify-between gap-2 shrink-0 text-xs font-mono"
    >
      <div class="flex items-center gap-2 min-w-0">
        <span class="text-muted truncate max-w-[160px]" :title="store.entryFile">
          {{ store.entryFile }}
        </span>

        <template v-if="store.activeScene">
          <span class="text-subtle">/</span>
          <span
            class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-primary/15 border border-primary/35 text-primary-light max-w-[240px]"
          >
            <span class="truncate">{{ store.activeScene.kind === 'modal' ? '弹窗' : '视图' }}: {{ store.activeScene.label }}</span>
            <button
              type="button"
              class="hover:text-main shrink-0"
              aria-label="退出强制场景预览"
              title="恢复默认初始视图"
              @click="store.selectScene(null)"
            >
              <X class="w-3 h-3" />
            </button>
          </span>
        </template>

        <span
          v-if="store.mockApiNotice"
          class="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full studio-badge-sky border max-w-xs"
          :title="store.mockApiNotice"
        >
          <span class="truncate">{{ store.mockApiNotice }}</span>
          <button
            type="button"
            class="hover:text-main shrink-0"
            aria-label="关闭离线模拟提示"
            @click="store.setMockApiNotice(null)"
          >
            <X class="w-3 h-3" />
          </button>
        </span>
      </div>

      <div
        data-testid="canvas-selection-slot"
        class="flex items-center gap-2 min-w-0 justify-end shrink-0"
      >
        <div
          v-if="activeErrorMessage"
          role="alert"
          class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full studio-badge-rose border max-w-md"
        >
          <AlertCircle class="w-3.5 h-3.5 shrink-0" />
          <span class="truncate">{{ activeErrorMessage }}</span>
          <button
            v-if="!store.compileError && store.runtimeError"
            type="button"
            class="hover:text-main shrink-0"
            aria-label="关闭运行时错误提示"
            @click="store.setRuntimeError(null)"
          >
            <X class="w-3 h-3" />
          </button>
        </div>

        <div
          v-else-if="store.selectedElement"
          data-testid="selected-element-chip"
          class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full glass-panel border-primary/40 max-w-md"
        >
          <span class="text-primary-light font-semibold shrink-0">
            {{ store.selectedElement.tagName }}
          </span>
          <span class="text-main truncate" :title="store.selectedElement.selector">
            {{ store.selectedElement.selector }}
          </span>
          <span class="text-muted shrink-0">
            {{ Math.round(store.selectedElement.rect.width) }}x{{ Math.round(store.selectedElement.rect.height) }}
          </span>
        </div>

        <div
          v-else-if="store.hoveredSelector"
          class="inline-flex items-center px-2.5 py-0.5 rounded-full studio-badge-cyan border max-w-xs"
        >
          <span class="truncate">{{ store.hoveredSelector }}</span>
        </div>

        <div
          v-else
          class="inline-flex items-center px-2.5 py-0.5 rounded-full bg-elevated/70 border border-subtle text-muted"
        >
          <span>未选中元素</span>
        </div>
      </div>
    </div>

    <!-- 工具栏外部屏幕阅读器状态播报区 -->
    <p role="status" class="sr-only">{{ store.statusAnnouncement }}</p>

    <!-- 中央画布舞台 -->
    <div
      class="flex-1 min-h-0 overflow-auto p-2.5 sm:p-3 flex flex-col items-center relative"
      style="background-image: radial-gradient(var(--border-subtle) 1px, transparent 1px); background-size: 18px 18px;"
    >
      <!-- 视口尺寸自适应容器 -->
      <div
        class="relative flex-1 min-h-[220px] lg:min-h-[420px] flex flex-col rounded-2xl overflow-hidden border border-subtle shadow-2xl mx-auto"
        :class="configStore.theme === 'light' ? 'bg-white' : 'bg-page'"
        :style="canvasFrameStyle"
      >
        <div
          v-if="!store.compiledSrcdoc"
          class="flex-1 flex items-center justify-center text-xs text-muted px-4 text-center"
        >
          正在准备隔离预览画布...
        </div>
        <!-- 隔离沙箱 iframe：按 srcdocRevision 强制重建防止 webview 留存空白或旧模板合成层，严禁开启同源权限 -->
        <iframe
          v-else
          :key="store.srcdocRevision"
          ref="iframeRef"
          title="UI Studio 隔离预览画布"
          :data-bridge-ready="isIframeReady ? '1' : '0'"
          :srcdoc="store.compiledSrcdoc"
          sandbox="allow-scripts allow-modals allow-forms"
          class="w-full flex-1 border-0"
          :class="[
            props.isResizing ? 'pointer-events-none' : '',
            configStore.theme === 'light' ? 'bg-white' : 'bg-page',
          ]"
          @load="handleIframeLoad"
        ></iframe>
      </div>
    </div>
  </section>
</template>
