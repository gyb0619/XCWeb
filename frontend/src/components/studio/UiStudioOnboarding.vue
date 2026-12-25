<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type CSSProperties } from 'vue'
import {
  ArrowLeft,
  ArrowRight,
  Box,
  FolderUp,
  Layers,
  Sparkles,
  X,
} from 'lucide-vue-next'

const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'ensure-sidebar-open'): void
  (e: 'select-left-pane', pane: 'import' | 'scenes'): void
}>()

interface TourRect {
  left: number
  top: number
  width: number
  height: number
  right: number
  bottom: number
}

interface OnboardingStep {
  id: string
  targetSelector: string
  placement: 'right' | 'left' | 'canvas-inside'
  requiresSidebar: boolean
  title: string
  subtitle: string
  description: string
}

const STEPS: OnboardingStep[] = [
  {
    id: 'import',
    targetSelector: '[data-studio-tour="import"]',
    placement: 'right',
    requiresSidebar: true,
    title: '导入前端项目或选择模板',
    subtitle: '第 1 步 / 共 4 步',
    description:
      '支持拖拽 HTML、CSS、JS、Vue 单文件或整个文件夹离线编译，复杂项目的存储与接口会自动在沙箱内兜底。',
  },
  {
    id: 'scenes',
    targetSelector: '[data-studio-tour="scenes"]',
    placement: 'right',
    requiresSidebar: true,
    title: '直达隐藏页面与模态框',
    subtitle: '第 2 步 / 共 4 步',
    description:
      '左侧「视图 / 文件 / 导入 / 依赖」标签可一键切换功能，在「视图」面板里无需登录即可搜索与预览全部页面、子页和弹窗。',
  },
  {
    id: 'canvas',
    targetSelector: '[data-studio-tour="canvas"]',
    placement: 'canvas-inside',
    requiresSidebar: false,
    title: '画布拾取、改字与接口探测',
    subtitle: '第 3 步 / 共 4 步',
    description:
      '在「元素拾取」模式下点击选中元素并拖动蓝点调距，双击文字可直接就地修改；切换「浏览交互」可真实点击触发页面动作。',
  },
  {
    id: 'inspector',
    targetSelector: '[data-studio-tour="inspector"]',
    placement: 'left',
    requiresSidebar: false,
    title: '属性、接口查看与 AI 协同',
    subtitle: '第 4 步 / 共 4 步',
    description:
      '右侧分「属性 / 接口 / AI 改造 / 历史」四栏：改字与盒模型调节、查看或探测接口调用、发送增量改造并导出纯净源码。',
  },
]

const currentIndex = ref<number>(0)
const cutoutRect = ref<TourRect | null>(null)
const viewportSize = ref<{ width: number; height: number }>({
  width: typeof window !== 'undefined' ? window.innerWidth : 1280,
  height: typeof window !== 'undefined' ? window.innerHeight : 800,
})
const tourCardRef = ref<HTMLElement | null>(null)
const measuredCardSize = ref<{ width: number; height: number }>({ width: 410, height: 248 })

const currentStep = computed<OnboardingStep>(() => STEPS[currentIndex.value] || STEPS[0])
const isFirstStep = computed<boolean>(() => currentIndex.value <= 0)
const isLastStep = computed<boolean>(() => currentIndex.value >= STEPS.length - 1)

let resizeObserver: ResizeObserver | null = null
let cardResizeObserver: ResizeObserver | null = null
let observedTargetEl: Element | null = null
let measureRafId: number | null = null

function disconnectObserver() {
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  observedTargetEl = null
}

function measureCardDimensions() {
  const cardEl = tourCardRef.value
  if (!cardEl) return
  const rect = cardEl.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    measuredCardSize.value = {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }
  }
}

function measureSpotlightTarget() {
  if (!props.open || typeof window === 'undefined') return
  const vw = window.innerWidth
  const vh = window.innerHeight
  viewportSize.value = { width: vw, height: vh }
  measureCardDimensions()

  const step = currentStep.value
  const el = document.querySelector(step.targetSelector)
  if (!el) {
    // 若目标暂时不可见则给出居中小区域兜底避免遮罩撕裂
    const fallbackW = Math.min(420, vw - 48)
    const fallbackH = 180
    const left = Math.round((vw - fallbackW) / 2)
    const top = Math.round((vh - fallbackH) / 2)
    cutoutRect.value = {
      left,
      top,
      width: fallbackW,
      height: fallbackH,
      right: left + fallbackW,
      bottom: top + fallbackH,
    }
    return
  }

  if (observedTargetEl !== el && typeof ResizeObserver !== 'undefined') {
    disconnectObserver()
    observedTargetEl = el
    resizeObserver = new ResizeObserver(() => {
      scheduleMeasure()
    })
    resizeObserver.observe(el)
  }

  const raw = el.getBoundingClientRect()
  const pad = 6
  const left = Math.max(0, Math.round(raw.left - pad))
  const top = Math.max(0, Math.round(raw.top - pad))
  const right = Math.min(vw, Math.round(raw.right + pad))
  const bottom = Math.min(vh, Math.round(raw.bottom + pad))
  cutoutRect.value = {
    left,
    top,
    width: Math.max(24, right - left),
    height: Math.max(24, bottom - top),
    right,
    bottom,
  }
}

function scheduleMeasure() {
  if (typeof window === 'undefined') return
  if (measureRafId !== null) {
    window.cancelAnimationFrame(measureRafId)
  }
  measureRafId = window.requestAnimationFrame(() => {
    measureRafId = null
    measureSpotlightTarget()
  })
}

async function prepareAndMeasureCurrentStep(shouldFocusCard = false) {
  if (!props.open) return
  const step = currentStep.value
  if (step.id === 'import' || step.id === 'scenes') {
    emit('select-left-pane', step.id)
  } else if (step.requiresSidebar) {
    emit('ensure-sidebar-open')
  }
  await nextTick()
  const el = document.querySelector(step.targetSelector)
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  await nextTick()
  measureSpotlightTarget()
  if (typeof window !== 'undefined') {
    window.setTimeout(measureSpotlightTarget, 80)
    window.setTimeout(measureSpotlightTarget, 240)
  }
  if (shouldFocusCard) {
    await nextTick()
    measureCardDimensions()
    tourCardRef.value?.focus({ preventScroll: true })
  }
}

// 四周暗化不可选中遮罩矩形计算（上下左右四片拼合，避开中间高亮挖空区）
const dimMaskStyles = computed<Array<{ key: string; style: CSSProperties }>>(() => {
  const c = cutoutRect.value
  const vw = viewportSize.value.width
  const vh = viewportSize.value.height
  if (!c) {
    return [
      {
        key: 'full',
        style: { top: '0px', left: '0px', right: '0px', bottom: '0px' },
      },
    ]
  }
  const topH = Math.max(0, c.top)
  const bottomTop = Math.min(vh, c.bottom)
  const midH = Math.max(0, bottomTop - topH)
  const leftW = Math.max(0, c.left)
  const rightLeft = Math.min(vw, c.right)
  return [
    {
      key: 'top',
      style: { top: '0px', left: '0px', right: '0px', height: `${topH}px` },
    },
    {
      key: 'bottom',
      style: { top: `${bottomTop}px`, left: '0px', right: '0px', bottom: '0px' },
    },
    {
      key: 'left',
      style: { top: `${topH}px`, left: '0px', width: `${leftW}px`, height: `${midH}px` },
    },
    {
      key: 'right',
      style: { top: `${topH}px`, left: `${rightLeft}px`, right: '0px', height: `${midH}px` },
    },
  ]
})

const spotlightFrameStyle = computed<CSSProperties>(() => {
  const c = cutoutRect.value
  if (!c) return { display: 'none' }
  return {
    left: `${c.left}px`,
    top: `${c.top}px`,
    width: `${c.width}px`,
    height: `${c.height}px`,
  }
})

// 悬浮导览说明卡片定位：严格基于实际渲染尺寸夹紧至可视区域内
const cardPositionInfo = computed<{
  style: Record<string, string>
  arrowSide: 'left' | 'right' | 'top' | 'none'
}>(() => {
  const c = cutoutRect.value
  const vw = viewportSize.value.width
  const vh = viewportSize.value.height
  const cardW = Math.min(410, vw - 24)
  const cardH = Math.min(Math.max(200, measuredCardSize.value.height), Math.max(200, vh - 32))
  const maxSafeTop = Math.max(16, vh - cardH - 16)
  const gap = 16

  if (!c) {
    return {
      style: {
        left: `${Math.max(12, Math.round((vw - cardW) / 2))}px`,
        top: `${Math.max(16, Math.min(maxSafeTop, Math.round((vh - cardH) / 2)))}px`,
        width: `${cardW}px`,
      },
      arrowSide: 'none',
    }
  }

  const step = currentStep.value
  let left = 16
  let top = 16
  let arrowSide: 'left' | 'right' | 'top' | 'none' = 'none'

  if (step.placement === 'canvas-inside') {
    left = Math.max(12, Math.min(vw - cardW - 12, Math.round(c.left + (c.width - cardW) / 2)))
    const preferredTop = Math.round(c.top + Math.max(68, (c.height - cardH) / 2))
    top = Math.max(16, Math.min(maxSafeTop, Math.min(c.bottom - cardH - 16, preferredTop)))
    if (top < 16 || top > maxSafeTop) {
      top = Math.max(16, maxSafeTop)
    }
    arrowSide = 'top'
  } else if (step.placement === 'right') {
    if (vw - c.right >= cardW + gap + 12) {
      left = c.right + gap
      top = Math.max(16, Math.min(maxSafeTop, Math.round(c.top)))
      arrowSide = 'left'
    } else if (c.left >= cardW + gap + 12) {
      left = c.left - cardW - gap
      top = Math.max(16, Math.min(maxSafeTop, Math.round(c.top)))
      arrowSide = 'right'
    } else {
      left = Math.max(12, Math.round((vw - cardW) / 2))
      top = maxSafeTop
    }
  } else if (step.placement === 'left') {
    if (c.left >= cardW + gap + 12) {
      left = c.left - cardW - gap
      top = Math.max(16, Math.min(maxSafeTop, Math.round(c.top + 24)))
      arrowSide = 'right'
    } else if (vw - c.right >= cardW + gap + 12) {
      left = c.right + gap
      top = Math.max(16, Math.min(maxSafeTop, Math.round(c.top + 24)))
      arrowSide = 'left'
    } else {
      left = Math.max(12, Math.round((vw - cardW) / 2))
      top = 16
    }
  }

  return {
    style: {
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
      width: `${Math.round(cardW)}px`,
    },
    arrowSide,
  }
})

watch(
  () => tourCardRef.value,
  (cardEl) => {
    if (cardResizeObserver) {
      cardResizeObserver.disconnect()
      cardResizeObserver = null
    }
    if (cardEl && typeof ResizeObserver !== 'undefined') {
      cardResizeObserver = new ResizeObserver(() => {
        measureCardDimensions()
      })
      cardResizeObserver.observe(cardEl)
      void nextTick(measureCardDimensions)
    }
  },
)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      currentIndex.value = 0
      void prepareAndMeasureCurrentStep(true)
    } else {
      disconnectObserver()
      cutoutRect.value = null
    }
  },
  { immediate: true },
)

watch(
  () => currentIndex.value,
  () => {
    if (props.open) {
      void prepareAndMeasureCurrentStep(true)
    }
  },
)

function handleNext() {
  if (isLastStep.value) {
    emit('close')
    return
  }
  currentIndex.value += 1
}

function handlePrev() {
  if (currentIndex.value > 0) {
    currentIndex.value -= 1
  }
}

function handleEscapeKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.open) {
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleEscapeKey)
  window.addEventListener('resize', scheduleMeasure)
  window.addEventListener('scroll', scheduleMeasure, true)
})

onUnmounted(() => {
  disconnectObserver()
  if (cardResizeObserver) {
    cardResizeObserver.disconnect()
    cardResizeObserver = null
  }
  if (measureRafId !== null && typeof window !== 'undefined') {
    window.cancelAnimationFrame(measureRafId)
  }
  window.removeEventListener('keydown', handleEscapeKey)
  window.removeEventListener('resize', scheduleMeasure)
  window.removeEventListener('scroll', scheduleMeasure, true)
})
</script>

<template>
  <Teleport to="body">
    <template v-if="props.open">
      <!-- 除目标高光框选区外，其余四片区域渲染为偏暗不可选中且不可点击层 -->
      <div
        v-for="mask in dimMaskStyles"
        :key="mask.key"
        data-testid="tour-dim-mask"
        aria-hidden="true"
        :style="mask.style"
        class="fixed z-[120] bg-slate-950/60 backdrop-blur-[1px] select-none pointer-events-auto cursor-default transition-all duration-200"
        @mousedown.prevent.stop
        @click.prevent.stop
        @contextmenu.prevent.stop
      />

      <!-- 被聚焦区域的清晰高光框线（不遮挡也不阻断视觉审阅） -->
      <div
        data-testid="tour-spotlight-frame"
        aria-hidden="true"
        :style="spotlightFrameStyle"
        class="fixed z-[125] pointer-events-none rounded-2xl border-2 border-primary shadow-[0_0_0_2px_rgba(96,165,250,0.45),0_0_32px_rgba(59,130,246,0.38)] transition-all duration-250"
      />

      <!-- 依附于引导目标旁的浮层导览气泡卡（主站 glass-modal 风格） -->
      <div
        ref="tourCardRef"
        data-testid="studio-tour-card"
        role="dialog"
        tabindex="-1"
        aria-modal="false"
        aria-label="XCWeb UI 工坊新手引导"
        aria-labelledby="studio-tour-title"
        :style="cardPositionInfo.style"
        class="fixed z-[130] max-h-[calc(100vh-32px)] overflow-y-auto rounded-2xl glass-modal border-primary/45 shadow-2xl flex flex-col transition-all duration-200 outline-none focus:outline-none"
      >
        <!-- 顶栏 -->
        <div class="px-5 py-3.5 rounded-t-2xl border-b border-subtle bg-elevated/65 flex items-center justify-between gap-3 relative z-10">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-primary/20 border border-primary/40 flex items-center justify-center shrink-0">
              <FolderUp v-if="currentIndex === 0" class="w-5 h-5 text-primary-light" />
              <Layers v-else-if="currentIndex === 1" class="w-5 h-5 text-cyber-cyan" />
              <Box v-else-if="currentIndex === 2" class="w-5 h-5 text-emerald-400" />
              <Sparkles v-else class="w-5 h-5 text-indigo-400" />
            </div>
            <div class="min-w-0">
              <p class="text-xs font-mono text-cyber-cyan truncate">
                {{ currentStep.subtitle }}
              </p>
              <h2 id="studio-tour-title" class="text-lg font-semibold text-main truncate">
                {{ currentStep.title }}
              </h2>
            </div>
          </div>

          <button
            type="button"
            class="p-1.5 rounded-lg text-muted hover:text-main hover:bg-card transition-colors shrink-0 border-0 outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
            aria-label="关闭使用引导"
            @click="emit('close')"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <!-- 步骤正文 -->
        <div class="p-5 space-y-4 relative z-10">
          <p class="text-[15px] text-sub leading-relaxed">
            {{ currentStep.description }}
          </p>

          <!-- 进度圆点 -->
          <div class="flex items-center justify-center gap-2 pt-0.5">
            <button
              v-for="(step, idx) in STEPS"
              :key="step.id"
              type="button"
              class="h-2 rounded-full transition-all border-0 outline-none focus:outline-none"
              :class="
                idx === currentIndex
                  ? 'w-7 bg-primary'
                  : 'w-2 bg-subtle hover:bg-muted'
              "
              :aria-label="`切换到第 ${idx + 1} 步`"
              @click="currentIndex = idx"
            />
          </div>
        </div>

        <!-- 底部导航按钮 -->
        <div class="px-5 py-3.5 rounded-b-2xl border-t border-subtle bg-elevated/45 flex items-center justify-between gap-3 relative z-10">
          <button
            type="button"
            class="px-3.5 py-2 rounded-xl text-sm text-muted hover:text-main hover:bg-elevated transition-colors border-0 outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
            @click="emit('close')"
          >
            跳过引导
          </button>

          <div class="flex items-center gap-2">
            <button
              v-if="!isFirstStep"
              type="button"
              class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-medium bg-card hover:bg-elevated border border-subtle text-main transition-colors outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
              @click="handlePrev"
            >
              <ArrowLeft class="w-4 h-4" />
              <span>上一步</span>
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-sm font-semibold cyber-btn-primary border-0 outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
              @click="handleNext"
            >
              <span>{{ isLastStep ? '开始体验' : '下一步' }}</span>
              <ArrowRight v-if="!isLastStep" class="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </template>
  </Teleport>
</template>
