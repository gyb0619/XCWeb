<script setup lang="ts">
import { computed, ref } from 'vue'
import { Wrench, Play, ShieldCheck, AlertTriangle, Send } from 'lucide-vue-next'
import { useConfigStore } from '@/stores/configStore'
import { useChatStore } from '@/stores/chatStore'
import { executeCustomToolInWorker } from '@/utils/sandboxWorker'

const props = withDefaults(
  defineProps<{
    toolName: string
    rawJson: string
    isStreaming?: boolean
  }>(),
  {
    isStreaming: false,
  },
)

const configStore = useConfigStore()
const chatStore = useChatStore()

const execResult = ref<string>('')
const execError = ref<string | null>(null)
const execDurationMs = ref<number | null>(null)
const isRunning = ref<boolean>(false)
const hasExecuted = ref<boolean>(false)
const hasReportedToAi = ref<boolean>(false)

const matchedTool = computed(() =>
  configStore.customTools.find(
    (t) => t.name.toLowerCase() === (props.toolName || '').toLowerCase(),
  ),
)

const parsedArgs = computed<Record<string, unknown> | null>(() => {
  if (!props.rawJson || props.isStreaming) return null
  try {
    return JSON.parse(props.rawJson.trim()) as Record<string, unknown>
  } catch {
    return null
  }
})

// 强制由用户显式点击并在无 DOM / 无 Storage / 无网络权限的 Web Worker 隔离沙箱中执行
async function runTool() {
  if (isRunning.value) return
  execError.value = null
  execResult.value = ''
  execDurationMs.value = null
  const tool = matchedTool.value
  if (!tool) {
    execError.value = `未找到自定义工具「${props.toolName}」`
    return
  }
  const args = parsedArgs.value ?? {}
  isRunning.value = true
  try {
    const { output, durationMs } = await executeCustomToolInWorker(
      tool.handlerCode,
      args,
      2000,
    )
    execDurationMs.value = durationMs
    execResult.value =
      typeof output === 'string' ? output : JSON.stringify(output, null, 2)
    hasExecuted.value = true
  } catch (err: unknown) {
    const e = err as Error
    execError.value = e?.message || '隔离沙箱执行出错'
  } finally {
    isRunning.value = false
  }
}

async function reportResultToAi() {
  if (hasReportedToAi.value || chatStore.isGenerating) return
  hasReportedToAi.value = true
  const summary = execError.value
    ? `工具 \`${props.toolName}\` 执行出错：${execError.value}`
    : `**工具 \`${props.toolName}\` 执行结果**  \n\`${execResult.value.replace(/\s+/g, ' ').slice(0, 300)}\``
  await chatStore.sendMessage(summary, { kind: 'ask_reply' })
}
</script>

<template>
  <div class="rounded-xl glass-panel border border-subtle p-3.5 space-y-2.5 text-xs">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <div
          class="w-6 h-6 rounded-lg bg-cyber-cyan/15 border border-cyber-cyan/35 flex items-center justify-center text-cyber-cyan shrink-0"
        >
          <Wrench class="w-3.5 h-3.5" />
        </div>
        <div class="min-w-0">
          <div class="font-semibold text-main truncate">
            {{ matchedTool?.title || `自定义工具 · ${toolName}` }}
          </div>
          <div class="text-[10px] text-muted font-mono">
            tool:{{ toolName }} · 需人工确认在 Worker 隔离沙箱运行
          </div>
        </div>
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <button
          v-if="!isStreaming && matchedTool"
          type="button"
          :disabled="isRunning"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary/15 text-primary-light border border-primary/35 hover:bg-primary/25 transition-colors disabled:opacity-50"
          @click="runTool"
        >
          <Play class="w-3 h-3" />
          <span>{{ isRunning ? '沙箱执行中...' : (hasExecuted ? '重新在沙箱运行' : '在隔离沙箱中运行') }}</span>
        </button>
        <span
          v-if="hasExecuted && !execError"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-500 border border-emerald-500/30"
        >
          <ShieldCheck class="w-3 h-3" />
          <span>隔离 Worker 沙箱已执行{{ execDurationMs !== null ? ` (${execDurationMs}ms)` : '' }}</span>
        </span>
      </div>
    </div>

    <div v-if="isStreaming" class="text-sub animate-pulse">
      正在生成工具调用参数...
    </div>

    <template v-else>
      <div class="rounded-lg bg-elevated/60 border border-subtle p-2 font-mono text-[11px] text-sub overflow-x-auto">
        <div class="text-[10px] text-muted mb-1">待审核输入参数 (args)：</div>
        <pre class="whitespace-pre-wrap break-all">{{ rawJson.trim() }}</pre>
      </div>

      <div
        v-if="!matchedTool"
        class="rounded-lg bg-amber-500/10 border border-amber-500/30 p-2 text-amber-400"
      >
        未在当前自定义工具库中找到「{{ toolName }}」，请先前往自定义工具工坊注册后运行。
      </div>

      <div
        v-if="execError"
        class="rounded-lg bg-red-500/10 border border-red-500/30 p-2.5 text-red-400 flex items-start gap-2"
      >
        <AlertTriangle class="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <span>{{ execError }}</span>
      </div>

      <div
        v-else-if="hasExecuted"
        class="rounded-lg bg-elevated/80 border border-subtle p-2.5 font-mono text-[11px] text-main overflow-x-auto"
      >
        <div class="text-[10px] text-muted mb-1">运行输出：</div>
        <pre class="whitespace-pre-wrap break-all">{{ execResult }}</pre>
      </div>

      <div v-if="hasExecuted && !hasReportedToAi" class="flex justify-end">
        <button
          type="button"
          :disabled="chatStore.isGenerating"
          class="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-primary/15 text-primary-light border border-primary/35 hover:bg-primary/25 text-[11px] font-medium transition-colors"
          @click="reportResultToAi"
        >
          <Send class="w-3 h-3" />
          <span>将结果发给 AI 继续总结</span>
        </button>
      </div>
    </template>
  </div>
</template>
