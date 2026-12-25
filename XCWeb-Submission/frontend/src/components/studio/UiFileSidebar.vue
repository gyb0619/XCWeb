<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Cpu,
  FileCode2,
  FileUp,
  FolderOpen,
  FolderUp,
  Globe,
  Layers,
  LayoutTemplate,
  Link2,
  MessageSquare,
  PackageCheck,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-vue-next'
import { useConfigStore } from '@/stores/configStore'
import { useUiStudioStore } from '@/stores/uiStudioStore'
import type { DependencyStatus, StudioDependencyItem, StudioTemplateId } from '@/types/uiStudio'

type LeftRailPane = 'scenes' | 'files' | 'import' | 'deps'

const props = withDefaults(
  defineProps<{
    collapsed?: boolean
    widthPx?: number
    isResizing?: boolean
    activePane?: LeftRailPane
  }>(),
  {
    collapsed: false,
    widthPx: 288,
    isResizing: false,
    activePane: 'scenes',
  },
)

const emit = defineEmits<{
  (e: 'toggle-collapse'): void
  (e: 'update:active-pane', pane: LeftRailPane): void
}>()

const configStore = useConfigStore()
const store = useUiStudioStore()

const multiFileInputRef = ref<HTMLInputElement | null>(null)
const dirInputRef = ref<HTMLInputElement | null>(null)
const supplementFileInputRef = ref<HTMLInputElement | null>(null)

const isDragOver = ref<boolean>(false)
const importNotice = ref<string>('')
const importError = ref<string>('')

const editorDraft = ref<string>('')
const isEditorDirty = ref<boolean>(false)
const pendingLocalDep = ref<StudioDependencyItem | null>(null)
const editingCdnDepId = ref<string | null>(null)
const customCdnUrl = ref<string>('')

// 源码编辑器抽屉默认折叠以保持文件浏览清爽
const isSourceEditorOpen = ref<boolean>(false)

const RAIL_ITEMS: Array<{ id: LeftRailPane; shortLabel: string; label: string; testId: string }> = [
  { id: 'scenes', shortLabel: '视图', label: '页面与模态框视图', testId: 'rail-tab-scenes' },
  { id: 'files', shortLabel: '文件', label: '虚拟工程文件与源码', testId: 'rail-tab-files' },
  { id: 'import', shortLabel: '导入', label: '导入项目与模板', testId: 'rail-tab-import' },
  { id: 'deps', shortLabel: '依赖', label: '依赖解析状态', testId: 'rail-tab-deps' },
]

function handleRailClick(pane: LeftRailPane) {
  emit('update:active-pane', pane)
  if (props.collapsed) {
    emit('toggle-collapse')
  }
}

// 页面与模态框场景筛选及自定义下拉浮层状态
const sceneCategoryFilter = ref<'all' | 'page' | 'modal'>('all')
const sceneSearchQuery = ref<string>('')
const isSceneMenuOpen = ref<boolean>(false)
const sceneTriggerRef = ref<HTMLButtonElement | null>(null)
const sceneMenuRef = ref<HTMLElement | null>(null)
const sceneMenuSearchRef = ref<HTMLInputElement | null>(null)
const sceneMenuStyle = ref<Record<string, string>>({})
const activeSceneHighlightIndex = ref<number>(0)

const isDesktopLayout = ref<boolean>(
  typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
)

const pageScenes = computed(() => store.allScenes.filter((s) => s.kind === 'page'))
const modalScenes = computed(() => store.allScenes.filter((s) => s.kind === 'modal'))
const filteredScenes = computed(() => {
  const q = sceneSearchQuery.value.trim().toLowerCase()
  return store.allScenes.filter((s) => {
    if (sceneCategoryFilter.value !== 'all' && s.kind !== sceneCategoryFilter.value) {
      return false
    }
    if (!q) return true
    return (
      s.label.toLowerCase().includes(q) ||
      s.selector.toLowerCase().includes(q) ||
      (s.elementId || '').toLowerCase().includes(q)
    )
  })
})
const filteredPageScenes = computed(() => filteredScenes.value.filter((s) => s.kind === 'page'))
const filteredModalScenes = computed(() => filteredScenes.value.filter((s) => s.kind === 'modal'))

const flatMenuSceneIds = computed<string[]>(() => [
  '',
  ...filteredPageScenes.value.map((s) => s.id),
  ...filteredModalScenes.value.map((s) => s.id),
])

function updateSceneMenuPosition() {
  const trigger = sceneTriggerRef.value
  if (!trigger || typeof window === 'undefined') return
  const rect = trigger.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(Math.max(rect.width, 340), vw - 24)
  const left = Math.max(12, Math.min(rect.left, vw - width - 12))
  const spaceBelow = vh - rect.bottom - 12
  const spaceAbove = rect.top - 12

  if (spaceBelow < 280 && spaceAbove > spaceBelow) {
    const maxHeight = Math.min(440, Math.max(200, spaceAbove))
    sceneMenuStyle.value = {
      position: 'fixed',
      left: `${Math.round(left)}px`,
      bottom: `${Math.round(vh - rect.top + 6)}px`,
      width: `${Math.round(width)}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      zIndex: '115',
    }
  } else {
    const maxHeight = Math.min(440, Math.max(220, spaceBelow))
    sceneMenuStyle.value = {
      position: 'fixed',
      left: `${Math.round(left)}px`,
      top: `${Math.round(rect.bottom + 6)}px`,
      width: `${Math.round(width)}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      zIndex: '115',
    }
  }
}

async function openSceneMenu() {
  if (isSceneMenuOpen.value) {
    closeSceneMenu(false)
    return
  }
  isSceneMenuOpen.value = true
  const curId = store.activeSceneId || ''
  const idx = flatMenuSceneIds.value.indexOf(curId)
  activeSceneHighlightIndex.value = idx >= 0 ? idx : 0
  await nextTick()
  updateSceneMenuPosition()
  sceneMenuSearchRef.value?.focus({ preventScroll: true })
}

function closeSceneMenu(restoreTriggerFocus = false) {
  if (!isSceneMenuOpen.value) return
  isSceneMenuOpen.value = false
  if (restoreTriggerFocus) {
    void nextTick(() => sceneTriggerRef.value?.focus())
  }
}

function handlePickSceneFromMenu(sceneId: string | null) {
  void store.selectScene(sceneId && sceneId.length > 0 ? sceneId : null)
  closeSceneMenu(true)
}

function handleSceneComboboxKeydown(e: KeyboardEvent) {
  if (!isSceneMenuOpen.value) {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      void openSceneMenu()
    }
    return
  }
  const ids = flatMenuSceneIds.value
  if (e.key === 'Escape') {
    e.preventDefault()
    closeSceneMenu(true)
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    if (ids.length > 0) {
      activeSceneHighlightIndex.value = (activeSceneHighlightIndex.value + 1) % ids.length
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    if (ids.length > 0) {
      activeSceneHighlightIndex.value = (activeSceneHighlightIndex.value - 1 + ids.length) % ids.length
    }
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const targetId = ids[activeSceneHighlightIndex.value] ?? ''
    handlePickSceneFromMenu(targetId || null)
  }
}

function handleGlobalScenePointerDown(e: PointerEvent) {
  if (!isSceneMenuOpen.value) return
  const target = e.target as Node | null
  if (!target) return
  if (sceneTriggerRef.value?.contains(target) || sceneMenuRef.value?.contains(target)) return
  closeSceneMenu(false)
}

function handleGlobalSceneViewportChange(e?: Event) {
  if (!isSceneMenuOpen.value) return
  if (e && e.target instanceof Node && sceneMenuRef.value?.contains(e.target)) {
    return
  }
  updateSceneMenuPosition()
}

const sidebarInlineStyle = computed<Record<string, string> | undefined>(() => {
  if (props.collapsed || !isDesktopLayout.value || !props.widthPx) return undefined
  return { width: `${props.widthPx}px` }
})

let desktopMediaQuery: MediaQueryList | null = null
function handleDesktopMediaChange(ev: MediaQueryListEvent) {
  isDesktopLayout.value = ev.matches
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    desktopMediaQuery = window.matchMedia('(min-width: 1024px)')
    isDesktopLayout.value = desktopMediaQuery.matches
    desktopMediaQuery.addEventListener('change', handleDesktopMediaChange)
    window.addEventListener('pointerdown', handleGlobalScenePointerDown)
    window.addEventListener('resize', handleGlobalSceneViewportChange)
    window.addEventListener('scroll', handleGlobalSceneViewportChange, true)
  }
})

let debounceSaveTimer: ReturnType<typeof setTimeout> | null = null

const TEMPLATE_ITEMS: Array<{
  id: StudioTemplateId
  title: string
  subtitle: string
  badge: string
}> = [
  {
    id: 'saas-landing',
    title: 'SaaS 产品落地页',
    subtitle: '多文件 HTML + 相对路径 CSS/JS 自动内联',
    badge: '多文件',
  },
  {
    id: 'metrics-dashboard',
    title: 'Flex/Grid 指标看板',
    subtitle: '响应式多栏栅格与父容器流式排版示例',
    badge: '布局',
  },
  {
    id: 'vue-pricing-card',
    title: 'Vue 3 定价卡片',
    subtitle: '单文件 SFC 离线热编译与 scoped 样式示例',
    badge: 'Vue SFC',
  },
]

const TEXT_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.vue',
  '.json',
  '.svg',
  '.txt',
  '.md',
])

const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024

function isReadableTextFile(fileName: string): boolean {
  const lower = fileName.toLowerCase()
  for (const ext of TEXT_EXTENSIONS) {
    if (lower.endsWith(ext)) return true
  }
  return false
}

function shouldSkipPath(rawPath: string): boolean {
  const norm = rawPath.replace(/\\/g, '/').toLowerCase()
  return (
    norm.includes('/node_modules/') ||
    norm.startsWith('node_modules/') ||
    norm.includes('/.git/') ||
    norm.startsWith('.git/') ||
    norm.includes('/dist/') ||
    norm.startsWith('dist/')
  )
}

function clearSaveTimer() {
  if (debounceSaveTimer) {
    clearTimeout(debounceSaveTimer)
    debounceSaveTimer = null
  }
}

// 同步当前激活文件内容到编辑器（模板切换 / AI Patch / 撤销重做后自动刷新）
watch(
  () => [store.activeFile?.path, store.activeFile?.content] as const,
  ([, nextContent]) => {
    clearSaveTimer()
    editorDraft.value = nextContent ?? ''
    isEditorDirty.value = false
  },
  { immediate: true },
)

onUnmounted(() => {
  clearSaveTimer()
  desktopMediaQuery?.removeEventListener('change', handleDesktopMediaChange)
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointerdown', handleGlobalScenePointerDown)
    window.removeEventListener('resize', handleGlobalSceneViewportChange)
    window.removeEventListener('scroll', handleGlobalSceneViewportChange, true)
  }
})

async function commitEditorChanges(recordSnapshot = true) {
  const target = store.activeFile
  if (!target) return
  if (editorDraft.value === target.content) {
    isEditorDirty.value = false
    return
  }
  isEditorDirty.value = false
  await store.updateFileContent(target.path, editorDraft.value, {
    recordSnapshot,
    summary: `源码微调：${target.path}`,
  })
}

function handleEditorInput() {
  if (!store.activeFile) return
  isEditorDirty.value = editorDraft.value !== store.activeFile.content
  clearSaveTimer()
  debounceSaveTimer = setTimeout(() => {
    debounceSaveTimer = null
    void commitEditorChanges(true)
  }, 550)
}

async function handleManualSave() {
  clearSaveTimer()
  await commitEditorChanges(true)
  store.announce(`已保存并重新编译：${store.activeFile?.path ?? ''}`)
}

async function ingestBrowserFiles(fileEntries: Array<{ path: string; file: File }>) {
  importError.value = ''
  importNotice.value = ''

  const imported: Array<{ path: string; content: string }> = []
  let skippedCount = 0

  for (const item of fileEntries) {
    if (shouldSkipPath(item.path)) {
      skippedCount++
      continue
    }
    if (!isReadableTextFile(item.file.name) || item.file.size > MAX_TEXT_FILE_BYTES) {
      skippedCount++
      continue
    }
    try {
      const content = await item.file.text()
      imported.push({ path: item.path, content })
    } catch {
      skippedCount++
    }
  }

  if (imported.length === 0) {
    importError.value = '未检测到可导入的前端文本文件（支持 html / css / js / vue / json / svg）'
    return
  }

  await store.importFiles(imported)
  importNotice.value =
    skippedCount > 0
      ? `已导入 ${imported.length} 个源码文件（已跳过 ${skippedCount} 个非文本或构建目录文件）`
      : `已成功导入 ${imported.length} 个源码文件`
  if (props.activePane === 'import') {
    emit('update:active-pane', 'scenes')
  }
  if (props.collapsed) {
    emit('toggle-collapse')
  }
}

async function handleMultiFileChange(e: Event) {
  const input = e.target as HTMLInputElement | null
  if (!input?.files || input.files.length === 0) return
  const list = Array.from(input.files).map((file) => ({
    path: file.webkitRelativePath || file.name,
    file,
  }))
  input.value = ''
  await ingestBrowserFiles(list)
}

async function handleDirFileChange(e: Event) {
  const input = e.target as HTMLInputElement | null
  if (!input?.files || input.files.length === 0) return
  const list = Array.from(input.files).map((file) => ({
    path: file.webkitRelativePath || file.name,
    file,
  }))
  input.value = ''
  await ingestBrowserFiles(list)
}

interface DropEntryLike {
  isFile: boolean
  isDirectory: boolean
  name: string
  fullPath?: string
  file?: (cb: (f: File) => void, errCb?: () => void) => void
  createReader?: () => {
    readEntries: (cb: (entries: DropEntryLike[]) => void, errCb?: () => void) => void
  }
}

async function readDropEntryRecursive(
  entry: DropEntryLike,
  parentPath: string,
  out: Array<{ path: string; file: File }>,
): Promise<void> {
  const currentPath = parentPath ? `${parentPath}/${entry.name}` : entry.name
  if (shouldSkipPath(currentPath)) return

  if (entry.isFile && typeof entry.file === 'function') {
    const file = await new Promise<File | null>((resolve) => {
      entry.file!(
        (f) => resolve(f),
        () => resolve(null),
      )
    })
    if (file) {
      out.push({ path: currentPath, file })
    }
    return
  }

  if (entry.isDirectory && typeof entry.createReader === 'function') {
    const reader = entry.createReader()
    const readBatch = (): Promise<DropEntryLike[]> =>
      new Promise((resolve) => {
        reader.readEntries(
          (entries) => resolve(entries),
          () => resolve([]),
        )
      })
    let batch = await readBatch()
    while (batch.length > 0) {
      for (const child of batch) {
        await readDropEntryRecursive(child, currentPath, out)
      }
      batch = await readBatch()
    }
  }
}

async function handleDrop(e: DragEvent) {
  isDragOver.value = false
  const dt = e.dataTransfer
  if (!dt) return

  const collected: Array<{ path: string; file: File }> = []
  const items = dt.items ? Array.from(dt.items) : []
  const entries = items
    .map((item) => {
      if (typeof item.webkitGetAsEntry !== 'function') return null
      return item.webkitGetAsEntry() as unknown as DropEntryLike | null
    })
    .filter((entry): entry is DropEntryLike => entry !== null)

  if (entries.length > 0) {
    for (const entry of entries) {
      await readDropEntryRecursive(entry, '', collected)
    }
  }

  if (collected.length === 0 && dt.files && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      collected.push({ path: file.webkitRelativePath || file.name, file })
    }
  }

  await ingestBrowserFiles(collected)
}

function resolveMissingLocalTargetPath(dep: StudioDependencyItem, pickedName: string): string {
  const cleanSpec = (dep.rawSpecifier || '').split('?')[0].split('#')[0].trim()
  if (cleanSpec.startsWith('./') || cleanSpec.startsWith('../') || cleanSpec.includes('/')) {
    const baseParts = (dep.sourceFile || 'index.html').replace(/\\/g, '/').split('/')
    baseParts.pop()
    const relParts = cleanSpec.split('/')
    const stack = [...baseParts]
    for (const part of relParts) {
      if (!part || part === '.') continue
      if (part === '..') {
        if (stack.length > 0) stack.pop()
      } else {
        stack.push(part)
      }
    }
    return stack.join('/') || pickedName
  }
  if (/\.[a-z0-9]{1,6}$/i.test(cleanSpec)) {
    return cleanSpec.replace(/^\/+/, '')
  }
  return `vendor/${pickedName}`
}

function triggerSupplementLocalFile(dep: StudioDependencyItem) {
  pendingLocalDep.value = dep
  supplementFileInputRef.value?.click()
}

async function handleSupplementFileChange(e: Event) {
  const input = e.target as HTMLInputElement | null
  const dep = pendingLocalDep.value
  pendingLocalDep.value = null
  if (!input?.files || input.files.length === 0 || !dep) return

  const file = input.files[0]
  input.value = ''
  try {
    const content = await file.text()
    const targetPath = resolveMissingLocalTargetPath(dep, file.name)
    await store.updateFileContent(targetPath, content, {
      recordSnapshot: true,
      summary: `补充本地依赖：${targetPath}`,
    })
    // 若原始引用为裸包名，自动映射为相对导入或提示已添加至虚拟工程
    store.setActiveFile(targetPath)
    store.announce(`已补充本地依赖文件：${targetPath}`)
  } catch {
    importError.value = '读取本地补充文件失败，请确认文件编码为 UTF-8 文本'
  }
}

function buildDefaultEsmShUrl(specifier: string): string {
  const trimmed = (specifier || '').trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  const clean = trimmed.replace(/^(?:\.\/)+/, '')
  return `https://esm.sh/${clean}`
}

async function handleQuickMapEsmSh(dep: StudioDependencyItem) {
  const url = buildDefaultEsmShUrl(dep.rawSpecifier)
  await store.mapDependencyToCdn(dep.rawSpecifier, url)
}

function openCustomCdnEditor(dep: StudioDependencyItem) {
  editingCdnDepId.value = dep.id
  customCdnUrl.value = dep.cdnUrl || buildDefaultEsmShUrl(dep.rawSpecifier)
}

async function submitCustomCdnUrl(dep: StudioDependencyItem) {
  const url = customCdnUrl.value.trim()
  if (!url) return
  await store.mapDependencyToCdn(dep.rawSpecifier, url)
  editingCdnDepId.value = null
  customCdnUrl.value = ''
}

async function clearCdnMapping(dep: StudioDependencyItem) {
  await store.mapDependencyToCdn(dep.rawSpecifier, '')
}

function getFileKindLabel(kind: string): string {
  const map: Record<string, string> = {
    html: 'HTML',
    css: 'CSS',
    js: 'JS',
    vue: 'VUE',
    json: 'JSON',
    asset: 'SVG',
  }
  return map[kind] || 'TXT'
}

function getFileKindBadgeClass(kind: string): string {
  const map: Record<string, string> = {
    html: 'studio-badge-orange',
    css: 'studio-badge-sky',
    js: 'studio-badge-amber',
    vue: 'studio-badge-emerald',
    json: 'studio-badge-indigo',
  }
  return map[kind] || 'bg-elevated text-sub border-subtle'
}

function getDependencyStatusMeta(status: DependencyStatus): {
  label: string
  badgeClass: string
} {
  switch (status) {
    case 'resolved_local':
      return {
        label: '已本地内联',
        badgeClass: 'studio-badge-emerald',
      }
    case 'compiled_sfc':
      return {
        label: 'SFC 离线编译',
        badgeClass: 'studio-badge-cyan',
      }
    case 'resolved_cdn':
      return {
        label: '已映射 CDN',
        badgeClass: 'studio-badge-indigo',
      }
    case 'missing_external':
      return {
        label: '缺失依赖',
        badgeClass: 'studio-badge-amber',
      }
  }
}

const activeLineCount = computed<number>(() => {
  if (!editorDraft.value) return 0
  return editorDraft.value.split('\n').length
})
</script>

<template>
  <aside
    class="flex flex-col h-full border-r border-subtle bg-card/90 backdrop-blur-xl shrink-0 min-h-0 select-none"
    :class="[
      props.isResizing ? 'transition-none' : 'transition-[width] duration-200',
      props.collapsed
        ? 'relative w-14 sm:w-16 z-20'
        : isDesktopLayout
          ? 'relative z-20'
          : 'absolute inset-y-0 left-0 w-72 max-w-[85vw] z-40 shadow-2xl',
      isDragOver ? 'ring-1 ring-inset ring-primary/60' : '',
    ]"
    :style="sidebarInlineStyle"
    aria-label="工程文件与依赖资源侧栏"
    @dragover.prevent="isDragOver = true"
    @dragleave.prevent="isDragOver = false"
    @drop.prevent="handleDrop"
  >
    <!-- 始终挂载的文件选择器，确保任意侧栏切页或拖拽都能直接触发导入 -->
    <input
      ref="multiFileInputRef"
      type="file"
      multiple
      accept=".html,.htm,.css,.js,.mjs,.vue,.json,.svg"
      class="hidden"
      @change="handleMultiFileChange"
    />
    <input
      ref="dirInputRef"
      type="file"
      webkitdirectory
      multiple
      class="hidden"
      @change="handleDirFileChange"
    />
    <input
      ref="supplementFileInputRef"
      type="file"
      accept=".html,.htm,.css,.js,.mjs,.vue,.json,.svg"
      class="hidden"
      @change="handleSupplementFileChange"
    />

    <!-- 顶部品牌与折叠按钮（与主对话 Sidebar 严格等高 h-14 同位置对齐） -->
    <div class="flex items-center justify-between h-14 px-3 border-b border-subtle shrink-0">
      <div
        v-if="!props.collapsed"
        class="flex items-center gap-2.5 overflow-hidden"
      >
        <div
          class="w-7 h-7 rounded-lg cyber-btn-primary flex items-center justify-center shadow-cyber-glow shrink-0"
        >
          <Sparkles class="w-3.5 h-3.5 text-white" />
        </div>
        <div class="truncate">
          <div class="text-sm font-bold tracking-wide text-main flex items-center gap-1.5">
            <span>XCWeb</span>
            <span
              class="text-[10px] font-mono px-1.5 py-0.2 rounded bg-primary/15 text-primary-light border border-primary/30"
            >
              UI 工坊
            </span>
          </div>
        </div>
      </div>

      <button
        type="button"
        class="p-1.5 rounded-lg text-sub hover:text-main hover:bg-elevated transition-colors"
        :class="props.collapsed ? 'mx-auto' : ''"
        :title="props.collapsed ? '展开左侧边栏' : '折叠左侧边栏'"
        :aria-label="props.collapsed ? '展开左侧边栏' : '折叠左侧边栏'"
        @click="emit('toggle-collapse')"
      >
        <ChevronRight v-if="props.collapsed" class="w-4 h-4" />
        <ChevronLeft v-else class="w-4 h-4" />
      </button>
    </div>

    <!-- 工作台切换入口（与主对话「UI 工坊」按钮保持完全一致的像素位置与尺寸） -->
    <div class="p-2.5 shrink-0">
      <button
        type="button"
        data-testid="workspace-switch-to-chat"
        class="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl glass-panel text-xs font-medium text-sub hover:text-main hover:border-primary/45 transition-all"
        :title="props.collapsed ? '返回对话' : undefined"
        @click="configStore.setWorkspace('chat')"
      >
        <MessageSquare class="w-4 h-4 shrink-0 text-primary-light" />
        <span v-if="!props.collapsed">对话</span>
      </button>
    </div>

    <!-- 单层四段式功能导航（展开态横向胶囊栏 / 折叠态纵向居中图标列，取消双层竖轨） -->
    <nav
      v-if="!props.collapsed"
      aria-label="UI 工坊侧栏功能切换"
      class="px-2.5 pb-2.5 border-b border-subtle shrink-0"
    >
      <div class="grid grid-cols-4 gap-1 p-0.5 rounded-xl bg-elevated/70 border border-subtle">
        <button
          v-for="item in RAIL_ITEMS"
          :key="item.id"
          type="button"
          :data-testid="item.testId"
          :title="item.label"
          :aria-label="item.label"
          :aria-pressed="props.activePane === item.id"
          class="relative flex items-center justify-center gap-1 py-1.5 px-1 rounded-[10px] text-xs font-medium border transition-all whitespace-nowrap"
          :class="
            props.activePane === item.id
              ? 'bg-card border-subtle text-main font-semibold shadow-sm'
              : 'border-transparent text-sub hover:text-main hover:bg-card/50'
          "
          @click="handleRailClick(item.id)"
        >
          <span>{{ item.shortLabel }}</span>
          <span
            v-if="item.id === 'deps' && store.missingDependenciesCount > 0"
            class="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
            :title="`存在 ${store.missingDependenciesCount} 项待处理依赖`"
          />
        </button>
      </div>
    </nav>

    <nav
      v-else
      aria-label="UI 工坊侧栏功能切换"
      class="flex-1 flex flex-col items-center py-2 gap-2"
    >
      <button
        v-for="item in RAIL_ITEMS"
        :key="item.id"
        type="button"
        :data-testid="item.testId"
        :title="item.label"
        :aria-label="item.label"
        :aria-pressed="!props.collapsed && props.activePane === item.id"
        class="relative w-10 h-10 rounded-xl flex items-center justify-center border transition-all"
        :class="
          props.activePane === item.id
            ? 'bg-primary/15 text-primary-light border-primary/35 shadow-sm'
            : 'border-transparent text-muted hover:text-main hover:bg-elevated/80'
        "
        @click="handleRailClick(item.id)"
      >
        <Layers v-if="item.id === 'scenes'" class="w-4 h-4" />
        <FileCode2 v-else-if="item.id === 'files'" class="w-4 h-4" />
        <FolderUp v-else-if="item.id === 'import'" class="w-4 h-4" />
        <PackageCheck v-else class="w-4 h-4" />
        <span
          v-if="item.id === 'deps' && store.missingDependenciesCount > 0"
          class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-400"
          :title="`存在 ${store.missingDependenciesCount} 项待处理依赖`"
        />
      </button>
    </nav>

    <!-- 展开态单职责内容工作区 -->
    <div
      v-if="!props.collapsed"
      class="flex-1 min-h-0 flex flex-col bg-transparent overflow-hidden"
    >
      <!-- 面板 A：页面与模态框视图导航（默认首页） -->
      <section
        v-show="props.activePane === 'scenes'"
        data-studio-tour="scenes"
        aria-label="页面与模态框视图选择器"
        class="flex-1 min-h-0 flex flex-col"
      >
        <div class="p-2.5 border-b border-subtle space-y-2 shrink-0 bg-elevated/20">
          <!-- 自定义下拉触发器与默认复位入口 -->
          <div class="flex items-center gap-1.5">
            <button
              ref="sceneTriggerRef"
              type="button"
              data-testid="scene-picker-trigger"
              role="combobox"
              aria-label="选择要预览的页面或模态框"
              :aria-expanded="isSceneMenuOpen"
              aria-controls="studio-scene-listbox"
              aria-haspopup="listbox"
              class="flex-1 min-w-0 flex items-center justify-between gap-2 px-3 py-2 rounded-xl glass-panel text-left transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              :class="isSceneMenuOpen ? 'border-primary/60' : 'hover:border-primary/45'"
              @click="openSceneMenu"
              @keydown="handleSceneComboboxKeydown"
            >
              <div class="flex items-center gap-2 min-w-0">
                <span
                  class="text-[11px] px-1.5 py-0.5 rounded-lg border shrink-0 font-mono"
                  :class="
                    !store.activeScene
                      ? 'bg-elevated text-sub border-subtle'
                      : store.activeScene.kind === 'modal'
                        ? 'studio-badge-indigo'
                        : 'studio-badge-cyan'
                  "
                >
                  {{ !store.activeScene ? '默认' : store.activeScene.kind === 'modal' ? '弹窗' : '页面' }}
                </span>
                <span class="text-xs font-semibold text-main truncate">
                  {{ store.activeScene ? store.activeScene.label : `默认初始视图 (${store.entryFile})` }}
                </span>
              </div>
              <ChevronsUpDown
                class="w-4 h-4 text-muted shrink-0"
                :class="isSceneMenuOpen ? 'text-primary-light' : ''"
              />
            </button>

            <button
              v-if="store.activeSceneId"
              type="button"
              class="h-9 px-2.5 rounded-xl inline-flex items-center gap-1 text-xs font-medium bg-elevated/75 hover:bg-card border border-subtle text-sub hover:text-main transition-colors shrink-0"
              title="退出强制场景预览，恢复页面默认初始视图"
              @click="store.selectScene(null)"
            >
              <RotateCcw class="w-3.5 h-3.5" />
            </button>
          </div>

          <div class="relative">
            <Search class="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              v-model="sceneSearchQuery"
              type="text"
              aria-label="筛选页面或弹窗名称"
              placeholder="搜索页面、弹窗或选择器..."
              class="w-full pl-8 pr-7 py-1.5 rounded-xl bg-elevated/70 border border-subtle text-xs text-main placeholder:text-muted focus:outline-none focus:border-primary/60 transition-colors"
            />
            <button
              v-if="sceneSearchQuery"
              type="button"
              aria-label="清空视图过滤"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-main"
              @click="sceneSearchQuery = ''"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <div class="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-elevated/70 border border-subtle text-xs">
            <button
              type="button"
              class="py-1 rounded-lg font-medium transition-all"
              :class="sceneCategoryFilter === 'all' ? 'bg-card text-main shadow-sm border border-subtle' : 'border border-transparent text-muted hover:text-main'"
              @click="sceneCategoryFilter = 'all'"
            >
              全部 {{ store.allScenes.length }}
            </button>
            <button
              type="button"
              class="py-1 rounded-lg font-medium transition-all"
              :class="sceneCategoryFilter === 'page' ? 'studio-badge-cyan border shadow-sm' : 'border border-transparent text-muted hover:text-main'"
              @click="sceneCategoryFilter = 'page'"
            >
              页面 {{ pageScenes.length }}
            </button>
            <button
              type="button"
              class="py-1 rounded-lg font-medium transition-all"
              :class="sceneCategoryFilter === 'modal' ? 'studio-badge-indigo border shadow-sm' : 'border border-transparent text-muted hover:text-main'"
              @click="sceneCategoryFilter = 'modal'"
            >
              弹窗 {{ modalScenes.length }}
            </button>
          </div>
        </div>

        <!-- 主站风格圆角列表 -->
        <div class="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
          <button
            type="button"
            class="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left text-xs rounded-xl transition-all border"
            :class="
              !store.activeSceneId
                ? 'bg-primary/15 border-primary/30 text-main font-medium'
                : 'border-transparent hover:bg-elevated/70 text-sub hover:text-main'
            "
            @click="store.selectScene(null)"
          >
            <span class="truncate">默认初始视图 ({{ store.entryFile }})</span>
            <span class="text-[11px] px-1.5 py-0.5 rounded-lg bg-elevated text-muted border border-subtle font-mono shrink-0">
              默认
            </span>
          </button>

          <button
            v-for="sc in filteredScenes"
            :key="sc.id"
            type="button"
            class="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left text-xs rounded-xl transition-all border"
            :class="
              store.activeSceneId === sc.id
                ? 'bg-primary/15 border-primary/30 text-main font-medium'
                : 'border-transparent hover:bg-elevated/70 text-sub hover:text-main'
            "
            :title="`${sc.label} (${sc.selector})`"
            @click="store.selectScene(sc.id)"
          >
            <div class="min-w-0">
              <div class="truncate text-sm">{{ sc.label }}</div>
              <div class="text-[11px] font-mono text-muted truncate">{{ sc.selector }}</div>
            </div>
            <span
              class="text-[11px] px-1.5 py-0.5 rounded-lg border shrink-0 font-mono"
              :class="sc.kind === 'modal' ? 'studio-badge-indigo' : 'studio-badge-cyan'"
            >
              {{ sc.kind === 'modal' ? '弹窗' : '页面' }}
            </span>
          </button>

          <p
            v-if="filteredScenes.length === 0 && store.allScenes.length > 0"
            class="px-4 py-6 text-center text-xs text-muted"
          >
            未匹配到符合条件的页面或弹窗
          </p>
        </div>
      </section>

      <!-- 面板 B：虚拟工程文件树与源码编辑器 -->
      <section
        v-show="props.activePane === 'files'"
        aria-label="虚拟文件树与源码编辑"
        class="flex-1 min-h-0 flex flex-col"
      >
        <div class="px-3.5 py-2 border-b border-subtle flex items-center justify-between text-xs font-mono text-muted shrink-0 bg-elevated/25">
          <span>入口文件</span>
          <span class="text-sub truncate max-w-[170px]">{{ store.entryFile }}</span>
        </div>

        <ul class="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
          <li v-for="file in store.files" :key="file.path">
            <button
              type="button"
              class="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left text-xs rounded-xl transition-all border"
              :class="
                store.activeFile?.path === file.path
                  ? 'bg-primary/15 border-primary/30 text-main font-medium'
                  : 'border-transparent hover:bg-elevated/70 text-sub hover:text-main'
              "
              @click="store.setActiveFile(file.path)"
            >
              <span class="truncate font-mono text-xs">{{ file.path }}</span>
              <span class="flex items-center gap-1 shrink-0">
                <span
                  v-if="file.path === store.entryFile"
                  class="text-[11px] px-1.5 rounded-lg bg-primary/15 text-primary-light border border-primary/30"
                >
                  入口
                </span>
                <span
                  class="text-[11px] px-1.5 rounded-lg border font-mono"
                  :class="getFileKindBadgeClass(file.kind)"
                >
                  {{ getFileKindLabel(file.kind) }}
                </span>
              </span>
            </button>
          </li>
        </ul>

        <!-- 底部当前文件源码抽屉（默认折叠） -->
        <div v-if="store.activeFile" class="border-t border-subtle bg-elevated/35 shrink-0">
          <button
            type="button"
            :aria-expanded="isSourceEditorOpen"
            class="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-elevated/70 transition-colors text-left"
            @click="isSourceEditorOpen = !isSourceEditorOpen"
          >
            <span class="flex items-center gap-1.5 min-w-0">
              <ChevronDown v-if="isSourceEditorOpen" class="w-4 h-4 text-muted shrink-0" />
              <ChevronRight v-else class="w-4 h-4 text-muted shrink-0" />
              <span class="text-xs font-mono text-sub truncate">
                文件内容 · {{ store.activeFile.path }}
              </span>
            </span>
            <span class="flex items-center gap-1.5 shrink-0">
              <span class="text-xs text-muted">{{ activeLineCount }} 行</span>
              <span
                class="px-2 py-0.5 rounded-lg text-[11px] font-medium border"
                :class="
                  isEditorDirty
                    ? 'cyber-btn-primary border-transparent'
                    : 'bg-card text-sub border-subtle'
                "
              >
                {{ isEditorDirty ? '待保存' : '已同步' }}
              </span>
            </span>
          </button>

          <div v-show="isSourceEditorOpen" class="border-t border-subtle">
            <div class="px-3 py-1.5 bg-card/60 border-b border-subtle flex items-center justify-end">
              <button
                type="button"
                class="flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-medium transition-all"
                :class="
                  isEditorDirty
                    ? 'cyber-btn-primary'
                    : 'bg-elevated/75 text-sub hover:text-main border border-subtle'
                "
                title="保存并重新编译预览 (Ctrl+S)"
                @click="handleManualSave"
              >
                <Save class="w-3.5 h-3.5" />
                <span>{{ isEditorDirty ? '保存重编' : '立即重编' }}</span>
              </button>
            </div>
            <textarea
              v-model="editorDraft"
              aria-label="当前文件源码快速编辑"
              spellcheck="false"
              rows="9"
              class="w-full p-3 bg-page text-xs font-mono text-main leading-relaxed resize-y focus:outline-none"
              @input="handleEditorInput"
              @keydown.ctrl.s.prevent="handleManualSave"
              @keydown.meta.s.prevent="handleManualSave"
            ></textarea>
          </div>
        </div>
      </section>

      <!-- 面板 C：导入项目与演示模板 -->
      <section
        v-show="props.activePane === 'import'"
        data-studio-tour="import"
        aria-label="导入本地前端源码"
        class="flex-1 min-h-0 overflow-y-auto p-3 space-y-3"
      >
        <div class="space-y-3">
          <div class="flex items-center justify-between gap-2 text-xs px-1">
            <span class="text-muted">当前工程</span>
            <span class="font-semibold text-main truncate max-w-[180px]" :title="store.projectTitle">
              {{ store.projectTitle }}
            </span>
          </div>

          <div
            class="rounded-2xl border border-dashed p-3.5 text-center space-y-2.5 transition-all"
            :class="
              isDragOver
                ? 'border-primary bg-primary/10'
                : 'border-subtle bg-elevated/45 hover:border-primary/45'
            "
          >
            <div class="flex items-center justify-center gap-1.5 text-xs text-muted">
              <Upload class="w-4 h-4 text-primary-light" />
              <span>拖拽文件或文件夹至此导入</span>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                class="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium glass-panel hover:border-primary/45 text-main transition-all"
                @click="multiFileInputRef?.click()"
              >
                <FileUp class="w-4 h-4 text-primary-light shrink-0" />
                <span>多文件</span>
              </button>
              <button
                type="button"
                class="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium glass-panel hover:border-primary/45 text-main transition-all"
                @click="dirInputRef?.click()"
              >
                <FolderOpen class="w-4 h-4 text-cyber-cyan shrink-0" />
                <span>文件夹</span>
              </button>
            </div>
          </div>

          <p v-if="importNotice" class="text-xs studio-badge-emerald px-2.5 py-1.5 rounded-xl border leading-snug">
            {{ importNotice }}
          </p>
          <p v-if="importError" class="text-xs studio-badge-rose px-2.5 py-1.5 rounded-xl border leading-snug" role="alert">
            {{ importError }}
          </p>
        </div>

        <div aria-label="演示模板列表" class="space-y-1.5 pt-2 border-t border-subtle">
          <div class="px-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
            内置演示模板
          </div>
          <button
            v-for="tpl in TEMPLATE_ITEMS"
            :key="tpl.id"
            type="button"
            class="w-full p-2.5 rounded-xl flex items-center gap-2.5 text-left transition-all border"
            :class="
              store.projectTitle === tpl.title ||
              (tpl.id === 'saas-landing' && store.projectTitle.includes('SaaS')) ||
              (tpl.id === 'metrics-dashboard' && store.projectTitle.includes('指标')) ||
              (tpl.id === 'vue-pricing-card' && store.projectTitle.includes('Vue'))
                ? 'bg-primary/15 border-primary/35 text-main font-medium'
                : 'border-transparent bg-elevated/40 hover:bg-elevated/80 hover:border-subtle text-sub hover:text-main'
            "
            @click="store.loadTemplate(tpl.id)"
          >
            <LayoutTemplate
              v-if="tpl.id === 'saas-landing'"
              class="w-4 h-4 text-primary-light shrink-0"
            />
            <BarChart3
              v-else-if="tpl.id === 'metrics-dashboard'"
              class="w-4 h-4 text-cyber-cyan shrink-0"
            />
            <Cpu v-else class="w-4 h-4 text-emerald-500 shrink-0" />

            <span class="flex-1 text-xs font-medium text-main truncate">{{ tpl.title }}</span>
            <span class="text-[11px] px-1.5 py-0.5 rounded-lg bg-card border border-subtle text-sub shrink-0">
              {{ tpl.badge }}
            </span>
          </button>
        </div>
      </section>

      <!-- 面板 D：四态依赖解析清单 -->
      <section
        v-show="props.activePane === 'deps'"
        aria-label="四态依赖解析清单"
        class="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2"
      >
        <div
          v-if="store.dependencies.length === 0"
          class="px-4 py-10 text-center text-xs text-muted"
        >
          当前页面未引用外部 CSS / JS / ESM 模块依赖。
        </div>

        <div
          v-for="dep in store.dependencies"
          v-else
          :key="dep.id"
          class="p-3 rounded-xl bg-elevated/45 border border-subtle space-y-2 hover:border-primary/35 transition-colors"
        >
          <div class="flex items-start justify-between gap-2">
            <span class="text-xs font-mono text-main break-all leading-snug">
              {{ dep.rawSpecifier }}
            </span>
            <span
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-medium shrink-0"
              :class="getDependencyStatusMeta(dep.status).badgeClass"
            >
              <CheckCircle2 v-if="dep.status === 'resolved_local'" class="w-3 h-3" />
              <Cpu v-else-if="dep.status === 'compiled_sfc'" class="w-3 h-3" />
              <Globe v-else-if="dep.status === 'resolved_cdn'" class="w-3 h-3" />
              <AlertTriangle v-else class="w-3 h-3" />
              <span>{{ getDependencyStatusMeta(dep.status).label }}</span>
            </span>
          </div>

          <div class="flex items-center justify-between gap-2 text-xs text-muted">
            <span class="truncate">来源: {{ dep.sourceFile }}</span>
            <span v-if="dep.resolvedTarget" class="truncate font-mono text-sub">
              -&gt; {{ dep.resolvedTarget }}
            </span>
          </div>

          <p
            v-if="dep.cdnUrl && dep.status === 'resolved_cdn'"
            class="text-xs font-mono studio-badge-indigo break-all px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-1.5"
          >
            <span class="truncate">{{ dep.cdnUrl }}</span>
            <button
              v-if="store.cdnMappings[dep.rawSpecifier]"
              type="button"
              class="text-muted hover:text-rose-500 shrink-0"
              title="移除自定义 CDN 映射"
              aria-label="移除自定义 CDN 映射"
              @click="clearCdnMapping(dep)"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </p>

          <p v-if="dep.message && dep.status === 'missing_external'" class="text-xs studio-badge-amber px-2 py-1 rounded-lg border">
            {{ dep.message }}
          </p>

          <div v-if="dep.status === 'missing_external'" class="pt-1 flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="px-2.5 py-1 rounded-xl text-xs font-medium bg-card hover:bg-elevated text-main border border-subtle transition-colors"
              @click="triggerSupplementLocalFile(dep)"
            >
              补充本地文件
            </button>
            <button
              type="button"
              class="px-2.5 py-1 rounded-xl text-xs font-medium bg-primary/15 hover:bg-primary/25 text-primary-light border border-primary/35 transition-colors flex items-center gap-1"
              @click="handleQuickMapEsmSh(dep)"
            >
              <Link2 class="w-3.5 h-3.5" />
              <span>映射 esm.sh</span>
            </button>
            <button
              type="button"
              class="px-2.5 py-1 rounded-xl text-xs font-medium bg-card hover:bg-elevated text-sub border border-subtle transition-colors"
              @click="openCustomCdnEditor(dep)"
            >
              手填 URL
            </button>
          </div>

          <div v-if="editingCdnDepId === dep.id" class="pt-1.5 flex items-center gap-1.5">
            <input
              v-model="customCdnUrl"
              type="url"
              placeholder="https://esm.sh/package"
              aria-label="输入 CDN 地址"
              class="flex-1 min-w-0 px-2.5 py-1 rounded-xl bg-page border border-subtle text-xs font-mono text-main focus:outline-none focus:border-primary/60"
              @keydown.enter.prevent="submitCustomCdnUrl(dep)"
            />
            <button
              type="button"
              class="px-3 py-1 rounded-xl text-xs font-medium cyber-btn-primary shrink-0"
              @click="submitCustomCdnUrl(dep)"
            >
              应用
            </button>
            <button
              type="button"
              class="p-1 rounded-lg text-muted hover:text-main"
              aria-label="取消输入"
              @click="editingCdnDepId = null"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </section>
    </div>

    <!-- 跨层级 Teleport 自定义页面与模态框下拉选择浮层（主站 glass-modal 风格） -->
    <Teleport to="body">
      <div
        v-if="isSceneMenuOpen"
        id="studio-scene-listbox"
        ref="sceneMenuRef"
        role="listbox"
        aria-label="页面与模态框列表"
        :style="sceneMenuStyle"
        class="rounded-2xl glass-modal border border-subtle shadow-2xl overflow-hidden flex flex-col text-main"
        @keydown="handleSceneComboboxKeydown"
      >
        <!-- 顶部搜索与分类筛选头 -->
        <div class="p-2.5 border-b border-subtle bg-elevated/45 space-y-2 shrink-0">
          <div class="relative">
            <Search class="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref="sceneMenuSearchRef"
              v-model="sceneSearchQuery"
              type="text"
              aria-label="下拉框内搜索页面或弹窗"
              placeholder="搜索页面标题、选择器或 ID..."
              class="w-full pl-9 pr-8 py-2 rounded-xl bg-card border border-subtle text-sm text-main placeholder:text-muted focus:outline-none focus:border-primary/60"
            />
            <button
              v-if="sceneSearchQuery"
              type="button"
              aria-label="清空搜索"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-main"
              @click="sceneSearchQuery = ''"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <div class="grid grid-cols-3 gap-1.5 text-xs">
            <button
              type="button"
              class="px-2.5 py-1.5 rounded-xl border transition-colors font-medium"
              :class="
                sceneCategoryFilter === 'all'
                  ? 'bg-primary/15 border-primary/45 text-main'
                  : 'bg-card/60 border-subtle text-sub hover:text-main'
              "
              @click="sceneCategoryFilter = 'all'"
            >
              全部 ({{ store.allScenes.length }})
            </button>
            <button
              type="button"
              class="px-2.5 py-1.5 rounded-xl border transition-colors font-medium"
              :class="
                sceneCategoryFilter === 'page'
                  ? 'studio-badge-cyan'
                  : 'bg-card/60 border-subtle text-sub hover:text-main'
              "
              @click="sceneCategoryFilter = 'page'"
            >
              页面 ({{ pageScenes.length }})
            </button>
            <button
              type="button"
              class="px-2.5 py-1.5 rounded-xl border transition-colors font-medium"
              :class="
                sceneCategoryFilter === 'modal'
                  ? 'studio-badge-indigo'
                  : 'bg-card/60 border-subtle text-sub hover:text-main'
              "
              @click="sceneCategoryFilter = 'modal'"
            >
              弹窗 ({{ modalScenes.length }})
            </button>
          </div>
        </div>

        <!-- 滚动选项列表 -->
        <div class="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
          <!-- 默认初始视图 -->
          <button
            type="button"
            role="option"
            data-scene-id=""
            :aria-selected="!store.activeSceneId"
            class="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors border"
            :class="
              !store.activeSceneId
                ? 'bg-primary/15 border-primary/40 text-main'
                : 'border-transparent hover:bg-elevated/70 text-sub hover:text-main'
            "
            @click="handlePickSceneFromMenu(null)"
          >
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="text-[11px] px-2 py-0.5 rounded-lg bg-elevated border border-subtle text-sub font-mono shrink-0">
                默认
              </span>
              <div class="min-w-0">
                <div class="text-sm font-medium text-main truncate">默认初始视图</div>
                <div class="text-xs font-mono text-muted truncate">{{ store.entryFile }}</div>
              </div>
            </div>
            <Check v-if="!store.activeSceneId" class="w-4 h-4 text-primary-light shrink-0" />
          </button>

          <!-- 页面视图分组 -->
          <div v-if="filteredPageScenes.length > 0" class="space-y-1">
            <div class="px-2.5 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
              页面视图 ({{ filteredPageScenes.length }})
            </div>
            <button
              v-for="sc in filteredPageScenes"
              :key="sc.id"
              type="button"
              role="option"
              :data-scene-id="sc.id"
              :aria-selected="store.activeSceneId === sc.id"
              class="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors border"
              :class="
                store.activeSceneId === sc.id
                  ? 'bg-primary/15 border-primary/40 text-main'
                  : 'border-transparent hover:bg-elevated/70 text-sub hover:text-main'
              "
              @click="handlePickSceneFromMenu(sc.id)"
            >
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="text-[11px] px-2 py-0.5 rounded-lg studio-badge-cyan border font-mono shrink-0">
                  页面
                </span>
                <div class="min-w-0">
                  <div class="text-sm font-medium text-main truncate">{{ sc.label }}</div>
                  <div class="text-xs font-mono text-muted truncate">{{ sc.selector }}</div>
                </div>
              </div>
              <Check v-if="store.activeSceneId === sc.id" class="w-4 h-4 text-primary-light shrink-0" />
            </button>
          </div>

          <!-- 模态框 / 浮层分组 -->
          <div v-if="filteredModalScenes.length > 0" class="space-y-1">
            <div class="px-2.5 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
              模态框 / 浮层 ({{ filteredModalScenes.length }})
            </div>
            <button
              v-for="sc in filteredModalScenes"
              :key="sc.id"
              type="button"
              role="option"
              :data-scene-id="sc.id"
              :aria-selected="store.activeSceneId === sc.id"
              class="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors border"
              :class="
                store.activeSceneId === sc.id
                  ? 'bg-primary/15 border-primary/40 text-main'
                  : 'border-transparent hover:bg-elevated/70 text-sub hover:text-main'
              "
              @click="handlePickSceneFromMenu(sc.id)"
            >
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="text-[11px] px-2 py-0.5 rounded-lg studio-badge-indigo border font-mono shrink-0">
                  弹窗
                </span>
                <div class="min-w-0">
                  <div class="text-sm font-medium text-main truncate">{{ sc.label }}</div>
                  <div class="text-xs font-mono text-muted truncate">{{ sc.selector }}</div>
                </div>
              </div>
              <Check v-if="store.activeSceneId === sc.id" class="w-4 h-4 text-primary-light shrink-0" />
            </button>
          </div>

          <p
            v-if="filteredPageScenes.length === 0 && filteredModalScenes.length === 0"
            class="px-3 py-4 text-center text-xs text-muted"
          >
            未匹配到符合条件的页面或弹窗视图
          </p>
        </div>
      </div>
    </Teleport>
  </aside>
</template>
