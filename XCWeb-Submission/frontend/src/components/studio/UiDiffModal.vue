<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  X,
  History,
  Download,
  Copy,
  Check,
  FileCode2,
  GitCompare,
  RotateCcw,
} from 'lucide-vue-next'
import type { StudioSnapshot, StudioVirtualFile } from '@/types/uiStudio'
import { useUiStudioStore } from '@/stores/uiStudioStore'
import { useBackdropClose } from '@/composables/useBackdropClose'
import {
  compileOverrideRulesToCss,
  computeUnifiedDiff,
} from '@/utils/uiStudioPatch'

const props = withDefaults(
  defineProps<{
    open: boolean
    initialSnapshotId?: string | null
  }>(),
  {
    initialSnapshotId: null,
  },
)

const emit = defineEmits<{
  (e: 'close'): void
}>()

const uiStudioStore = useUiStudioStore()
const { onBackdropMouseDown, onBackdropClick } = useBackdropClose(() => emit('close'))

const activeTab = ref<'diff' | 'export'>('diff')
const compareMode = ref<'step' | 'baseline'>('step')
const selectedSnapshotId = ref<string>('')

const exportedSingleHtml = ref<string>('')
const exportLoading = ref<boolean>(false)
const copiedSingleHtml = ref<boolean>(false)
const copiedFilePath = ref<string>('')

const sourceLabelMap: Record<StudioSnapshot['source'], string> = {
  init: '初始导入',
  import: '初始导入',
  manual: '手动盒模型',
  ai: 'AI Patch',
}

const sourceBadgeClassMap: Record<StudioSnapshot['source'], string> = {
  init: 'bg-slate-500/15 text-sub border-subtle',
  import: 'bg-cyber-cyan/15 text-cyber-cyan border-cyber-cyan/30',
  manual: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  ai: 'bg-primary/15 text-primary-light border-primary/35',
}

watch(
  () => [props.open, props.initialSnapshotId, uiStudioStore.snapshotIndex],
  () => {
    if (!props.open) return
    if (
      props.initialSnapshotId &&
      uiStudioStore.snapshots.some((s) => s.id === props.initialSnapshotId)
    ) {
      selectedSnapshotId.value = props.initialSnapshotId
      activeTab.value = 'diff'
      return
    }
    const currentSnap = uiStudioStore.snapshots[uiStudioStore.snapshotIndex]
    if (currentSnap) {
      selectedSnapshotId.value = currentSnap.id
    } else if (uiStudioStore.snapshots.length > 0) {
      selectedSnapshotId.value =
        uiStudioStore.snapshots[uiStudioStore.snapshots.length - 1].id
    }
  },
  { immediate: true },
)

const orderedSnapshots = computed(() =>
  uiStudioStore.snapshots.map((snap, index) => ({ snap, index })).reverse(),
)

const activeSnapshotEntry = computed(() => {
  const idx = uiStudioStore.snapshots.findIndex((s) => s.id === selectedSnapshotId.value)
  if (idx >= 0) {
    return { snap: uiStudioStore.snapshots[idx], index: idx }
  }
  const fallbackIdx = Math.max(0, uiStudioStore.snapshots.length - 1)
  const fallback = uiStudioStore.snapshots[fallbackIdx]
  return fallback ? { snap: fallback, index: fallbackIdx } : null
})

interface FileDiffBlock {
  path: string
  diffText: string
}

const diffBlocks = computed<FileDiffBlock[]>(() => {
  const entry = activeSnapshotEntry.value
  if (!entry) return []

  const { snap } = entry
  const baselineSnap =
    compareMode.value === 'baseline' && uiStudioStore.snapshots[0]
      ? uiStudioStore.snapshots[0]
      : snap

  const beforeFiles =
    compareMode.value === 'baseline' ? baselineSnap.filesBefore : snap.filesBefore
  const afterFiles = snap.filesAfter

  const allPaths = Array.from(
    new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)]),
  ).sort()

  const blocks: FileDiffBlock[] = []
  for (const filePath of allPaths) {
    const beforeText = beforeFiles[filePath] ?? ''
    const afterText = afterFiles[filePath] ?? ''
    const diffText = computeUnifiedDiff(beforeText, afterText, filePath)
    if (diffText) {
      blocks.push({ path: filePath, diffText })
    }
  }

  const beforeOverrides =
    compareMode.value === 'baseline'
      ? baselineSnap.overridesBefore
      : snap.overridesBefore
  const beforeCss = compileOverrideRulesToCss(beforeOverrides, { important: false })
  const afterCss = compileOverrideRulesToCss(snap.overridesAfter, { important: false })
  const overrideDiff = computeUnifiedDiff(
    beforeCss,
    afterCss,
    'styles/studio-overrides.css',
  )
  if (overrideDiff) {
    blocks.push({
      path: 'styles/studio-overrides.css',
      diffText: overrideDiff,
    })
  }

  return blocks
})

const cleanFilesList = computed<StudioVirtualFile[]>(() => {
  if (!props.open) return []
  return uiStudioStore.exportCleanFiles()
})

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function getDiffLineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) {
    return 'text-muted font-semibold bg-elevated/40'
  }
  if (line.startsWith('@@')) {
    return 'text-cyber-cyan bg-cyber-cyan/10 font-semibold'
  }
  if (line.startsWith('+')) {
    return 'bg-emerald-500/15 text-emerald-500'
  }
  if (line.startsWith('-')) {
    return 'bg-rose-500/15 text-rose-500'
  }
  return 'text-sub'
}

async function handleSelectSnapshot(snapId: string, jumpToIt = false) {
  selectedSnapshotId.value = snapId
  if (jumpToIt) {
    await uiStudioStore.jumpToSnapshot(snapId)
  }
}

async function handleExportSingleHtml(downloadNow = false) {
  exportLoading.value = true
  try {
    const html = await uiStudioStore.exportSingleHtml()
    exportedSingleHtml.value = html
    activeTab.value = 'export'
    if (downloadNow) {
      triggerDownload(
        html,
        `${(uiStudioStore.projectTitle || 'xcweb-ui-studio').replace(/[\\/:*?"<>|\s]+/g, '_')}.html`,
      )
    }
  } finally {
    exportLoading.value = false
  }
}

async function handleShowAllCleanFiles() {
  activeTab.value = 'export'
  if (!exportedSingleHtml.value) {
    await handleExportSingleHtml(false)
  }
}

function triggerDownload(content: string, filename: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

async function copySingleHtml() {
  if (!exportedSingleHtml.value) {
    await handleExportSingleHtml(false)
  }
  if (!exportedSingleHtml.value) return
  try {
    await navigator.clipboard.writeText(exportedSingleHtml.value)
    copiedSingleHtml.value = true
    window.setTimeout(() => {
      copiedSingleHtml.value = false
    }, 2000)
  } catch {
    // 忽略剪贴板权限异常
  }
}

async function copyCleanFile(file: StudioVirtualFile) {
  try {
    await navigator.clipboard.writeText(file.content)
    copiedFilePath.value = file.path
    window.setTimeout(() => {
      if (copiedFilePath.value === file.path) {
        copiedFilePath.value = ''
      }
    }, 2000)
  } catch {
    // 忽略剪贴板权限异常
  }
}

function handleEscapeKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.open) {
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleEscapeKey)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleEscapeKey)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      role="dialog"
      aria-modal="true"
      aria-label="变更历史对比与纯净导出"
      class="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-5 bg-black/75 backdrop-blur-md"
      @mousedown="onBackdropMouseDown"
      @click="onBackdropClick"
    >
      <div
        class="w-full max-w-6xl h-[86vh] flex flex-col rounded-2xl glass-modal border border-subtle shadow-2xl overflow-hidden animate-slide-up"
      >
        <!-- 顶部工具与动作栏 -->
        <div
          class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-subtle bg-elevated/45 shrink-0"
        >
          <div class="flex items-center gap-3">
            <div class="flex items-center gap-2 text-sm font-semibold text-main">
              <GitCompare class="w-4 h-4 text-cyber-cyan" />
              <span>变更历史 Diff 与纯净源码导出</span>
            </div>
            <div class="inline-flex items-center p-0.5 rounded-xl bg-elevated border border-subtle text-xs">
              <button
                type="button"
                class="px-2.5 py-1 rounded-lg transition-colors"
                :class="activeTab === 'diff' ? 'bg-primary text-white font-medium' : 'text-sub hover:text-main'"
                @click="activeTab = 'diff'"
              >
                Diff 对比
              </button>
              <button
                type="button"
                class="px-2.5 py-1 rounded-lg transition-colors"
                :class="activeTab === 'export' ? 'bg-primary text-white font-medium' : 'text-sub hover:text-main'"
                @click="handleShowAllCleanFiles"
              >
                纯净导出 ({{ cleanFilesList.length }})
              </button>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              :disabled="exportLoading"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl cyber-btn-primary font-medium"
              @click="handleExportSingleHtml(true)"
            >
              <Download class="w-3.5 h-3.5" />
              <span>{{ exportLoading ? '生成中...' : '导出纯净单文件 HTML' }}</span>
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-elevated hover:bg-card border border-subtle text-sub hover:text-main transition-colors"
              @click="handleShowAllCleanFiles"
            >
              <FileCode2 class="w-3.5 h-3.5 text-primary-light" />
              <span>导出全部干净源码文件</span>
            </button>
            <button
              type="button"
              class="p-1.5 rounded-lg text-muted hover:text-main hover:bg-elevated transition-colors"
              aria-label="关闭窗口"
              @click="emit('close')"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- 主体双栏区 -->
        <div class="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          <!-- 左侧：修改历史时间轴 -->
          <aside class="w-full md:w-72 border-b md:border-b-0 md:border-r border-subtle bg-card/40 flex flex-col max-h-48 md:max-h-none shrink-0">
            <div class="px-3 py-2 border-b border-subtle flex items-center justify-between text-xs text-sub font-medium shrink-0">
              <span class="flex items-center gap-1.5">
                <History class="w-3.5 h-3.5 text-primary-light" />
                <span>版本时间轴 ({{ uiStudioStore.snapshots.length }})</span>
              </span>
              <span class="text-[10px] text-muted">点击查看 / 可回跳</span>
            </div>

            <div class="flex-1 overflow-y-auto p-2 space-y-1.5">
              <div
                v-for="item in orderedSnapshots"
                :key="item.snap.id"
                class="rounded-xl p-2.5 border transition-all cursor-pointer space-y-1.5"
                :class="
                  activeSnapshotEntry?.snap.id === item.snap.id
                    ? 'bg-primary/12 border-primary/45'
                    : 'bg-elevated/40 border-subtle hover:border-primary/30'
                "
                @click="handleSelectSnapshot(item.snap.id, false)"
              >
                <div class="flex items-center justify-between gap-1.5">
                  <span
                    class="px-1.5 py-0.5 rounded border text-[10px] font-medium"
                    :class="sourceBadgeClassMap[item.snap.source]"
                  >
                    {{ sourceLabelMap[item.snap.source] }}
                  </span>
                  <span class="text-[10px] font-mono text-muted">
                    {{ formatTime(item.snap.timestamp) }}
                  </span>
                </div>

                <div class="text-xs font-medium text-main leading-snug">
                  {{ item.snap.summary }}
                </div>

                <div class="flex items-center justify-between gap-2 pt-0.5">
                  <span
                    v-if="item.index === uiStudioStore.snapshotIndex"
                    class="text-[10px] font-mono text-emerald-400"
                  >
                    当前生效版本
                  </span>
                  <span v-else class="text-[10px] font-mono text-muted">
                    #{{ item.index + 1 }}
                  </span>

                  <button
                    v-if="item.index !== uiStudioStore.snapshotIndex"
                    type="button"
                    class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-elevated hover:bg-primary/20 text-[10px] text-primary-light border border-subtle transition-colors"
                    @click.stop="handleSelectSnapshot(item.snap.id, true)"
                  >
                    <RotateCcw class="w-2.5 h-2.5" />
                    <span>回跳此节点</span>
                  </button>
                </div>
              </div>
            </div>
          </aside>

          <!-- 右侧主内容区：Unified Diff 或 纯净源码导出 -->
          <div class="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-page/40">
            <!-- 视图 A：Unified Diff -->
            <template v-if="activeTab === 'diff'">
              <div class="px-4 py-2 border-b border-subtle flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 bg-card/30">
                <div class="text-sub">
                  <span class="font-semibold text-main">
                    {{ activeSnapshotEntry?.snap.summary || '暂无快照' }}
                  </span>
                  <span v-if="activeSnapshotEntry?.snap.targetSelector" class="ml-2 font-mono text-[11px] text-muted">
                    ({{ activeSnapshotEntry.snap.targetSelector }})
                  </span>
                </div>

                <div class="inline-flex items-center p-0.5 rounded-lg bg-elevated border border-subtle text-[11px]">
                  <button
                    type="button"
                    class="px-2 py-0.5 rounded-md transition-colors"
                    :class="compareMode === 'step' ? 'bg-primary text-white' : 'text-sub hover:text-main'"
                    @click="compareMode = 'step'"
                  >
                    单步增量 Diff
                  </button>
                  <button
                    type="button"
                    class="px-2 py-0.5 rounded-md transition-colors"
                    :class="compareMode === 'baseline' ? 'bg-primary text-white' : 'text-sub hover:text-main'"
                    @click="compareMode = 'baseline'"
                  >
                    相对初始基线 Diff
                  </button>
                </div>
              </div>

              <div class="flex-1 overflow-auto p-4 space-y-4">
                <div
                  v-if="diffBlocks.length === 0"
                  class="py-16 text-center text-xs text-muted space-y-1.5"
                >
                  <p class="text-sub font-medium">当前快照节点暂无文件行级差异</p>
                  <p>这是工作区初始化导入节点，或与对比基线内容完全一致。</p>
                </div>

                <div
                  v-for="block in diffBlocks"
                  :key="block.path"
                  class="rounded-xl border border-subtle overflow-hidden bg-card/80"
                >
                  <div class="px-3 py-2 border-b border-subtle bg-elevated/60 flex items-center justify-between text-xs font-mono text-main">
                    <span>{{ block.path }}</span>
                    <span class="text-[10px] text-muted">Unified Diff</span>
                  </div>
                  <div class="overflow-x-auto font-mono text-xs leading-relaxed py-1">
                    <div
                      v-for="(line, lIdx) in block.diffText.split('\n')"
                      :key="lIdx"
                      class="px-3 py-0.5 whitespace-pre"
                      :class="getDiffLineClass(line)"
                    >
                      {{ line || ' ' }}
                    </div>
                  </div>
                </div>
              </div>
            </template>

            <!-- 视图 B：纯净导出动作与全部干净源码 -->
            <template v-else>
              <div class="flex-1 overflow-auto p-4 space-y-4">
                <!-- 单文件纯净 HTML 导出卡片 -->
                <div class="rounded-xl border border-subtle bg-card/80 overflow-hidden">
                  <div class="px-3.5 py-2.5 border-b border-subtle bg-elevated/55 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div class="text-xs font-semibold text-main">
                        纯净单文件 HTML（已彻底剥离探针脚本、覆盖层与 data-xc-node 标记）
                      </div>
                      <div class="text-[11px] text-muted">
                        已自动合并全部可视化盒模型样式与 AI Patch 改写，可直接独立部署运行
                      </div>
                    </div>
                    <div class="flex items-center gap-1.5 text-xs">
                      <button
                        type="button"
                        class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-elevated border border-subtle text-sub hover:text-main transition-colors"
                        @click="copySingleHtml"
                      >
                        <Check v-if="copiedSingleHtml" class="w-3.5 h-3.5 text-emerald-400" />
                        <Copy v-else class="w-3.5 h-3.5" />
                        <span>{{ copiedSingleHtml ? '已复制 HTML' : '复制 HTML' }}</span>
                      </button>
                      <button
                        type="button"
                        class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg cyber-btn-primary font-medium"
                        @click="handleExportSingleHtml(true)"
                      >
                        <Download class="w-3.5 h-3.5" />
                        <span>下载单文件</span>
                      </button>
                    </div>
                  </div>

                  <pre class="max-h-56 overflow-auto p-3 text-[11px] font-mono text-sub leading-relaxed m-0 whitespace-pre-wrap break-all">{{ exportedSingleHtml || '点击上方按钮生成纯净单文件 HTML...' }}</pre>
                </div>

                <!-- 全部干净源码文件清单 -->
                <div class="space-y-3">
                  <div class="text-xs font-semibold text-main flex items-center justify-between">
                    <span>全部干净源码文件 ({{ cleanFilesList.length }})</span>
                    <span class="text-[11px] font-normal text-muted">支持逐个复制或单独下载</span>
                  </div>

                  <div
                    v-for="file in cleanFilesList"
                    :key="file.path"
                    class="rounded-xl border border-subtle bg-card/80 overflow-hidden"
                  >
                    <div class="px-3.5 py-2 border-b border-subtle bg-elevated/55 flex items-center justify-between gap-2 text-xs">
                      <div class="flex items-center gap-2 min-w-0">
                        <FileCode2 class="w-3.5 h-3.5 text-primary-light shrink-0" />
                        <span class="font-mono font-semibold text-main truncate">{{ file.path }}</span>
                        <span class="text-[10px] font-mono text-muted">
                          {{ file.content.length }} 字符
                        </span>
                      </div>

                      <div class="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-elevated border border-subtle text-sub hover:text-main transition-colors"
                          @click="copyCleanFile(file)"
                        >
                          <Check v-if="copiedFilePath === file.path" class="w-3 h-3 text-emerald-400" />
                          <Copy v-else class="w-3 h-3" />
                          <span>{{ copiedFilePath === file.path ? '已复制' : '复制源码' }}</span>
                        </button>
                        <button
                          type="button"
                          class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-primary/15 hover:bg-primary/25 border border-primary/35 text-primary-light transition-colors"
                          @click="triggerDownload(file.content, file.path.split('/').pop() || 'source.txt')"
                        >
                          <Download class="w-3 h-3" />
                          <span>下载</span>
                        </button>
                      </div>
                    </div>
                    <pre class="max-h-48 overflow-auto p-3 text-[11px] font-mono text-sub leading-relaxed m-0 whitespace-pre-wrap break-all">{{ file.content }}</pre>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
