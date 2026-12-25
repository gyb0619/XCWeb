<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  Box,
  Bot,
  Eye,
  Globe,
  HelpCircle,
  History,
  GitCompare,
  Download,
  Laptop,
  MousePointerClick,
  Redo2,
  RotateCcw,
  RotateCw,
  Smartphone,
  Tablet,
  Undo2,
} from 'lucide-vue-next'
import type { StudioSnapshot } from '@/types/uiStudio'
import { useAuthStore } from '@/stores/authStore'
import { useConfigStore } from '@/stores/configStore'
import { useUiStudioStore } from '@/stores/uiStudioStore'
import TopBar from '@/components/layout/TopBar.vue'
import UiFileSidebar from '@/components/studio/UiFileSidebar.vue'
import UiCanvasStage from '@/components/studio/UiCanvasStage.vue'
import UiBoxModelPanel from '@/components/studio/UiBoxModelPanel.vue'
import UiApiInspectorPanel from '@/components/studio/UiApiInspectorPanel.vue'
import UiAgentChatPanel from '@/components/studio/UiAgentChatPanel.vue'
import UiDiffModal from '@/components/studio/UiDiffModal.vue'
import UiStudioOnboarding from '@/components/studio/UiStudioOnboarding.vue'

type RightPanelTab = 'box-model' | 'api' | 'ai-agent' | 'history'
type LeftRailPane = 'scenes' | 'files' | 'import' | 'deps'

const ONBOARDING_STORAGE_PREFIX = 'xcweb_ui_studio_onboarding_v2'
const LEFT_WIDTH_STORAGE_KEY = 'xcweb_ui_studio_left_width'
const RIGHT_WIDTH_STORAGE_KEY = 'xcweb_ui_studio_right_width'

const DEFAULT_LEFT_WIDTH = 288
const DEFAULT_RIGHT_WIDTH = 360
const MIN_LEFT_WIDTH = 240
const MAX_LEFT_WIDTH = 520
const MIN_RIGHT_WIDTH = 300
const MAX_RIGHT_WIDTH = 600
const MIN_CENTER_CANVAS_WIDTH = 360

const authStore = useAuthStore()
const configStore = useConfigStore()
const uiStudioStore = useUiStudioStore()

function loadPersistedWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = Number(window.localStorage.getItem(key))
      if (Number.isFinite(raw) && raw >= min && raw <= max) {
        return Math.round(raw)
      }
    }
  } catch {
    // 忽略受限存储读取异常
  }
  return fallback
}

function savePersistedWidth(key: string, width: number) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, String(Math.round(width)))
    }
  } catch {
    // 忽略受限存储写入异常
  }
}

const workspaceContainerRef = ref<HTMLElement | null>(null)
const isFileSidebarCollapsed = ref<boolean>(false)
const activeLeftPane = ref<LeftRailPane>('scenes')
const leftSidebarWidth = ref<number>(
  loadPersistedWidth(LEFT_WIDTH_STORAGE_KEY, DEFAULT_LEFT_WIDTH, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH),
)
const rightPanelWidth = ref<number>(
  loadPersistedWidth(RIGHT_WIDTH_STORAGE_KEY, DEFAULT_RIGHT_WIDTH, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH),
)
const isDesktopLayout = ref<boolean>(
  typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
)
const resizingSide = ref<'left' | 'right' | null>(null)
const activeRightTab = ref<RightPanelTab>('box-model')
const isDiffModalOpen = ref<boolean>(false)
const diffModalSnapshotId = ref<string | null>(null)
const isExportingHtml = ref<boolean>(false)
const isOnboardingOpen = ref<boolean>(false)

const tablistRef = ref<HTMLElement | null>(null)
const toolbarRef = ref<HTMLElement | null>(null)
const rovingActiveIndex = ref<number>(0)
const supportsNativeFocusGroup =
  typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype

async function handleUndo() {
  if (!uiStudioStore.canUndo) return
  await uiStudioStore.undo()
}

async function handleRedo() {
  if (!uiStudioStore.canRedo) return
  await uiStudioStore.redo()
}

async function handleForceRecompile() {
  await uiStudioStore.recompile({ isDark: configStore.theme !== 'light' })
  uiStudioStore.announce('已重新编译当前预览画布')
}

function getToolbarButtons(): HTMLButtonElement[] {
  if (!toolbarRef.value) return []
  return Array.from(toolbarRef.value.querySelectorAll<HTMLButtonElement>('button'))
}

function syncToolbarRovingTabindex(activeIdx?: number) {
  if (supportsNativeFocusGroup) return
  const btns = getToolbarButtons()
  if (btns.length === 0) return
  const safeIdx =
    typeof activeIdx === 'number'
      ? Math.max(0, Math.min(btns.length - 1, activeIdx))
      : Math.max(0, Math.min(btns.length - 1, rovingActiveIndex.value))
  rovingActiveIndex.value = safeIdx
  btns.forEach((btn, idx) => {
    btn.setAttribute('tabindex', idx === safeIdx ? '0' : '-1')
  })
}

function handleToolbarFocusIn(e: FocusEvent) {
  if (supportsNativeFocusGroup) return
  const target = e.target as HTMLElement | null
  if (!target || target.tagName !== 'BUTTON') return
  const idx = getToolbarButtons().indexOf(target as HTMLButtonElement)
  if (idx >= 0) syncToolbarRovingTabindex(idx)
}

function handleToolbarKeyDown(e: KeyboardEvent) {
  if (supportsNativeFocusGroup) return
  const btns = getToolbarButtons()
  if (btns.length === 0) return
  const currentIdx = Math.max(0, btns.indexOf(document.activeElement as HTMLButtonElement))
  let nextIdx = -1
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    nextIdx = (currentIdx + 1) % btns.length
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    nextIdx = (currentIdx - 1 + btns.length) % btns.length
  } else if (e.key === 'Home') {
    nextIdx = 0
  } else if (e.key === 'End') {
    nextIdx = btns.length - 1
  }
  if (nextIdx >= 0) {
    e.preventDefault()
    syncToolbarRovingTabindex(nextIdx)
    btns[nextIdx]?.focus()
  }
}

const RIGHT_TABS: Array<{
  id: RightPanelTab
  label: string
  tabId: string
  panelId: string
}> = [
  {
    id: 'box-model',
    label: '属性',
    tabId: 'studio-tab-box-model',
    panelId: 'studio-panel-box-model',
  },
  {
    id: 'api',
    label: '接口',
    tabId: 'studio-tab-api',
    panelId: 'studio-panel-api',
  },
  {
    id: 'ai-agent',
    label: 'AI 改造',
    tabId: 'studio-tab-ai-agent',
    panelId: 'studio-panel-ai-agent',
  },
  {
    id: 'history',
    label: '历史',
    tabId: 'studio-tab-history',
    panelId: 'studio-panel-history',
  },
]

const sourceLabelMap: Record<StudioSnapshot['source'], string> = {
  init: '初始导入',
  import: '初始导入',
  manual: '手动盒模型',
  ai: 'AI Patch',
}

const orderedSnapshots = computed(() =>
  uiStudioStore.snapshots.map((snap, index) => ({ snap, index })).reverse(),
)

function openDiffModal(snapshotId?: string) {
  diffModalSnapshotId.value = snapshotId ?? null
  isDiffModalOpen.value = true
}

function resolveOnboardingStorageKey(): string {
  if (authStore.isLoggedIn && authStore.user?.id) {
    return `${ONBOARDING_STORAGE_PREFIX}:user:${authStore.user.id}`
  }
  return `${ONBOARDING_STORAGE_PREFIX}:guest`
}

function handleCloseOnboarding() {
  isOnboardingOpen.value = false
  authStore.consumeFirstLoginTour()
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(resolveOnboardingStorageKey(), '1')
    }
  } catch {
    // 忽略受限存储写入异常
  }
}

function maybeOpenOnboarding() {
  if (isOnboardingOpen.value) return
  if (authStore.showAuthOverlay) return
  if (configStore.showTrialModelNoticeModal) return
  if (configStore.activeWorkspace !== 'ui-studio') return
  if (authStore.pendingFirstLoginTour) {
    isOnboardingOpen.value = true
    return
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (window.localStorage.getItem(resolveOnboardingStorageKey()) !== '1') {
        isOnboardingOpen.value = true
      }
    }
  } catch {
    // 忽略读取本地存储异常
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

async function handleQuickExportSingleHtml() {
  if (isExportingHtml.value) return
  isExportingHtml.value = true
  try {
    const html = await uiStudioStore.exportSingleHtml()
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${(uiStudioStore.projectTitle || 'xcweb-ui-studio').replace(/[\\/:*?"<>|\s]+/g, '_')}.html`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    uiStudioStore.announce('已导出纯净单文件 HTML')
  } finally {
    isExportingHtml.value = false
  }
}

function handleTabKeydown(e: KeyboardEvent, currentIndex: number) {
  if (supportsNativeFocusGroup) return
  let nextIndex = -1
  if (e.key === 'ArrowRight') {
    nextIndex = (currentIndex + 1) % RIGHT_TABS.length
  } else if (e.key === 'ArrowLeft') {
    nextIndex = (currentIndex - 1 + RIGHT_TABS.length) % RIGHT_TABS.length
  } else if (e.key === 'Home') {
    nextIndex = 0
  } else if (e.key === 'End') {
    nextIndex = RIGHT_TABS.length - 1
  }
  if (nextIndex < 0) return

  e.preventDefault()
  const targetTab = RIGHT_TABS[nextIndex]
  activeRightTab.value = targetTab.id
  const buttons = tablistRef.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  buttons?.[nextIndex]?.focus()
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return Boolean(target.closest('[contenteditable="true"]'))
}

function handleGlobalUndoRedoKeydown(e: KeyboardEvent) {
  if (configStore.activeWorkspace !== 'ui-studio') return
  if (isDiffModalOpen.value) return
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return
  if (isEditableTarget(e.target)) return

  const key = e.key.toLowerCase()
  if (key === 'z' && !e.shiftKey) {
    if (uiStudioStore.canUndo) {
      e.preventDefault()
      void uiStudioStore.undo()
    }
  } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
    if (uiStudioStore.canRedo) {
      e.preventDefault()
      void uiStudioStore.redo()
    }
  }
}

async function consumePendingArtifactIfPresent(): Promise<boolean> {
  const pending = configStore.pendingStudioArtifact
  if (!pending) return false
  configStore.clearPendingStudioArtifact()
  uiStudioStore.setHostTheme(configStore.theme !== 'light')
  await uiStudioStore.loadFromChatArtifact(pending.code, pending.lang, pending.title)
  return true
}

watch(
  () => configStore.theme,
  (theme) => {
    uiStudioStore.setHostTheme(theme !== 'light')
  },
  { immediate: true },
)

watch(
  () => configStore.pendingStudioArtifact,
  (pending) => {
    if (pending) {
      void consumePendingArtifactIfPresent()
    }
  },
)

watch(
  () => [
    authStore.showAuthOverlay,
    configStore.showTrialModelNoticeModal,
    configStore.activeWorkspace,
    authStore.user?.id,
    authStore.pendingFirstLoginTour,
  ],
  () => {
    maybeOpenOnboarding()
  },
  { flush: 'post' },
)

interface ActiveResizeSession {
  side: 'left' | 'right'
  startX: number
  startWidth: number
  pointerId: number
  handleEl: HTMLElement | null
}

let activeResizeSession: ActiveResizeSession | null = null
let desktopMediaQuery: MediaQueryList | null = null

function handleDesktopMediaChange(ev: MediaQueryListEvent) {
  isDesktopLayout.value = ev.matches
  // 切入窄屏时自动收起左侧面板，避免抽屉覆盖预览画布
  if (!ev.matches) {
    isFileSidebarCollapsed.value = true
  }
}

function clampLeftWidth(nextWidth: number): number {
  const containerW = workspaceContainerRef.value?.clientWidth || 1440
  const maxByCanvas = Math.max(MIN_LEFT_WIDTH, containerW - rightPanelWidth.value - MIN_CENTER_CANVAS_WIDTH - 20)
  return Math.round(Math.max(MIN_LEFT_WIDTH, Math.min(MAX_LEFT_WIDTH, maxByCanvas, nextWidth)))
}

function clampRightWidth(nextWidth: number): number {
  const containerW = workspaceContainerRef.value?.clientWidth || 1440
  const leftUsed = isFileSidebarCollapsed.value ? 64 : leftSidebarWidth.value
  const maxByCanvas = Math.max(MIN_RIGHT_WIDTH, containerW - leftUsed - MIN_CENTER_CANVAS_WIDTH - 20)
  return Math.round(Math.max(MIN_RIGHT_WIDTH, Math.min(MAX_RIGHT_WIDTH, maxByCanvas, nextWidth)))
}

function onSplitterPointerMove(e: PointerEvent) {
  if (!activeResizeSession) return
  const dx = e.clientX - activeResizeSession.startX
  if (activeResizeSession.side === 'left') {
    leftSidebarWidth.value = clampLeftWidth(activeResizeSession.startWidth + dx)
  } else {
    rightPanelWidth.value = clampRightWidth(activeResizeSession.startWidth - dx)
  }
}

function stopSplitterResize() {
  window.removeEventListener('pointermove', onSplitterPointerMove)
  window.removeEventListener('pointerup', stopSplitterResize)
  window.removeEventListener('pointercancel', stopSplitterResize)
  if (activeResizeSession) {
    try {
      activeResizeSession.handleEl?.releasePointerCapture(activeResizeSession.pointerId)
    } catch {
      // 忽略释放捕获异常
    }
    if (activeResizeSession.side === 'left') {
      savePersistedWidth(LEFT_WIDTH_STORAGE_KEY, leftSidebarWidth.value)
    } else {
      savePersistedWidth(RIGHT_WIDTH_STORAGE_KEY, rightPanelWidth.value)
    }
    activeResizeSession = null
  }
  resizingSide.value = null
}

function startSplitterResize(side: 'left' | 'right', e: PointerEvent) {
  if (e.button !== 0 || !isDesktopLayout.value) return
  e.preventDefault()
  const handleEl = e.currentTarget instanceof HTMLElement ? e.currentTarget : null
  if (handleEl) {
    try {
      handleEl.setPointerCapture(e.pointerId)
    } catch {
      // 忽略捕获失败
    }
  }
  activeResizeSession = {
    side,
    startX: e.clientX,
    startWidth: side === 'left' ? leftSidebarWidth.value : rightPanelWidth.value,
    pointerId: e.pointerId,
    handleEl,
  }
  resizingSide.value = side
  window.addEventListener('pointermove', onSplitterPointerMove)
  window.addEventListener('pointerup', stopSplitterResize)
  window.addEventListener('pointercancel', stopSplitterResize)
}

function resetSplitterWidth(side: 'left' | 'right') {
  if (side === 'left') {
    leftSidebarWidth.value = clampLeftWidth(DEFAULT_LEFT_WIDTH)
    savePersistedWidth(LEFT_WIDTH_STORAGE_KEY, leftSidebarWidth.value)
  } else {
    rightPanelWidth.value = clampRightWidth(DEFAULT_RIGHT_WIDTH)
    savePersistedWidth(RIGHT_WIDTH_STORAGE_KEY, rightPanelWidth.value)
  }
}

function handleSplitterKeydown(side: 'left' | 'right', e: KeyboardEvent) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  const step = e.shiftKey ? 32 : 16
  if (side === 'left') {
    const delta = e.key === 'ArrowRight' ? step : -step
    leftSidebarWidth.value = clampLeftWidth(leftSidebarWidth.value + delta)
    savePersistedWidth(LEFT_WIDTH_STORAGE_KEY, leftSidebarWidth.value)
  } else {
    const delta = e.key === 'ArrowLeft' ? step : -step
    rightPanelWidth.value = clampRightWidth(rightPanelWidth.value + delta)
    savePersistedWidth(RIGHT_WIDTH_STORAGE_KEY, rightPanelWidth.value)
  }
}

const rightAsideStyle = computed<Record<string, string> | undefined>(() => {
  if (!isDesktopLayout.value) return undefined
  return { width: `${rightPanelWidth.value}px` }
})

onMounted(async () => {
  if (typeof window !== 'undefined') {
    desktopMediaQuery = window.matchMedia('(min-width: 1024px)')
    isDesktopLayout.value = desktopMediaQuery.matches
    if (!isDesktopLayout.value) {
      isFileSidebarCollapsed.value = true
    }
    desktopMediaQuery.addEventListener('change', handleDesktopMediaChange)
  }
  window.addEventListener('keydown', handleGlobalUndoRedoKeydown)
  void nextTick(() => syncToolbarRovingTabindex(0))
  maybeOpenOnboarding()
  const imported = await consumePendingArtifactIfPresent()
  if (!imported) {
    await uiStudioStore.initStudio({ isDark: configStore.theme !== 'light' })
  }
})

onUnmounted(() => {
  stopSplitterResize()
  desktopMediaQuery?.removeEventListener('change', handleDesktopMediaChange)
  window.removeEventListener('keydown', handleGlobalUndoRedoKeydown)
})
</script>

<template>
  <section
    ref="workspaceContainerRef"
    aria-label="XCWeb UI Studio 可视化精修工作台"
    class="relative flex-1 min-w-0 h-full flex flex-row overflow-hidden bg-page text-main"
  >
    <!-- 窄屏展开侧栏时的底层占位轨与点击关闭遮罩，防止画布被挤压归零 -->
    <div
      v-if="!isDesktopLayout && !isFileSidebarCollapsed"
      class="w-14 sm:w-16 h-full shrink-0"
      aria-hidden="true"
    />
    <div
      v-if="!isDesktopLayout && !isFileSidebarCollapsed"
      class="lg:hidden absolute inset-0 z-30 bg-black/50 backdrop-blur-[1px]"
      aria-hidden="true"
      @click="isFileSidebarCollapsed = true"
    />

    <!-- 左栏：与主对话 Sidebar 完全对齐的全高主站风格侧栏 -->
    <UiFileSidebar
      :collapsed="isFileSidebarCollapsed"
      :active-pane="activeLeftPane"
      :width-px="leftSidebarWidth"
      :is-resizing="resizingSide !== null"
      @toggle-collapse="isFileSidebarCollapsed = !isFileSidebarCollapsed"
      @update:active-pane="activeLeftPane = $event"
    />

    <!-- 左栏拖拽调宽分隔条（双击恢复默认） -->
    <div
      v-if="!isFileSidebarCollapsed"
      data-testid="resize-left-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整左侧面板宽度"
      :aria-valuenow="leftSidebarWidth"
      :aria-valuemin="MIN_LEFT_WIDTH"
      :aria-valuemax="MAX_LEFT_WIDTH"
      tabindex="0"
      title="左右拖动调整工程面板宽度（双击恢复默认）"
      class="studio-splitter hidden lg:flex w-2 shrink-0 cursor-col-resize items-center justify-center bg-transparent hover:bg-primary/20 active:bg-primary/35 transition-colors focus:outline-none focus-visible:bg-primary/25"
      :class="resizingSide === 'left' ? 'is-active bg-primary/30' : ''"
      @pointerdown="startSplitterResize('left', $event)"
      @dblclick="resetSplitterWidth('left')"
      @keydown="handleSplitterKeydown('left', $event)"
    >
      <span class="studio-splitter-pill w-0.5 h-10 rounded-full bg-subtle transition-all pointer-events-none"></span>
    </div>

    <!-- 右侧主工作区：顶部单一 56px 统一 TopBar（内嵌画布工具栏）+ 下方画布与属性检视器 -->
    <div class="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
      <TopBar v-if="configStore.activeWorkspace === 'ui-studio'" studio-mode>
        <template #studio-toolbar>
          <div
            ref="toolbarRef"
            role="toolbar"
            aria-label="画布预览与编辑工具栏"
            focusgroup="toolbar wrap"
            class="h-11 flex items-center gap-2 flex-nowrap"
            @focusin="handleToolbarFocusIn"
            @keydown="handleToolbarKeyDown"
          >
            <!-- 分组 1：交互模式开关 -->
            <div
              role="group"
              aria-label="画布交互模式"
              class="flex items-center gap-0.5 p-0.5 rounded-xl bg-elevated/75 border border-subtle shrink-0"
            >
              <button
                type="button"
                :aria-pressed="uiStudioStore.interactionMode === 'inspect'"
                class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[10px] text-xs font-medium whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :class="
                  uiStudioStore.interactionMode === 'inspect'
                    ? 'cyber-btn-primary'
                    : 'text-sub hover:text-main hover:bg-card/60'
                "
                @click="uiStudioStore.setInteractionMode('inspect')"
              >
                <MousePointerClick class="w-3.5 h-3.5 shrink-0" />
                <span>元素拾取</span>
              </button>

              <button
                type="button"
                :aria-pressed="uiStudioStore.interactionMode === 'preview'"
                class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[10px] text-xs font-medium whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :class="
                  uiStudioStore.interactionMode === 'preview'
                    ? 'cyber-btn-primary'
                    : 'text-sub hover:text-main hover:bg-card/60'
                "
                @click="uiStudioStore.setInteractionMode('preview')"
              >
                <Eye class="w-3.5 h-3.5 shrink-0" />
                <span>浏览交互</span>
              </button>
            </div>

            <!-- 分组 2：紧凑视口宽度切换图标轨 -->
            <div
              role="group"
              aria-label="视口宽度预设"
              class="flex items-center gap-0.5 p-0.5 rounded-xl bg-elevated/75 border border-subtle shrink-0"
            >
              <button
                type="button"
                title="桌面 1280px"
                aria-label="桌面 1280"
                :aria-pressed="uiStudioStore.viewportPreset === 'desktop'"
                class="w-8 h-8 rounded-[10px] flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :class="
                  uiStudioStore.viewportPreset === 'desktop'
                    ? 'bg-card text-primary-light shadow-sm border border-subtle'
                    : 'border border-transparent text-sub hover:text-main hover:bg-card/50'
                "
                @click="uiStudioStore.setViewportPreset('desktop')"
              >
                <Laptop class="w-4 h-4" />
              </button>

              <button
                type="button"
                title="平板 768px"
                aria-label="平板 768"
                :aria-pressed="uiStudioStore.viewportPreset === 'tablet'"
                class="w-8 h-8 rounded-[10px] flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :class="
                  uiStudioStore.viewportPreset === 'tablet'
                    ? 'bg-card text-primary-light shadow-sm border border-subtle'
                    : 'border border-transparent text-sub hover:text-main hover:bg-card/50'
                "
                @click="uiStudioStore.setViewportPreset('tablet')"
              >
                <Tablet class="w-4 h-4" />
              </button>

              <button
                type="button"
                title="手机 375px"
                aria-label="手机 375"
                :aria-pressed="uiStudioStore.viewportPreset === 'mobile'"
                class="w-8 h-8 rounded-[10px] flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :class="
                  uiStudioStore.viewportPreset === 'mobile'
                    ? 'bg-card text-primary-light shadow-sm border border-subtle'
                    : 'border border-transparent text-sub hover:text-main hover:bg-card/50'
                "
                @click="uiStudioStore.setViewportPreset('mobile')"
              >
                <Smartphone class="w-4 h-4" />
              </button>
            </div>

            <!-- 分组 3：撤销 / 重做 / 重编 / 引导 与 Diff 导出主动作 -->
            <div role="group" aria-label="画布历史与导出操作" class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                :aria-disabled="!uiStudioStore.canUndo"
                title="撤销 (Ctrl+Z)"
                aria-label="撤销"
                class="w-8 h-8 rounded-xl flex items-center justify-center text-sub hover:text-main hover:bg-elevated/75 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-[disabled=true]:opacity-35 aria-[disabled=true]:cursor-not-allowed"
                @click="handleUndo"
              >
                <Undo2 class="w-4 h-4" />
              </button>

              <button
                type="button"
                :aria-disabled="!uiStudioStore.canRedo"
                title="重做 (Ctrl+Y)"
                aria-label="重做"
                class="w-8 h-8 rounded-xl flex items-center justify-center text-sub hover:text-main hover:bg-elevated/75 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-[disabled=true]:opacity-35 aria-[disabled=true]:cursor-not-allowed"
                @click="handleRedo"
              >
                <Redo2 class="w-4 h-4" />
              </button>

              <button
                type="button"
                title="刷新重编当前沙箱"
                aria-label="刷新重编"
                class="w-8 h-8 rounded-xl flex items-center justify-center text-sub hover:text-main hover:bg-elevated/75 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                @click="handleForceRecompile"
              >
                <RotateCw class="w-4 h-4" />
              </button>

              <button
                type="button"
                title="打开 UI 工坊使用引导"
                aria-label="使用引导"
                class="w-8 h-8 rounded-xl flex items-center justify-center text-sub hover:text-main hover:bg-elevated/75 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                @click="isOnboardingOpen = true"
              >
                <HelpCircle class="w-4 h-4 text-cyber-cyan" />
              </button>

              <span role="separator" aria-orientation="vertical" class="w-px h-5 bg-subtle mx-1"></span>

              <button
                type="button"
                class="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-semibold cyber-btn-primary whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                @click="openDiffModal()"
              >
                <GitCompare class="w-3.5 h-3.5 shrink-0" />
                <span>Diff &amp; 导出</span>
              </button>
            </div>
          </div>
        </template>
      </TopBar>

      <!-- 主内容分栏：中栏画布 + 右栏检视器 -->
      <div class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        <!-- 中栏：沙箱实时预览主画布 -->
        <div class="flex-1 min-w-0 min-h-[220px] flex flex-col overflow-hidden">
          <UiCanvasStage :is-resizing="resizingSide !== null" />
        </div>

        <!-- 右栏拖拽调宽分隔条（双击恢复默认） -->
        <div
          data-testid="resize-right-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整右侧面板宽度"
          :aria-valuenow="rightPanelWidth"
          :aria-valuemin="MIN_RIGHT_WIDTH"
          :aria-valuemax="MAX_RIGHT_WIDTH"
          tabindex="0"
          title="左右拖动调整属性与 AI 面板宽度（双击恢复默认）"
          class="studio-splitter hidden lg:flex w-2 shrink-0 cursor-col-resize items-center justify-center bg-transparent hover:bg-primary/20 active:bg-primary/35 transition-colors focus:outline-none focus-visible:bg-primary/25"
          :class="resizingSide === 'right' ? 'is-active bg-primary/30' : ''"
          @pointerdown="startSplitterResize('right', $event)"
          @dblclick="resetSplitterWidth('right')"
          @keydown="handleSplitterKeydown('right', $event)"
        >
          <span class="studio-splitter-pill w-0.5 h-10 rounded-full bg-subtle transition-all pointer-events-none"></span>
        </div>

        <!-- 右栏：属性 / 接口 / AI 改造 / 历史（主站毛玻璃检视器，支持拖拽调宽） -->
        <aside
          data-studio-tour="inspector"
          aria-label="右侧调试与 AI 协同面板"
          :style="rightAsideStyle"
          class="w-full lg:w-auto h-[36vh] min-h-[190px] max-h-[45vh] lg:h-full lg:max-h-none border-t lg:border-t-0 lg:border-l border-subtle bg-card/85 backdrop-blur-xl flex flex-col shrink-0"
        >
      <!-- 44px 与左侧/中央顶栏齐平的胶囊式 4 页签栏 -->
      <div
        ref="tablistRef"
        role="tablist"
        aria-label="元素调试与 AI 改造面板"
        focusgroup="tablist nomemory"
        class="h-11 p-1 grid grid-cols-4 gap-1 border-b border-subtle bg-elevated/50 shrink-0"
      >
        <button
          v-for="(tab, idx) in RIGHT_TABS"
          :id="tab.tabId"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeRightTab === tab.id"
          :aria-controls="tab.panelId"
          :tabindex="supportsNativeFocusGroup || activeRightTab === tab.id ? 0 : -1"
          class="flex items-center justify-center gap-1.5 px-2 h-full rounded-xl text-xs font-medium border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="
            activeRightTab === tab.id
              ? 'bg-card border-subtle text-main font-semibold shadow-sm'
              : 'border-transparent text-sub hover:text-main hover:bg-card/50'
          "
          @click="activeRightTab = tab.id"
          @keydown="handleTabKeydown($event, idx)"
        >
          <Box v-if="tab.id === 'box-model'" class="w-3.5 h-3.5 shrink-0" :class="activeRightTab === tab.id ? 'text-primary-light' : ''" />
          <Globe v-else-if="tab.id === 'api'" class="w-3.5 h-3.5 shrink-0" :class="activeRightTab === tab.id ? 'text-primary-light' : ''" />
          <Bot v-else-if="tab.id === 'ai-agent'" class="w-3.5 h-3.5 shrink-0" :class="activeRightTab === tab.id ? 'text-primary-light' : ''" />
          <History v-else class="w-3.5 h-3.5 shrink-0" :class="activeRightTab === tab.id ? 'text-primary-light' : ''" />
          <span>{{ tab.label }}</span>
          <span
            v-if="tab.id === 'api' && uiStudioStore.selectedElementApiCalls.length > 0"
            class="px-1.5 py-0 rounded-full text-[11px] font-mono bg-primary/15 text-primary-light border border-primary/30"
          >
            {{ uiStudioStore.selectedElementApiCalls.length }}
          </span>
        </button>
      </div>

      <!-- TabPanel 1：属性与可视化流式盒模型 -->
      <div
        :id="RIGHT_TABS[0].panelId"
        role="tabpanel"
        :aria-labelledby="RIGHT_TABS[0].tabId"
        :hidden="activeRightTab !== 'box-model'"
        v-show="activeRightTab === 'box-model'"
        class="flex-1 min-h-0"
      >
        <UiBoxModelPanel @open-api-tab="activeRightTab = 'api'" />
      </div>

      <!-- TabPanel 2：独立元素接口调用与动态探测 -->
      <div
        :id="RIGHT_TABS[1].panelId"
        role="tabpanel"
        :aria-labelledby="RIGHT_TABS[1].tabId"
        :hidden="activeRightTab !== 'api'"
        v-show="activeRightTab === 'api'"
        class="flex-1 min-h-0"
      >
        <UiApiInspectorPanel />
      </div>

      <!-- TabPanel 3：UI 增量改造 Agent 对话面板 -->
      <div
        :id="RIGHT_TABS[2].panelId"
        role="tabpanel"
        :aria-labelledby="RIGHT_TABS[2].tabId"
        :hidden="activeRightTab !== 'ai-agent'"
        v-show="activeRightTab === 'ai-agent'"
        class="flex-1 min-h-0"
      >
        <div class="h-full min-h-0 flex flex-col">
          <UiAgentChatPanel @open-diff="openDiffModal($event)" />
        </div>
      </div>

      <!-- TabPanel 4：主站卡片式变更历史与纯净导出 -->
      <div
        :id="RIGHT_TABS[3].panelId"
        role="tabpanel"
        :aria-labelledby="RIGHT_TABS[3].tabId"
        :hidden="activeRightTab !== 'history'"
        v-show="activeRightTab === 'history'"
        class="flex-1 min-h-0"
      >
        <div class="h-full min-h-0 flex flex-col bg-transparent">
          <div class="px-4 py-3 border-b border-subtle flex items-center justify-between gap-2 shrink-0 bg-card/45">
            <span class="text-sm font-semibold text-main">
              变更快照 ({{ uiStudioStore.snapshots.length }})
            </span>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl glass-panel text-xs text-sub hover:text-main hover:border-primary/45 transition-all font-medium"
                @click="openDiffModal()"
              >
                <GitCompare class="w-3.5 h-3.5 text-cyber-cyan" />
                <span>Diff</span>
              </button>
              <button
                type="button"
                :disabled="isExportingHtml"
                class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl cyber-btn-primary text-xs font-semibold"
                @click="handleQuickExportSingleHtml"
              >
                <Download class="w-3.5 h-3.5" />
                <span>{{ isExportingHtml ? '导出中...' : '导出 HTML' }}</span>
              </button>
            </div>
          </div>

          <div class="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
            <div
              v-for="item in orderedSnapshots"
              :key="item.snap.id"
              class="p-3 rounded-2xl border transition-all space-y-2"
              :class="
                item.index === uiStudioStore.snapshotIndex
                  ? 'bg-primary/12 border-primary/40 shadow-sm'
                  : 'bg-elevated/45 border-subtle hover:border-primary/30'
              "
            >
              <div class="flex items-center justify-between gap-2 text-xs">
                <span class="px-2 py-0.5 rounded-lg bg-card border border-subtle text-sub">
                  {{ sourceLabelMap[item.snap.source] }}
                </span>
                <span class="font-mono text-muted">
                  {{ formatTime(item.snap.timestamp) }}
                </span>
              </div>
              <div class="text-sm font-medium text-main leading-snug">
                {{ item.snap.summary }}
              </div>
              <div class="flex items-center justify-between gap-2 pt-0.5 text-xs">
                <span
                  v-if="item.index === uiStudioStore.snapshotIndex"
                  class="text-xs font-mono studio-badge-emerald px-2 py-0.5 rounded-lg border"
                >
                  当前生效版本
                </span>
                <span v-else class="text-xs font-mono text-muted">
                  #{{ item.index + 1 }}
                </span>
                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-card hover:bg-elevated border border-subtle text-sub hover:text-main transition-colors"
                    @click="openDiffModal(item.snap.id)"
                  >
                    <GitCompare class="w-3.5 h-3.5 text-cyber-cyan" />
                    <span>Diff</span>
                  </button>
                  <button
                    v-if="item.index !== uiStudioStore.snapshotIndex"
                    type="button"
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-primary/15 hover:bg-primary/25 border border-primary/35 text-primary-light transition-colors"
                    @click="uiStudioStore.jumpToSnapshot(item.snap.id)"
                  >
                    <RotateCcw class="w-3.5 h-3.5" />
                    <span>回跳</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </aside>
      </div>
    </div>

    <!-- 完整 Diff 对比与纯净源码导出模态弹窗 -->
    <UiDiffModal
      :open="isDiffModalOpen"
      :initial-snapshot-id="diffModalSnapshotId"
      @close="isDiffModalOpen = false"
    />

    <!-- 首次进入 UI 工坊局部聚光灯区域引导 -->
    <UiStudioOnboarding
      :open="isOnboardingOpen"
      @ensure-sidebar-open="isFileSidebarCollapsed = false"
      @select-left-pane="activeLeftPane = $event; isFileSidebarCollapsed = false"
      @close="handleCloseOnboarding"
    />
  </section>
</template>
