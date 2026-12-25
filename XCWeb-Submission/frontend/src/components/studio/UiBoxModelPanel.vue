<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import {
  AlertTriangle,
  Box,
  Check,
  ChevronRight,
  Globe,
  Layers,
  MousePointerClick,
  Move,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  Type,
} from 'lucide-vue-next'
import { useUiStudioStore } from '@/stores/uiStudioStore'
import { normalizeCssPropertyName } from '@/utils/uiStudioPatch'

const emit = defineEmits<{
  (e: 'open-api-tab'): void
}>()

type BoxUnit = 'px' | 'rem' | '%' | 'auto'

interface BoxCellMeta {
  prop: string
  label: string
}

const store = useUiStudioStore()

const boxUnit = ref<BoxUnit>('px')
const activeBoxProp = ref<string>('padding-top')

// 内联输入编辑状态
const editingProp = ref<string | null>(null)
const editingText = ref<string>('')
const inlineInputRef = ref<HTMLInputElement | null>(null)

// 横拖数字状态
const activeScrub = ref<{
  prop: string
  startX: number
  startNum: number
  unit: 'px' | 'rem' | '%'
  moved: boolean
  lastFormatted: string
} | null>(null)

// 自由位移模式内部状态
const offsetPositionType = ref<'relative' | 'absolute'>('relative')
const offsetX = ref<number>(0)
const offsetY = ref<number>(0)
const offsetTop = ref<string>('0px')
const offsetLeft = ref<string>('0px')

// 元素文字直接编辑状态
const elementTextDraft = ref<string>('')
const committedElementText = ref<string>('')
const isSavingElementText = ref<boolean>(false)
const isTextInputFocused = ref<boolean>(false)
const textEditError = ref<string>('')

const selected = computed(() => store.selectedElement)
const apiCalls = computed(() => store.selectedElementApiCalls)

// 查找当前元素在 overrideRules 中的实时规则
const currentElementOverrideStyles = computed<Record<string, string>>(() => {
  if (!selected.value) return {}
  const key = `${selected.value.selector}@@`
  const rule = store.overrideRules.find((r) => r.key === key)
  return rule?.styles ?? {}
})

// 推导直系父容器选择器（用于 Flex/Grid 父容器流式上下文调节）
const parentTargetSelector = computed<string>(() => {
  if (!selected.value) return ''
  const sel = selected.value.selector.trim()
  const idx = sel.lastIndexOf(' > ')
  if (idx > 0) {
    return sel.slice(0, idx).trim()
  }
  const parentTag = selected.value.parentLayout.tagName || '*'
  return `${parentTag}:has(> ${sel})`
})

const currentParentOverrideStyles = computed<Record<string, string>>(() => {
  if (!parentTargetSelector.value) return {}
  const key = `${parentTargetSelector.value}@@`
  const rule = store.overrideRules.find((r) => r.key === key)
  return rule?.styles ?? {}
})

const isParentFlexOrGrid = computed<boolean>(() => {
  const disp = (selected.value?.parentLayout.display || '').toLowerCase()
  return disp.includes('flex') || disp.includes('grid')
})

const isParentFlex = computed<boolean>(() => {
  const disp = (selected.value?.parentLayout.display || '').toLowerCase()
  return disp.includes('flex')
})

const hasElementOverrides = computed<boolean>(
  () => Object.keys(currentElementOverrideStyles.value).length > 0,
)

function toCamelProp(kebab: string): string {
  return kebab.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())
}

function getEffectiveStyleValue(kebabProp: string): string {
  const norm = normalizeCssPropertyName(kebabProp)
  const over = currentElementOverrideStyles.value[norm]
  if (over !== undefined) return over
  if (!selected.value) return ''

  const bm = selected.value.boxModel
  if (norm === 'margin-top') return bm.margin.top
  if (norm === 'margin-right') return bm.margin.right
  if (norm === 'margin-bottom') return bm.margin.bottom
  if (norm === 'margin-left') return bm.margin.left
  if (norm === 'border-top-width') return bm.border.top
  if (norm === 'border-right-width') return bm.border.right
  if (norm === 'border-bottom-width') return bm.border.bottom
  if (norm === 'border-left-width') return bm.border.left
  if (norm === 'padding-top') return bm.padding.top
  if (norm === 'padding-right') return bm.padding.right
  if (norm === 'padding-bottom') return bm.padding.bottom
  if (norm === 'padding-left') return bm.padding.left
  if (norm === 'width') return bm.width
  if (norm === 'height') return bm.height

  const camel = toCamelProp(norm)
  return selected.value.computedStyles[camel] || ''
}

function getParentStyleValue(kebabProp: string): string {
  const norm = normalizeCssPropertyName(kebabProp)
  const over = currentParentOverrideStyles.value[norm]
  if (over !== undefined) return over
  if (!selected.value) return ''
  const pl = selected.value.parentLayout
  if (norm === 'gap') return pl.gap === 'normal' ? '0px' : pl.gap
  if (norm === 'flex-direction') return pl.flexDirection || 'row'
  if (norm === 'justify-content') return pl.justifyContent || 'flex-start'
  if (norm === 'align-items') return pl.alignItems || 'stretch'
  return ''
}

function parseNumericWithUnit(raw: string): { num: number; unit: BoxUnit } {
  const s = (raw || '').trim().toLowerCase()
  if (!s || s === 'auto' || s === 'none' || s === 'normal') {
    return { num: 0, unit: s === 'auto' ? 'auto' : 'px' }
  }
  const m = /^(-?\d+(?:\.\d+)?)(px|rem|%)?$/.exec(s)
  if (!m) {
    const parsed = Number.parseFloat(s)
    return { num: Number.isFinite(parsed) ? parsed : 0, unit: 'px' }
  }
  const unit = (m[2] as BoxUnit | undefined) || 'px'
  return { num: Number.parseFloat(m[1]), unit }
}

function formatBoxCellDisplay(prop: string): string {
  const raw = getEffectiveStyleValue(prop)
  if (!raw || raw === 'auto') return raw === 'auto' ? 'auto' : '0'
  const m = /^(-?\d+(?:\.\d+)?)(px|rem|%)?$/i.exec(raw.trim())
  if (!m) return raw
  const num = Number.parseFloat(m[1])
  const rounded = Math.round(num * 10) / 10
  const unit = (m[2] || 'px').toLowerCase()
  return unit === 'px' ? `${rounded}` : `${rounded}${unit}`
}

function cssColorToHex(raw: string, fallback: string): string {
  const s = (raw || '').trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/i.test(s)) return s
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s)
  if (rgbMatch) {
    const toHex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')
    return `#${toHex(Number(rgbMatch[1]))}${toHex(Number(rgbMatch[2]))}${toHex(Number(rgbMatch[3]))}`
  }
  return fallback
}

function parseTransformTranslate(transformStr: string): { x: number; y: number } {
  const raw = (transformStr || '').trim()
  if (!raw || raw === 'none') return { x: 0, y: 0 }

  const translateMatch = /translate\(\s*(-?\d+(?:\.\d+)?)px(?:\s*,\s*(-?\d+(?:\.\d+)?)px)?\s*\)/i.exec(raw)
  if (translateMatch) {
    return {
      x: Math.round(Number.parseFloat(translateMatch[1]) || 0),
      y: Math.round(Number.parseFloat(translateMatch[2] || '0') || 0),
    }
  }

  const matrixMatch = /matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/i.exec(
    raw,
  )
  if (matrixMatch) {
    return {
      x: Math.round(Number.parseFloat(matrixMatch[1]) || 0),
      y: Math.round(Number.parseFloat(matrixMatch[2]) || 0),
    }
  }
  return { x: 0, y: 0 }
}

// 同步自由位移面板状态
watch(
  () => [selected.value?.selector, currentElementOverrideStyles.value.transform, currentElementOverrideStyles.value.position] as const,
  () => {
    if (!selected.value) return
    const pos = getEffectiveStyleValue('position').toLowerCase()
    offsetPositionType.value = pos === 'absolute' ? 'absolute' : 'relative'
    const tr = parseTransformTranslate(getEffectiveStyleValue('transform'))
    offsetX.value = tr.x
    offsetY.value = tr.y
    offsetTop.value = getEffectiveStyleValue('top') || '0px'
    offsetLeft.value = getEffectiveStyleValue('left') || '0px'
  },
  { immediate: true },
)

// 同步当前选中元素的可编辑文本
watch(
  () => [selected.value?.xcNodeId, selected.value?.selector, selected.value?.fullText] as const,
  ([nextNodeId, nextSel, nextFull], oldTuple) => {
    const [prevNodeId, prevSel] = oldTuple || []
    const isSameElement = nextNodeId === prevNodeId && nextSel === prevSel
    if (!selected.value) {
      elementTextDraft.value = ''
      committedElementText.value = ''
      textEditError.value = ''
      return
    }
    const nextVal = nextFull ?? selected.value.textPreview ?? ''
    if (!isSameElement) {
      elementTextDraft.value = nextVal
      committedElementText.value = nextVal
      textEditError.value = ''
    } else if (!isTextInputFocused.value) {
      elementTextDraft.value = nextVal
      committedElementText.value = nextVal
    }
  },
  { immediate: true },
)

function handleElementTextInput() {
  if (!selected.value) return
  textEditError.value = ''
  store.previewElementTextLive({
    selector: selected.value.selector,
    xcNodeId: selected.value.xcNodeId,
    text: elementTextDraft.value,
  })
}

async function commitElementText() {
  if (!selected.value || isSavingElementText.value) return
  if (elementTextDraft.value === committedElementText.value) return
  isSavingElementText.value = true
  textEditError.value = ''
  try {
    const res = await store.applyManualTextChange({
      selector: selected.value.selector,
      xcNodeId: selected.value.xcNodeId,
      text: elementTextDraft.value,
    })
    if (res.ok) {
      committedElementText.value = elementTextDraft.value
    } else {
      textEditError.value = res.error || '未能保存到 HTML 源码'
    }
  } finally {
    isSavingElementText.value = false
  }
}

function applyStyle(prop: string, value: string, recordSnapshot: boolean, summary?: string) {
  if (!selected.value) return
  store.applyManualStyleChange({
    selector: selected.value.selector,
    xcNodeId: selected.value.xcNodeId,
    styles: { [prop]: value },
    recordSnapshot,
    summary,
  })
}

function applyParentStyle(prop: string, value: string, recordSnapshot: boolean, summary?: string) {
  if (!parentTargetSelector.value) return
  store.applyManualStyleChange({
    selector: parentTargetSelector.value,
    styles: { [prop]: value },
    recordSnapshot,
    summary,
  })
}

function normalizeUserCssDimension(rawInput: string, fallbackUnit: BoxUnit): string {
  const trimmed = rawInput.trim()
  if (!trimmed) return ''
  if (/^(auto|inherit|initial|unset|none|fit-content|max-content|min-content)$/i.test(trimmed)) {
    return trimmed.toLowerCase()
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const unit = fallbackUnit === 'auto' ? 'px' : fallbackUnit
    return `${trimmed}${unit}`
  }
  return trimmed
}

function handleBoxUnitChange(nextUnit: BoxUnit) {
  boxUnit.value = nextUnit
  if (!selected.value || !activeBoxProp.value) return

  if (nextUnit === 'auto') {
    const supportsAuto =
      activeBoxProp.value === 'width' ||
      activeBoxProp.value === 'height' ||
      activeBoxProp.value.startsWith('margin-')
    if (supportsAuto) {
      applyStyle(
        activeBoxProp.value,
        'auto',
        true,
        `设置 ${activeBoxProp.value}: auto (${selected.value.selector})`,
      )
    }
    return
  }

  const parsed = parseNumericWithUnit(getEffectiveStyleValue(activeBoxProp.value))
  const nextVal = `${Math.round(parsed.num * 10) / 10}${nextUnit}`
  applyStyle(
    activeBoxProp.value,
    nextVal,
    true,
    `切换 ${activeBoxProp.value} 为 ${nextVal}`,
  )
}

function startBoxCellPointerDown(e: PointerEvent, prop: string) {
  if (!selected.value || e.button !== 0) return
  e.preventDefault()
  activeBoxProp.value = prop

  const raw = getEffectiveStyleValue(prop)
  const parsed = parseNumericWithUnit(raw)
  const effectiveUnit: 'px' | 'rem' | '%' =
    boxUnit.value === 'auto'
      ? parsed.unit === 'auto'
        ? 'px'
        : parsed.unit
      : boxUnit.value

  activeScrub.value = {
    prop,
    startX: e.clientX,
    startNum: parsed.num,
    unit: effectiveUnit,
    moved: false,
    lastFormatted: raw,
  }

  window.addEventListener('pointermove', onScrubPointerMove)
  window.addEventListener('pointerup', onScrubPointerUp)
  window.addEventListener('pointercancel', onScrubPointerUp)
}

function onScrubPointerMove(e: PointerEvent) {
  const scrub = activeScrub.value
  if (!scrub || !selected.value) return
  const dx = e.clientX - scrub.startX
  if (!scrub.moved && Math.abs(dx) < 3) return
  scrub.moved = true

  const delta = scrub.unit === 'rem' ? Math.round((dx / 12) * 10) / 10 : Math.round(dx)
  let nextNum = Math.round((scrub.startNum + delta) * 10) / 10
  if (!scrub.prop.startsWith('margin-')) {
    nextNum = Math.max(0, nextNum)
  }

  const formatted = `${nextNum}${scrub.unit}`
  scrub.lastFormatted = formatted
  applyStyle(scrub.prop, formatted, false)
}

function onScrubPointerUp() {
  window.removeEventListener('pointermove', onScrubPointerMove)
  window.removeEventListener('pointerup', onScrubPointerUp)
  window.removeEventListener('pointercancel', onScrubPointerUp)

  const scrub = activeScrub.value
  activeScrub.value = null
  if (!scrub || !selected.value) return

  if (scrub.moved) {
    applyStyle(
      scrub.prop,
      scrub.lastFormatted,
      true,
      `拖动盒模型 ${scrub.prop}: ${scrub.lastFormatted}`,
    )
    return
  }

  // 未发生拖动：打开当前数值格子的内联编辑框
  openInlineEditor(scrub.prop)
}

function openInlineEditor(prop: string) {
  activeBoxProp.value = prop
  editingProp.value = prop
  editingText.value = getEffectiveStyleValue(prop) || '0px'
  void nextTick(() => {
    inlineInputRef.value?.focus()
    inlineInputRef.value?.select()
  })
}

function handleInlineInput() {
  if (!editingProp.value) return
  const formatted = normalizeUserCssDimension(editingText.value, boxUnit.value)
  if (formatted) {
    applyStyle(editingProp.value, formatted, false)
  }
}

function commitInlineEdit() {
  const prop = editingProp.value
  if (!prop || !selected.value) {
    editingProp.value = null
    return
  }
  const formatted = normalizeUserCssDimension(editingText.value, boxUnit.value)
  editingProp.value = null
  if (formatted) {
    applyStyle(prop, formatted, true, `修改 ${prop}: ${formatted}`)
  }
}

function cancelInlineEdit() {
  editingProp.value = null
}

// 高频样式输入与滑块绑定
const widthVal = computed(() => getEffectiveStyleValue('width') || 'auto')
const maxWidthVal = computed(() => getEffectiveStyleValue('max-width') || 'none')
const heightVal = computed(() => getEffectiveStyleValue('height') || 'auto')
const borderRadiusVal = computed(() => getEffectiveStyleValue('border-radius') || '0px')
const borderRadiusNum = computed(() =>
  Math.max(0, Math.min(80, Math.round(parseNumericWithUnit(borderRadiusVal.value).num))),
)
const fontSizeVal = computed(() => getEffectiveStyleValue('font-size') || '16px')
const fontSizeNum = computed(() =>
  Math.max(10, Math.min(72, Math.round(parseNumericWithUnit(fontSizeVal.value).num || 16))),
)
const colorVal = computed(() => getEffectiveStyleValue('color') || '#ffffff')
const colorHex = computed(() => cssColorToHex(colorVal.value, '#ffffff'))
const bgColorVal = computed(() => getEffectiveStyleValue('background-color') || 'transparent')
const bgColorHex = computed(() => cssColorToHex(bgColorVal.value, '#1e293b'))

// 父容器布局绑定
const parentGapVal = computed(() => getParentStyleValue('gap') || '0px')
const parentGapNum = computed(() =>
  Math.max(0, Math.min(80, Math.round(parseNumericWithUnit(parentGapVal.value).num))),
)
const parentFlexDir = computed(() => getParentStyleValue('flex-direction') || 'row')
const parentJustify = computed(() => getParentStyleValue('justify-content') || 'flex-start')
const parentAlign = computed(() => getParentStyleValue('align-items') || 'stretch')

function handleDimTextChange(prop: string, e: Event, commit: boolean) {
  const val = (e.target as HTMLInputElement).value
  const normalized = normalizeUserCssDimension(val, boxUnit.value)
  if (!normalized && commit) return
  if (normalized) {
    applyStyle(prop, normalized, commit, commit ? `调整 ${prop}: ${normalized}` : undefined)
  }
}

function handleRangeChange(prop: string, e: Event, commit: boolean) {
  const num = (e.target as HTMLInputElement).value
  const val = `${num}px`
  applyStyle(prop, val, commit, commit ? `调整 ${prop}: ${val}` : undefined)
}

function handleColorInput(prop: string, e: Event, commit: boolean) {
  const val = (e.target as HTMLInputElement).value
  applyStyle(prop, val, commit, commit ? `调整 ${prop}: ${val}` : undefined)
}

function handleParentRangeGap(e: Event, commit: boolean) {
  const num = (e.target as HTMLInputElement).value
  const val = `${num}px`
  applyParentStyle('gap', val, commit, commit ? `调整父容器 gap: ${val}` : undefined)
}

function handleParentSelectChange(prop: string, e: Event) {
  const val = (e.target as HTMLSelectElement).value
  applyParentStyle(prop, val, true, `调整父容器 ${prop}: ${val}`)
}

// 自由位移模式调节
function applyOffsetTransform(commit: boolean) {
  if (!selected.value) return
  const styles: Record<string, string> = {
    position: offsetPositionType.value,
    transform: `translate(${offsetX.value}px, ${offsetY.value}px)`,
  }
  if (offsetPositionType.value === 'absolute') {
    styles.top = offsetTop.value || '0px'
    styles.left = offsetLeft.value || '0px'
  }
  store.applyManualStyleChange({
    selector: selected.value.selector,
    xcNodeId: selected.value.xcNodeId,
    styles,
    recordSnapshot: commit,
    summary: commit
      ? `自由位移调整 (${offsetPositionType.value})：${selected.value.selector}`
      : undefined,
  })
}

function handleOffsetTypeChange(nextType: 'relative' | 'absolute') {
  offsetPositionType.value = nextType
  applyOffsetTransform(true)
}

function clearOffsetAndReturnFlow() {
  if (!selected.value) return
  offsetX.value = 0
  offsetY.value = 0
  store.applyManualStyleChange({
    selector: selected.value.selector,
    xcNodeId: selected.value.xcNodeId,
    styles: {
      transform: '',
      position: '',
      top: '',
      left: '',
    },
    recordSnapshot: true,
    summary: `清除自由位移并恢复流式定位：${selected.value.selector}`,
  })
  store.setPositionMode('flow')
}

function resetElementOverrides() {
  if (!selected.value) return
  const cleared: Record<string, string> = {}
  for (const prop of Object.keys(currentElementOverrideStyles.value)) {
    cleared[prop] = ''
  }
  if (Object.keys(cleared).length === 0) return
  store.applyManualStyleChange({
    selector: selected.value.selector,
    xcNodeId: selected.value.xcNodeId,
    styles: cleared,
    recordSnapshot: true,
    summary: `重置元素手动样式：${selected.value.selector}`,
  })
  offsetX.value = 0
  offsetY.value = 0
  store.setPositionMode('flow')
}

const MARGIN_SIDES: Record<'top' | 'right' | 'bottom' | 'left', BoxCellMeta> = {
  top: { prop: 'margin-top', label: '上外边距' },
  right: { prop: 'margin-right', label: '右外边距' },
  bottom: { prop: 'margin-bottom', label: '下外边距' },
  left: { prop: 'margin-left', label: '左外边距' },
}

const BORDER_SIDES: Record<'top' | 'right' | 'bottom' | 'left', BoxCellMeta> = {
  top: { prop: 'border-top-width', label: '上边框' },
  right: { prop: 'border-right-width', label: '右边框' },
  bottom: { prop: 'border-bottom-width', label: '下边框' },
  left: { prop: 'border-left-width', label: '左边框' },
}

const PADDING_SIDES: Record<'top' | 'right' | 'bottom' | 'left', BoxCellMeta> = {
  top: { prop: 'padding-top', label: '上内边距' },
  right: { prop: 'padding-right', label: '右内边距' },
  bottom: { prop: 'padding-bottom', label: '下内边距' },
  left: { prop: 'padding-left', label: '左内边距' },
}

onUnmounted(() => {
  window.removeEventListener('pointermove', onScrubPointerMove)
  window.removeEventListener('pointerup', onScrubPointerUp)
  window.removeEventListener('pointercancel', onScrubPointerUp)
})
</script>

<template>
  <div class="h-full overflow-y-auto bg-transparent divide-y divide-subtle">
    <!-- 空状态引导 -->
    <div
      v-if="!selected"
      class="px-5 py-12 text-center space-y-3.5"
    >
      <div
        class="w-12 h-12 rounded-xl mx-auto flex items-center justify-center bg-primary/15 text-primary-light border border-primary/30"
      >
        <MousePointerClick class="w-6 h-6" />
      </div>
      <div class="space-y-1.5">
        <h3 class="text-base font-semibold text-main">尚未选中元素</h3>
        <p class="text-sm text-sub leading-relaxed">
          点击画布中的任意组件即可编辑文字、盒模型样式或跳转查看接口。
        </p>
      </div>
      <button
        v-if="store.interactionMode !== 'inspect'"
        type="button"
        class="px-4 py-2 rounded-lg text-sm font-medium cyber-btn-primary"
        @click="store.setInteractionMode('inspect')"
      >
        开启元素拾取
      </button>
    </div>

    <!-- 已选中元素控制区（扁平细线分层） -->
    <template v-else>
      <!-- 目标元素信息头 -->
      <div class="px-4 py-3 space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span
              class="px-1.5 py-0.5 rounded bg-primary/20 text-primary-light text-xs font-mono font-semibold shrink-0"
            >
              &lt;{{ selected.tagName }}&gt;
            </span>
            <span class="text-sm font-mono text-main truncate" :title="selected.selector">
              {{ selected.selector }}
            </span>
          </div>
          <button
            v-if="hasElementOverrides"
            type="button"
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs text-sub hover:text-rose-500 hover:bg-elevated border border-subtle transition-colors shrink-0"
            title="重置元素手动样式"
            @click="resetElementOverrides"
          >
            <RotateCcw class="w-3.5 h-3.5" />
            <span>重置</span>
          </button>
        </div>

        <div class="flex items-center justify-between text-xs text-muted font-mono">
          <span>
            {{ Math.round(selected.rect.width) }} x {{ Math.round(selected.rect.height) }} px
          </span>
          <span>{{ selected.computedStyles.display || 'block' }}</span>
        </div>
      </div>

      <!-- 元素文字直接编辑区 -->
      <section
        v-if="selected.isTextEditable !== false"
        aria-label="元素文字编辑"
        class="px-4 py-3.5 space-y-2.5"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-sm font-semibold text-main">
            <Type class="w-4 h-4 text-cyber-cyan shrink-0" />
            <span>元素文字</span>
          </div>
          <button
            type="button"
            data-testid="save-element-text-btn"
            :disabled="isSavingElementText || elementTextDraft === committedElementText"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-semibold transition-all disabled:opacity-45"
            :class="
              elementTextDraft !== committedElementText
                ? 'cyber-btn-primary'
                : 'bg-elevated/75 border border-subtle text-sub'
            "
            @mousedown.prevent
            @click="commitElementText"
          >
            <Check class="w-3.5 h-3.5" />
            <span>{{ isSavingElementText ? '保存中...' : '保存文字' }}</span>
          </button>
        </div>

        <textarea
          v-model="elementTextDraft"
          data-testid="element-text-input"
          aria-label="编辑选中元素文字"
          rows="2"
          placeholder="输入新文字即可实时预览..."
          class="w-full px-3 py-2 rounded-xl bg-elevated/70 border border-subtle text-sm text-main placeholder:text-muted focus:outline-none focus:border-primary/60 resize-y leading-relaxed"
          @focus="isTextInputFocused = true"
          @blur="isTextInputFocused = false; commitElementText()"
          @input="handleElementTextInput"
          @keydown.ctrl.enter.prevent="commitElementText"
          @keydown.meta.enter.prevent="commitElementText"
        />

        <p v-if="textEditError" class="text-xs text-rose-400">
          {{ textEditError }}
        </p>
      </section>

      <!-- 单行接口摘要入口（点击跳转右侧「接口」独立 Tab，不挤压盒模型） -->
      <button
        type="button"
        data-testid="element-api-summary-bar"
        class="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-elevated/45 transition-colors text-left"
        @click="emit('open-api-tab')"
      >
        <div class="flex items-center gap-2 min-w-0">
          <Globe class="w-4 h-4 text-primary-light shrink-0" />
          <span class="text-sm font-medium text-main shrink-0">接口调用 ({{ apiCalls.length }})</span>
          <span
            v-if="apiCalls.length > 0"
            class="text-xs font-mono text-cyber-cyan truncate"
          >
            {{ apiCalls[0].method }} {{ apiCalls[0].url }}
          </span>
        </div>
        <span class="inline-flex items-center gap-1 text-xs text-sub shrink-0">
          <span>查看</span>
          <ChevronRight class="w-3.5 h-3.5" />
        </span>
      </button>

      <!-- 模式切换：流式盒模型 vs 自由位移 -->
      <div class="px-4 py-3">
        <div class="grid grid-cols-2 gap-1 p-1 rounded-xl bg-elevated/75 border border-subtle">
          <button
            type="button"
            class="flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition-all"
            :class="
              store.positionMode === 'flow'
                ? 'bg-card text-main border border-primary/35 shadow-sm'
                : 'border border-transparent text-sub hover:text-main'
            "
            @click="store.setPositionMode('flow')"
          >
            <Box class="w-4 h-4 text-primary-light" />
            <span>流式盒模型</span>
          </button>

          <button
            type="button"
            class="flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition-all"
            :class="
              store.positionMode === 'offset'
                ? 'bg-card text-main border border-amber-500/40 shadow-sm'
                : 'border border-transparent text-sub hover:text-main'
            "
            @click="store.setPositionMode('offset')"
          >
            <Move class="w-4 h-4 text-amber-500" />
            <span>自由位移</span>
          </button>
        </div>
      </div>

      <!-- 一、流式盒模型模式 (默认) -->
      <template v-if="store.positionMode === 'flow'">
        <!-- 四层同心 DevTools 交互盒模型图 -->
        <section aria-label="四层交互盒模型图" class="px-4 py-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm font-semibold text-main">盒模型调节</span>
            <select
              :value="boxUnit"
              aria-label="盒模型数值单位"
              class="studio-branded-select px-2.5 py-1 rounded-md border text-xs font-mono focus:outline-none"
              @change="handleBoxUnitChange(($event.target as HTMLSelectElement).value as BoxUnit)"
            >
              <option value="px">px</option>
              <option value="rem">rem</option>
              <option value="%">%</option>
              <option value="auto">auto</option>
            </select>
          </div>

          <!-- Margin 层 -->
          <div
            class="relative rounded-xl border border-amber-500/45 bg-amber-500/10 p-2 select-none overflow-hidden"
          >
            <span class="absolute left-2.5 top-1 text-[11px] font-mono uppercase studio-bm-margin">
              margin
            </span>

            <!-- Margin Top -->
            <div class="flex justify-center mb-1">
              <input
                v-if="editingProp === MARGIN_SIDES.top.prop"
                ref="inlineInputRef"
                v-model="editingText"
                :aria-label="MARGIN_SIDES.top.label"
                class="w-16 text-center text-xs font-mono bg-card border border-primary rounded px-1.5 py-0.5 text-main focus:outline-none"
                @input="handleInlineInput"
                @blur="commitInlineEdit"
                @keydown.enter.prevent="commitInlineEdit"
                @keydown.esc.prevent="cancelInlineEdit"
              />
              <button
                v-else
                type="button"
                :title="`${MARGIN_SIDES.top.label}：点击输入或左右拖动`"
                class="min-w-[42px] px-2 py-0.5 rounded text-xs font-mono studio-bm-margin hover:bg-amber-500/20 cursor-ew-resize"
                :class="activeBoxProp === MARGIN_SIDES.top.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                @pointerdown="startBoxCellPointerDown($event, MARGIN_SIDES.top.prop)"
              >
                {{ formatBoxCellDisplay(MARGIN_SIDES.top.prop) }}
              </button>
            </div>

            <div class="flex items-center gap-1">
              <!-- Margin Left -->
              <input
                v-if="editingProp === MARGIN_SIDES.left.prop"
                ref="inlineInputRef"
                v-model="editingText"
                :aria-label="MARGIN_SIDES.left.label"
                class="w-10 text-center text-xs font-mono bg-card border border-primary rounded px-1 py-0.5 text-main focus:outline-none"
                @input="handleInlineInput"
                @blur="commitInlineEdit"
                @keydown.enter.prevent="commitInlineEdit"
                @keydown.esc.prevent="cancelInlineEdit"
              />
              <button
                v-else
                type="button"
                :title="`${MARGIN_SIDES.left.label}：点击输入或左右拖动`"
                class="w-8 shrink-0 py-0.5 rounded text-xs font-mono studio-bm-margin hover:bg-amber-500/20 cursor-ew-resize"
                :class="activeBoxProp === MARGIN_SIDES.left.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                @pointerdown="startBoxCellPointerDown($event, MARGIN_SIDES.left.prop)"
              >
                {{ formatBoxCellDisplay(MARGIN_SIDES.left.prop) }}
              </button>

              <!-- Border 层 -->
              <div
                class="relative flex-1 min-w-0 rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-2"
              >
                <span class="absolute left-2 top-0.5 text-[11px] font-mono uppercase studio-bm-border">
                  border
                </span>

                <!-- Border Top -->
                <div class="flex justify-center mb-1">
                  <input
                    v-if="editingProp === BORDER_SIDES.top.prop"
                    ref="inlineInputRef"
                    v-model="editingText"
                    :aria-label="BORDER_SIDES.top.label"
                    class="w-14 text-center text-xs font-mono bg-card border border-primary rounded px-1.5 py-0.5 text-main focus:outline-none"
                    @input="handleInlineInput"
                    @blur="commitInlineEdit"
                    @keydown.enter.prevent="commitInlineEdit"
                    @keydown.esc.prevent="cancelInlineEdit"
                  />
                  <button
                    v-else
                    type="button"
                    :title="`${BORDER_SIDES.top.label}：点击输入或左右拖动`"
                    class="min-w-[36px] px-1.5 py-0.5 rounded text-xs font-mono studio-bm-border hover:bg-yellow-500/20 cursor-ew-resize"
                    :class="activeBoxProp === BORDER_SIDES.top.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                    @pointerdown="startBoxCellPointerDown($event, BORDER_SIDES.top.prop)"
                  >
                    {{ formatBoxCellDisplay(BORDER_SIDES.top.prop) }}
                  </button>
                </div>

                <div class="flex items-center gap-1">
                  <!-- Border Left -->
                  <input
                    v-if="editingProp === BORDER_SIDES.left.prop"
                    ref="inlineInputRef"
                    v-model="editingText"
                    :aria-label="BORDER_SIDES.left.label"
                    class="w-9 text-center text-xs font-mono bg-card border border-primary rounded px-1 py-0.5 text-main focus:outline-none"
                    @input="handleInlineInput"
                    @blur="commitInlineEdit"
                    @keydown.enter.prevent="commitInlineEdit"
                    @keydown.esc.prevent="cancelInlineEdit"
                  />
                  <button
                    v-else
                    type="button"
                    :title="`${BORDER_SIDES.left.label}：点击输入或左右拖动`"
                    class="w-7 shrink-0 rounded text-xs font-mono studio-bm-border hover:bg-yellow-500/20 cursor-ew-resize"
                    :class="activeBoxProp === BORDER_SIDES.left.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                    @pointerdown="startBoxCellPointerDown($event, BORDER_SIDES.left.prop)"
                  >
                    {{ formatBoxCellDisplay(BORDER_SIDES.left.prop) }}
                  </button>

                  <!-- Padding 层 -->
                  <div
                    class="relative flex-1 min-w-0 rounded-md border border-emerald-500/45 bg-emerald-500/10 p-1.5"
                  >
                    <span class="absolute left-1.5 top-0.5 text-[11px] font-mono uppercase studio-bm-padding">
                      padding
                    </span>

                    <!-- Padding Top -->
                    <div class="flex justify-center mb-1">
                      <input
                        v-if="editingProp === PADDING_SIDES.top.prop"
                        ref="inlineInputRef"
                        v-model="editingText"
                        :aria-label="PADDING_SIDES.top.label"
                        class="w-14 text-center text-xs font-mono bg-card border border-primary rounded px-1.5 py-0.5 text-main focus:outline-none"
                        @input="handleInlineInput"
                        @blur="commitInlineEdit"
                        @keydown.enter.prevent="commitInlineEdit"
                        @keydown.esc.prevent="cancelInlineEdit"
                      />
                      <button
                        v-else
                        type="button"
                        :title="`${PADDING_SIDES.top.label}：点击输入或左右拖动`"
                        class="min-w-[36px] px-1.5 py-0.5 rounded text-xs font-mono studio-bm-padding hover:bg-emerald-500/20 cursor-ew-resize"
                        :class="activeBoxProp === PADDING_SIDES.top.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                        @pointerdown="startBoxCellPointerDown($event, PADDING_SIDES.top.prop)"
                      >
                        {{ formatBoxCellDisplay(PADDING_SIDES.top.prop) }}
                      </button>
                    </div>

                    <div class="flex items-center gap-1">
                      <!-- Padding Left -->
                      <input
                        v-if="editingProp === PADDING_SIDES.left.prop"
                        ref="inlineInputRef"
                        v-model="editingText"
                        :aria-label="PADDING_SIDES.left.label"
                        class="w-9 text-center text-xs font-mono bg-card border border-primary rounded px-1 py-0.5 text-main focus:outline-none"
                        @input="handleInlineInput"
                        @blur="commitInlineEdit"
                        @keydown.enter.prevent="commitInlineEdit"
                        @keydown.esc.prevent="cancelInlineEdit"
                      />
                      <button
                        v-else
                        type="button"
                        :title="`${PADDING_SIDES.left.label}：点击输入或左右拖动`"
                        class="w-7 shrink-0 rounded text-xs font-mono studio-bm-padding hover:bg-emerald-500/20 cursor-ew-resize"
                        :class="activeBoxProp === PADDING_SIDES.left.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                        @pointerdown="startBoxCellPointerDown($event, PADDING_SIDES.left.prop)"
                      >
                        {{ formatBoxCellDisplay(PADDING_SIDES.left.prop) }}
                      </button>

                      <!-- Content 核心尺寸框 -->
                      <div
                        class="flex-1 rounded border border-primary/50 bg-primary/15 px-1.5 py-2 text-center flex items-center justify-center gap-1 min-w-0"
                      >
                        <input
                          v-if="editingProp === 'width'"
                          ref="inlineInputRef"
                          v-model="editingText"
                          aria-label="内容宽度"
                          class="w-16 text-center text-xs font-mono bg-card border border-primary rounded px-1 text-main focus:outline-none"
                          @input="handleInlineInput"
                          @blur="commitInlineEdit"
                          @keydown.enter.prevent="commitInlineEdit"
                          @keydown.esc.prevent="cancelInlineEdit"
                        />
                        <button
                          v-else
                          type="button"
                          title="内容宽度：点击输入或左右拖动"
                          class="px-1.5 py-0.5 rounded text-xs font-mono studio-bm-content hover:bg-primary/25 cursor-ew-resize truncate"
                          :class="activeBoxProp === 'width' ? 'ring-1 ring-primary bg-card/70' : ''"
                          @pointerdown="startBoxCellPointerDown($event, 'width')"
                        >
                          {{ formatBoxCellDisplay('width') }}
                        </button>

                        <span class="text-xs text-muted">x</span>

                        <input
                          v-if="editingProp === 'height'"
                          ref="inlineInputRef"
                          v-model="editingText"
                          aria-label="内容高度"
                          class="w-16 text-center text-xs font-mono bg-card border border-primary rounded px-1 text-main focus:outline-none"
                          @input="handleInlineInput"
                          @blur="commitInlineEdit"
                          @keydown.enter.prevent="commitInlineEdit"
                          @keydown.esc.prevent="cancelInlineEdit"
                        />
                        <button
                          v-else
                          type="button"
                          title="内容高度：点击输入或左右拖动"
                          class="px-1.5 py-0.5 rounded text-xs font-mono studio-bm-content hover:bg-primary/25 cursor-ew-resize truncate"
                          :class="activeBoxProp === 'height' ? 'ring-1 ring-primary bg-card/70' : ''"
                          @pointerdown="startBoxCellPointerDown($event, 'height')"
                        >
                          {{ formatBoxCellDisplay('height') }}
                        </button>
                      </div>

                      <!-- Padding Right -->
                      <input
                        v-if="editingProp === PADDING_SIDES.right.prop"
                        ref="inlineInputRef"
                        v-model="editingText"
                        :aria-label="PADDING_SIDES.right.label"
                        class="w-9 text-center text-xs font-mono bg-card border border-primary rounded px-1 py-0.5 text-main focus:outline-none"
                        @input="handleInlineInput"
                        @blur="commitInlineEdit"
                        @keydown.enter.prevent="commitInlineEdit"
                        @keydown.esc.prevent="cancelInlineEdit"
                      />
                      <button
                        v-else
                        type="button"
                        :title="`${PADDING_SIDES.right.label}：点击输入或左右拖动`"
                        class="w-7 shrink-0 rounded text-xs font-mono studio-bm-padding hover:bg-emerald-500/20 cursor-ew-resize"
                        :class="activeBoxProp === PADDING_SIDES.right.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                        @pointerdown="startBoxCellPointerDown($event, PADDING_SIDES.right.prop)"
                      >
                        {{ formatBoxCellDisplay(PADDING_SIDES.right.prop) }}
                      </button>
                    </div>

                    <!-- Padding Bottom -->
                    <div class="flex justify-center mt-1">
                      <input
                        v-if="editingProp === PADDING_SIDES.bottom.prop"
                        ref="inlineInputRef"
                        v-model="editingText"
                        :aria-label="PADDING_SIDES.bottom.label"
                        class="w-14 text-center text-xs font-mono bg-card border border-primary rounded px-1.5 py-0.5 text-main focus:outline-none"
                        @input="handleInlineInput"
                        @blur="commitInlineEdit"
                        @keydown.enter.prevent="commitInlineEdit"
                        @keydown.esc.prevent="cancelInlineEdit"
                      />
                      <button
                        v-else
                        type="button"
                        :title="`${PADDING_SIDES.bottom.label}：点击输入或左右拖动`"
                        class="min-w-[36px] px-1.5 py-0.5 rounded text-xs font-mono studio-bm-padding hover:bg-emerald-500/20 cursor-ew-resize"
                        :class="activeBoxProp === PADDING_SIDES.bottom.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                        @pointerdown="startBoxCellPointerDown($event, PADDING_SIDES.bottom.prop)"
                      >
                        {{ formatBoxCellDisplay(PADDING_SIDES.bottom.prop) }}
                      </button>
                    </div>
                  </div>

                  <!-- Border Right -->
                  <input
                    v-if="editingProp === BORDER_SIDES.right.prop"
                    ref="inlineInputRef"
                    v-model="editingText"
                    :aria-label="BORDER_SIDES.right.label"
                    class="w-9 text-center text-xs font-mono bg-card border border-primary rounded px-1 py-0.5 text-main focus:outline-none"
                    @input="handleInlineInput"
                    @blur="commitInlineEdit"
                    @keydown.enter.prevent="commitInlineEdit"
                    @keydown.esc.prevent="cancelInlineEdit"
                  />
                  <button
                    v-else
                    type="button"
                    :title="`${BORDER_SIDES.right.label}：点击输入或左右拖动`"
                    class="w-7 shrink-0 rounded text-xs font-mono studio-bm-border hover:bg-yellow-500/20 cursor-ew-resize"
                    :class="activeBoxProp === BORDER_SIDES.right.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                    @pointerdown="startBoxCellPointerDown($event, BORDER_SIDES.right.prop)"
                  >
                    {{ formatBoxCellDisplay(BORDER_SIDES.right.prop) }}
                  </button>
                </div>

                <!-- Border Bottom -->
                <div class="flex justify-center mt-1">
                  <input
                    v-if="editingProp === BORDER_SIDES.bottom.prop"
                    ref="inlineInputRef"
                    v-model="editingText"
                    :aria-label="BORDER_SIDES.bottom.label"
                    class="w-14 text-center text-xs font-mono bg-card border border-primary rounded px-1.5 py-0.5 text-main focus:outline-none"
                    @input="handleInlineInput"
                    @blur="commitInlineEdit"
                    @keydown.enter.prevent="commitInlineEdit"
                    @keydown.esc.prevent="cancelInlineEdit"
                  />
                  <button
                    v-else
                    type="button"
                    :title="`${BORDER_SIDES.bottom.label}：点击输入或左右拖动`"
                    class="min-w-[36px] px-1.5 py-0.5 rounded text-xs font-mono studio-bm-border hover:bg-yellow-500/20 cursor-ew-resize"
                    :class="activeBoxProp === BORDER_SIDES.bottom.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                    @pointerdown="startBoxCellPointerDown($event, BORDER_SIDES.bottom.prop)"
                  >
                    {{ formatBoxCellDisplay(BORDER_SIDES.bottom.prop) }}
                  </button>
                </div>
              </div>

              <!-- Margin Right -->
              <input
                v-if="editingProp === MARGIN_SIDES.right.prop"
                ref="inlineInputRef"
                v-model="editingText"
                :aria-label="MARGIN_SIDES.right.label"
                class="w-10 text-center text-xs font-mono bg-card border border-primary rounded px-1 py-0.5 text-main focus:outline-none"
                @input="handleInlineInput"
                @blur="commitInlineEdit"
                @keydown.enter.prevent="commitInlineEdit"
                @keydown.esc.prevent="cancelInlineEdit"
              />
              <button
                v-else
                type="button"
                :title="`${MARGIN_SIDES.right.label}：点击输入或左右拖动`"
                class="w-8 shrink-0 py-0.5 rounded text-xs font-mono studio-bm-margin hover:bg-amber-500/20 cursor-ew-resize"
                :class="activeBoxProp === MARGIN_SIDES.right.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                @pointerdown="startBoxCellPointerDown($event, MARGIN_SIDES.right.prop)"
              >
                {{ formatBoxCellDisplay(MARGIN_SIDES.right.prop) }}
              </button>
            </div>

            <!-- Margin Bottom -->
            <div class="flex justify-center mt-1">
              <input
                v-if="editingProp === MARGIN_SIDES.bottom.prop"
                ref="inlineInputRef"
                v-model="editingText"
                :aria-label="MARGIN_SIDES.bottom.label"
                class="w-16 text-center text-xs font-mono bg-card border border-primary rounded px-1.5 py-0.5 text-main focus:outline-none"
                @input="handleInlineInput"
                @blur="commitInlineEdit"
                @keydown.enter.prevent="commitInlineEdit"
                @keydown.esc.prevent="cancelInlineEdit"
              />
              <button
                v-else
                type="button"
                :title="`${MARGIN_SIDES.bottom.label}：点击输入或左右拖动`"
                class="min-w-[42px] px-2 py-0.5 rounded text-xs font-mono studio-bm-margin hover:bg-amber-500/20 cursor-ew-resize"
                :class="activeBoxProp === MARGIN_SIDES.bottom.prop ? 'ring-1 ring-primary bg-card/60' : ''"
                @pointerdown="startBoxCellPointerDown($event, MARGIN_SIDES.bottom.prop)"
              >
                {{ formatBoxCellDisplay(MARGIN_SIDES.bottom.prop) }}
              </button>
            </div>
          </div>
        </section>

        <!-- 高频尺寸与视觉样式调控区 -->
        <section
          aria-label="高频样式调控"
          class="px-4 py-3.5 space-y-3.5"
        >
          <div class="flex items-center gap-2 text-sm font-semibold text-main">
            <SlidersHorizontal class="w-4 h-4 text-primary-light" />
            <span>尺寸与外观</span>
          </div>

          <div class="grid grid-cols-3 gap-2.5">
            <label class="space-y-1">
              <span class="block text-xs text-muted font-mono">width</span>
              <input
                type="text"
                :value="widthVal"
                class="w-full px-2.5 py-1.5 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-primary"
                @input="handleDimTextChange('width', $event, false)"
                @change="handleDimTextChange('width', $event, true)"
              />
            </label>
            <label class="space-y-1">
              <span class="block text-xs text-muted font-mono">max-width</span>
              <input
                type="text"
                :value="maxWidthVal"
                class="w-full px-2.5 py-1.5 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-primary"
                @input="handleDimTextChange('max-width', $event, false)"
                @change="handleDimTextChange('max-width', $event, true)"
              />
            </label>
            <label class="space-y-1">
              <span class="block text-xs text-muted font-mono">height</span>
              <input
                type="text"
                :value="heightVal"
                class="w-full px-2.5 py-1.5 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-primary"
                @input="handleDimTextChange('height', $event, false)"
                @change="handleDimTextChange('height', $event, true)"
              />
            </label>
          </div>

          <!-- 圆角 -->
          <div class="space-y-1.5">
            <div class="flex items-center justify-between text-xs">
              <span class="text-muted font-mono">border-radius</span>
              <input
                type="text"
                :value="borderRadiusVal"
                aria-label="圆角数值"
                class="w-24 text-right px-2 py-1 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-primary"
                @change="handleDimTextChange('border-radius', $event, true)"
              />
            </div>
            <input
              type="range"
              min="0"
              max="64"
              step="1"
              :value="borderRadiusNum"
              aria-label="圆角滑块"
              class="w-full accent-primary cursor-pointer"
              @input="handleRangeChange('border-radius', $event, false)"
              @change="handleRangeChange('border-radius', $event, true)"
            />
          </div>

          <!-- 字号 -->
          <div class="space-y-1.5">
            <div class="flex items-center justify-between text-xs">
              <span class="text-muted font-mono">font-size</span>
              <input
                type="text"
                :value="fontSizeVal"
                aria-label="字号数值"
                class="w-24 text-right px-2 py-1 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-primary"
                @change="handleDimTextChange('font-size', $event, true)"
              />
            </div>
            <input
              type="range"
              min="10"
              max="64"
              step="1"
              :value="fontSizeNum"
              aria-label="字号滑块"
              class="w-full accent-primary cursor-pointer"
              @input="handleRangeChange('font-size', $event, false)"
              @change="handleRangeChange('font-size', $event, true)"
            />
          </div>

          <!-- 文字色与背景色 -->
          <div class="grid grid-cols-2 gap-2.5 pt-1">
            <div class="space-y-1.5">
              <span class="flex items-center gap-1.5 text-xs text-muted font-mono">
                <Palette class="w-3.5 h-3.5" />
                <span>color</span>
              </span>
              <div class="flex items-center gap-2">
                <input
                  type="color"
                  :value="colorHex"
                  aria-label="选择文字颜色"
                  class="w-8 h-8 rounded-lg cursor-pointer border border-subtle bg-transparent p-0.5 shrink-0"
                  @input="handleColorInput('color', $event, false)"
                  @change="handleColorInput('color', $event, true)"
                />
                <input
                  type="text"
                  :value="colorVal"
                  aria-label="文字颜色 CSS 值"
                  class="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-primary"
                  @change="handleColorInput('color', $event, true)"
                />
              </div>
            </div>

            <div class="space-y-1.5">
              <div class="flex items-center justify-between text-xs text-muted font-mono">
                <span>background</span>
                <button
                  type="button"
                  class="text-xs px-1.5 py-0.5 rounded bg-card/80 border border-subtle text-sub hover:text-primary-light"
                  @click="applyStyle('background-color', 'transparent', true, '设背景为透明')"
                >
                  透明
                </button>
              </div>
              <div class="flex items-center gap-2">
                <input
                  type="color"
                  :value="bgColorHex"
                  aria-label="选择背景颜色"
                  class="w-8 h-8 rounded-lg cursor-pointer border border-subtle bg-transparent p-0.5 shrink-0"
                  @input="handleColorInput('background-color', $event, false)"
                  @change="handleColorInput('background-color', $event, true)"
                />
                <input
                  type="text"
                  :value="bgColorVal"
                  aria-label="背景颜色 CSS 值"
                  class="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-primary"
                  @change="handleColorInput('background-color', $event, true)"
                />
              </div>
            </div>
          </div>
        </section>

        <!-- 父容器流式排版上下文区（当父容器为 flex / grid 时自动点亮） -->
        <section
          v-if="isParentFlexOrGrid"
          aria-label="父容器流式排版上下文"
          class="px-4 py-3.5 bg-cyber-cyan/5 space-y-3"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 text-sm font-semibold text-cyber-cyan">
              <Layers class="w-4 h-4" />
              <span>父容器排版</span>
            </div>
            <span class="px-2 py-0.5 rounded bg-cyber-cyan/15 text-cyber-cyan text-xs font-mono">
              {{ selected.parentLayout.display }}
            </span>
          </div>

          <!-- gap -->
          <div class="space-y-1">
            <div class="flex items-center justify-between text-xs">
              <span class="text-muted font-mono">gap</span>
              <span class="text-xs font-mono text-main">{{ parentGapVal }}</span>
            </div>
            <input
              type="range"
              min="0"
              max="64"
              step="2"
              :value="parentGapNum"
              aria-label="父容器 gap 间距"
              class="w-full accent-cyan-400 cursor-pointer"
              @input="handleParentRangeGap($event, false)"
              @change="handleParentRangeGap($event, true)"
            />
          </div>

          <div class="grid grid-cols-1 gap-2.5">
            <label v-if="isParentFlex" class="flex items-center justify-between gap-2 text-xs">
              <span class="text-muted font-mono">flex-direction</span>
              <select
                :value="parentFlexDir"
                class="studio-branded-select w-40 px-2.5 py-1.5 rounded-lg border text-xs font-mono focus:outline-none"
                @change="handleParentSelectChange('flex-direction', $event)"
              >
                <option value="row">row</option>
                <option value="column">column</option>
                <option value="row-reverse">row-reverse</option>
                <option value="column-reverse">column-reverse</option>
              </select>
            </label>

            <label class="flex items-center justify-between gap-2 text-xs">
              <span class="text-muted font-mono">justify-content</span>
              <select
                :value="parentJustify"
                class="studio-branded-select w-40 px-2.5 py-1.5 rounded-lg border text-xs font-mono focus:outline-none"
                @change="handleParentSelectChange('justify-content', $event)"
              >
                <option value="flex-start">flex-start</option>
                <option value="center">center</option>
                <option value="flex-end">flex-end</option>
                <option value="space-between">space-between</option>
                <option value="space-around">space-around</option>
                <option value="space-evenly">space-evenly</option>
                <option value="start">start</option>
                <option value="end">end</option>
              </select>
            </label>

            <label class="flex items-center justify-between gap-2 text-xs">
              <span class="text-muted font-mono">align-items</span>
              <select
                :value="parentAlign"
                class="studio-branded-select w-40 px-2.5 py-1.5 rounded-lg border text-xs font-mono focus:outline-none"
                @change="handleParentSelectChange('align-items', $event)"
              >
                <option value="stretch">stretch</option>
                <option value="flex-start">flex-start</option>
                <option value="center">center</option>
                <option value="flex-end">flex-end</option>
                <option value="baseline">baseline</option>
                <option value="start">start</option>
                <option value="end">end</option>
              </select>
            </label>
          </div>
        </section>
      </template>

      <!-- 二、显式自由位移模式（默认关闭，仅手切进入） -->
      <section
        v-else
        aria-label="自由位移模式控制"
        class="px-4 py-3.5 bg-amber-500/5 space-y-3.5"
      >
        <div class="flex items-center gap-2 text-sm font-semibold studio-bm-margin">
          <Move class="w-4 h-4" />
          <span>自由位移 (Offset)</span>
        </div>

        <!-- 定位方式切换 -->
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            class="px-3 py-2.5 rounded-lg text-sm font-medium border transition-colors"
            :class="
              offsetPositionType === 'relative'
                ? 'bg-primary/15 border-primary/45 text-primary-light'
                : 'bg-card border-subtle text-sub hover:text-main'
            "
            @click="handleOffsetTypeChange('relative')"
          >
            相对位移
          </button>
          <button
            type="button"
            class="px-3 py-2.5 rounded-lg text-sm font-medium border transition-colors"
            :class="
              offsetPositionType === 'absolute'
                ? 'studio-badge-amber'
                : 'bg-card border-subtle text-sub hover:text-main'
            "
            @click="handleOffsetTypeChange('absolute')"
          >
            绝对定位
          </button>
        </div>

        <!-- 绝对定位风险提示 -->
        <div
          v-if="offsetPositionType === 'absolute'"
          class="flex items-start gap-2 p-2.5 rounded-xl studio-badge-amber border text-xs leading-snug"
        >
          <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5" />
          <span>position: absolute 会脱离文档流并可能遮挡相邻元素</span>
        </div>

        <!-- X / Y Transform 滑块与数值 -->
        <div class="space-y-2.5">
          <div class="space-y-1">
            <div class="flex items-center justify-between text-xs">
              <span class="text-muted font-mono">translateX</span>
              <span class="font-mono text-main">{{ offsetX }}px</span>
            </div>
            <input
              v-model.number="offsetX"
              type="range"
              min="-200"
              max="200"
              step="1"
              aria-label="水平位移 translateX"
              class="w-full accent-amber-400 cursor-pointer"
              @input="applyOffsetTransform(false)"
              @change="applyOffsetTransform(true)"
            />
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between text-xs">
              <span class="text-muted font-mono">translateY</span>
              <span class="font-mono text-main">{{ offsetY }}px</span>
            </div>
            <input
              v-model.number="offsetY"
              type="range"
              min="-200"
              max="200"
              step="1"
              aria-label="垂直位移 translateY"
              class="w-full accent-amber-400 cursor-pointer"
              @input="applyOffsetTransform(false)"
              @change="applyOffsetTransform(true)"
            />
          </div>
        </div>

        <!-- Absolute 坐标输入框 -->
        <div v-if="offsetPositionType === 'absolute'" class="grid grid-cols-2 gap-2.5 pt-1">
          <label class="space-y-1">
            <span class="block text-xs text-muted font-mono">top</span>
            <input
              v-model="offsetTop"
              type="text"
              class="w-full px-2.5 py-1.5 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-amber-400"
              @change="applyOffsetTransform(true)"
            />
          </label>
          <label class="space-y-1">
            <span class="block text-xs text-muted font-mono">left</span>
            <input
              v-model="offsetLeft"
              type="text"
              class="w-full px-2.5 py-1.5 rounded-lg bg-card border border-subtle text-[13px] font-mono text-main focus:outline-none focus:border-amber-400"
              @change="applyOffsetTransform(true)"
            />
          </label>
        </div>

        <button
          type="button"
          class="w-full py-2 rounded-lg text-[13px] font-medium bg-card hover:bg-elevated text-sub hover:text-main border border-subtle transition-colors"
          @click="clearOffsetAndReturnFlow"
        >
          清除位移并切回流式模式
        </button>
      </section>
    </template>
  </div>
</template>
