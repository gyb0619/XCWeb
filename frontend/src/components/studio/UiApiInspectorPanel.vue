<script setup lang="ts">
import { computed, ref } from 'vue'
import { Globe, Play, Search, X } from 'lucide-vue-next'
import { useUiStudioStore } from '@/stores/uiStudioStore'
import type { ElementApiCallItem } from '@/types/uiStudio'

const store = useUiStudioStore()
const searchQuery = ref<string>('')

const selected = computed(() => store.selectedElement)
const apiCalls = computed<ElementApiCallItem[]>(() => store.selectedElementApiCalls)

const filteredApiCalls = computed<ElementApiCallItem[]>(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return apiCalls.value
  return apiCalls.value.filter(
    (item) =>
      item.url.toLowerCase().includes(q) ||
      item.method.toLowerCase().includes(q) ||
      (item.handlerName || '').toLowerCase().includes(q) ||
      (item.sourceFile || '').toLowerCase().includes(q),
  )
})

function getMethodBadgeClass(method: string): string {
  switch ((method || 'GET').toUpperCase()) {
    case 'GET':
      return 'studio-badge-emerald'
    case 'POST':
      return 'studio-badge-sky'
    case 'PUT':
    case 'PATCH':
      return 'studio-badge-amber'
    case 'DELETE':
      return 'studio-badge-rose'
    default:
      return 'studio-badge-indigo'
  }
}

function getApiSourceLabel(source: ElementApiCallItem['source']): string {
  if (source === 'both') return '静态+动态'
  if (source === 'runtime') return '动态捕获'
  return '静态绑定'
}
</script>

<template>
  <div class="h-full min-h-0 flex flex-col bg-transparent">
    <!-- 顶部操作头 -->
    <div class="px-4 py-3 border-b border-subtle bg-card/45 flex items-center justify-between gap-2 shrink-0">
      <div v-if="selected" class="flex items-center gap-2 min-w-0">
        <span class="px-2 py-0.5 rounded-lg bg-primary/15 text-primary-light border border-primary/30 text-xs font-mono font-semibold shrink-0">
          &lt;{{ selected.tagName }}&gt;
        </span>
        <span class="text-xs font-mono text-main truncate" :title="selected.selector">
          {{ selected.selector }}
        </span>
      </div>
      <div v-else class="flex items-center gap-2 text-sm font-semibold text-main">
        <Globe class="w-4 h-4 text-primary-light shrink-0" />
        <span>接口调用</span>
      </div>

      <button
        v-if="selected"
        type="button"
        data-testid="probe-element-api-btn"
        :disabled="store.isProbingElementApi"
        class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium glass-panel hover:border-primary/50 text-main transition-all shrink-0 disabled:opacity-50"
        title="在沙箱内模拟点击该元素以捕获运行时 fetch / XHR 请求"
        @click="store.requestProbeSelectedElementApi()"
      >
        <Play class="w-3.5 h-3.5 text-cyber-cyan" />
        <span>{{ store.isProbingElementApi ? '探测中...' : '动态探测' }}</span>
      </button>
    </div>

    <!-- 搜索过滤框（超过 5 条接口时显示） -->
    <div v-if="selected && apiCalls.length > 5" class="px-3.5 py-2.5 border-b border-subtle bg-elevated/25 shrink-0">
      <div class="relative">
        <Search class="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          v-model="searchQuery"
          type="text"
          aria-label="过滤元素关联接口"
          placeholder="筛选接口路径、方法、处理函数或文件..."
          class="w-full pl-9 pr-8 py-1.5 rounded-xl bg-elevated/70 border border-subtle text-xs text-main placeholder:text-muted focus:outline-none focus:border-primary/60"
        />
        <button
          v-if="searchQuery"
          type="button"
          aria-label="清空接口过滤"
          class="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-main"
          @click="searchQuery = ''"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    <!-- 空状态与主站卡片式接口清单 -->
    <div
      data-testid="element-api-panel"
      aria-label="元素接口调用清单"
      class="flex-1 min-h-0 overflow-y-auto p-3 space-y-2"
    >
      <div
        v-if="!selected"
        class="px-5 py-12 text-center space-y-2.5"
      >
        <div class="w-11 h-11 rounded-2xl mx-auto flex items-center justify-center bg-primary/15 text-primary-light border border-primary/30 shadow-sm">
          <Globe class="w-5 h-5" />
        </div>
        <p class="text-sm font-semibold text-main">尚未选中目标元素</p>
        <p class="text-xs text-sub leading-relaxed">
          点击画布中的按钮、表单或菜单项，即可分析其调用的后端接口与触发链路。
        </p>
      </div>

      <div
        v-else-if="apiCalls.length === 0"
        class="px-5 py-10 text-center space-y-2"
      >
        <p class="text-sm font-medium text-sub">暂未匹配到静态接口绑定</p>
        <p class="text-xs text-muted leading-relaxed">
          可点击右上角「动态探测」，在隔离沙箱内模拟触发事件以捕获运行时 fetch / XHR 请求。
        </p>
      </div>

      <div
        v-else-if="filteredApiCalls.length === 0"
        class="px-5 py-8 text-center text-xs text-muted"
      >
        未匹配到符合条件的操作接口
      </div>

      <div
        v-for="api in filteredApiCalls"
        v-else
        :key="api.id"
        class="p-3 rounded-xl bg-elevated/45 hover:bg-elevated/75 border border-subtle hover:border-primary/35 transition-all space-y-1.5"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span
              class="px-2 py-0.5 rounded-lg border text-xs font-mono font-semibold shrink-0"
              :class="getMethodBadgeClass(api.method)"
            >
              {{ api.method }}
            </span>
            <code class="text-xs font-mono text-main truncate select-all" :title="api.url">
              {{ api.url }}
            </code>
          </div>
          <span class="text-[11px] px-2 py-0.5 rounded-lg bg-card text-sub border border-subtle shrink-0">
            {{ getApiSourceLabel(api.source) }}
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted font-mono">
          <span v-if="api.handlerName">{{ api.handlerName }}</span>
          <span v-if="api.sourceFile">{{ api.sourceFile }}{{ api.lineNumber ? `:${api.lineNumber}` : '' }}</span>
          <span v-else-if="api.detail || api.snippet">{{ api.detail || api.snippet }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
