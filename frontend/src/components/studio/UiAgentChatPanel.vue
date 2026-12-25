<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  Bot,
  Send,
  Square,
  Target,
  Globe,
  RotateCcw,
  GitCompare,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Trash2,
  X,
  Lock,
  Play,
} from 'lucide-vue-next'
import type { StudioAgentMessage, UiPatchOperation } from '@/types/uiStudio'
import { useUiStudioStore } from '@/stores/uiStudioStore'
import { useUiStudioStream } from '@/composables/useUiStudioStream'

const emit = defineEmits<{
  (e: 'open-diff', snapshotId?: string): void
}>()

const uiStudioStore = useUiStudioStore()
const {
  isStreaming,
  streamError,
  sendUiPrompt,
  abortStream,
  revertMessagePatch,
  reapplyMessagePatch,
} = useUiStudioStream()

const promptInput = ref<string>('')
const messagesContainerRef = ref<HTMLElement | null>(null)

interface QuickPresetChip {
  label: string
  prompt: string
}

const QUICK_PRESET_CHIPS: QuickPresetChip[] = [
  {
    label: '玻璃质感升级',
    prompt: '为当前目标区域升级半透明毛玻璃拟态质感，增加细腻边框高光与柔和立体投影。',
  },
  {
    label: '优化呼吸感间距',
    prompt: '优化当前元素与内部排版的留白、内边距与行距节奏，提升视觉呼吸感且保持原有人工调参。',
  },
  {
    label: '强化视觉层级',
    prompt: '强化主次视觉层级对比，优化交互元素圆角、色彩强调与悬停微交互反馈。',
  },
  {
    label: '移动端响应式适配',
    prompt: '针对 375px 至 768px 移动端视口补充流式响应式媒体查询与防溢出样式规则。',
  },
]

const selectedElement = computed(() => uiStudioStore.selectedElement)
const overrideRulesCount = computed(() => uiStudioStore.overrideRules.length)

/**
 * 提取自然语言分析正文，避免在气泡里重复倾倒整段 patch JSON
 */
function extractNarrativeText(rawContent: string, isMessageStreaming?: boolean): string {
  if (!rawContent) return ''
  const closedPatchRegex = /```xc-ui-patch[\s\S]*?```/gi
  let cleaned = rawContent.replace(closedPatchRegex, '').trim()

  if (isMessageStreaming) {
    const openFenceIdx = cleaned.search(/```xc-ui-patch/i)
    if (openFenceIdx >= 0) {
      cleaned = cleaned.slice(0, openFenceIdx).trim()
    }
  }
  return cleaned
}

function hasPendingPatchFence(rawContent: string, isMessageStreaming?: boolean): boolean {
  if (!isMessageStreaming || !rawContent) return false
  const openIdx = rawContent.search(/```xc-ui-patch/i)
  if (openIdx < 0) return false
  const rest = rawContent.slice(openIdx + '```xc-ui-patch'.length)
  return !rest.includes('```')
}

function formatOpLabel(op: UiPatchOperation): string {
  switch (op.op) {
    case 'set_style':
      return `样式 ${op.selector}`
    case 'set_attr':
      return `属性 ${op.attr}`
    case 'toggle_class':
      return `类名 ${op.selector}`
    case 'update_text':
      return `文本 ${op.selector}`
    case 'replace_fragment':
      return `片段 ${op.selector}`
    case 'append_css':
      return '追加 CSS'
  }
}

function getPatchStatusBadge(msg: StudioAgentMessage): {
  label: string
  className: string
} {
  switch (msg.patchStatus) {
    case 'applied':
      return {
        label: '已热应用',
        className: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/35',
      }
    case 'failed':
      return {
        label: '应用失败',
        className: 'bg-rose-500/15 text-rose-400 border-rose-500/35',
      }
    case 'reverted':
      return {
        label: '已撤销',
        className: 'bg-amber-500/15 text-amber-400 border-amber-500/35',
      }
    default:
      return {
        label: msg.isStreaming ? '生成中' : '待处理',
        className: 'bg-cyber-cyan/15 text-cyber-cyan border-cyber-cyan/35',
      }
  }
}

async function handleSubmit(customPrompt?: string) {
  const text = (customPrompt ?? promptInput.value).trim()
  if (!text || isStreaming.value) return
  if (!customPrompt) {
    promptInput.value = ''
  }
  await sendUiPrompt(text)
}

function handleTextareaKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void handleSubmit()
  }
}

watch(
  () => [
    uiStudioStore.messages.length,
    uiStudioStore.messages[uiStudioStore.messages.length - 1]?.content,
    uiStudioStore.messages[uiStudioStore.messages.length - 1]?.thinkingContent,
  ],
  () => {
    void nextTick(() => {
      if (messagesContainerRef.value) {
        messagesContainerRef.value.scrollTop = messagesContainerRef.value.scrollHeight
      }
    })
  },
)
</script>

<template>
  <div class="flex flex-col h-full min-h-0 bg-transparent">
    <!-- 顶部上下文状态区 -->
    <div class="px-4 py-3 border-b border-subtle space-y-2.5 shrink-0 bg-card/45">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 text-sm font-semibold text-main">
          <Bot class="w-4 h-4 text-primary-light shrink-0" />
          <span>AI 改造</span>
          <span
            v-if="overrideRulesCount > 0"
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full studio-badge-amber border text-xs font-normal"
          >
            <Lock class="w-3 h-3" />
            <span>锁定 {{ overrideRulesCount }}</span>
          </span>
        </div>
        <button
          v-if="uiStudioStore.messages.length > 0 && !isStreaming"
          type="button"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs text-muted hover:text-main hover:bg-elevated/75 transition-colors"
          title="清空对话记录"
          @click="uiStudioStore.clearAgentHistory()"
        >
          <Trash2 class="w-3.5 h-3.5" />
          <span>清空</span>
        </button>
      </div>

      <!-- 目标元素锁定徽章 / 全局模式指示 -->
      <div
        v-if="selectedElement"
        class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-elevated/65 border border-primary/35 text-sm"
      >
        <div class="flex items-center gap-2 min-w-0">
          <Target class="w-4 h-4 text-primary-light shrink-0" />
          <div class="min-w-0">
            <div class="font-mono text-xs font-semibold text-main truncate">
              {{ selectedElement.selector }}
            </div>
            <div class="font-mono text-[11px] text-muted">
              {{ Math.round(selectedElement.rect.width) }} x {{ Math.round(selectedElement.rect.height) }} px
            </div>
          </div>
        </div>
        <button
          type="button"
          class="p-1 rounded-lg text-muted hover:text-main hover:bg-card transition-colors shrink-0"
          title="解除节点锁定"
          @click="uiStudioStore.setSelectedElement(null)"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div
        v-else
        class="flex items-center gap-2 px-3 py-2 rounded-xl bg-elevated/55 border border-subtle text-xs text-sub"
      >
        <Globe class="w-4 h-4 text-cyber-cyan shrink-0" />
        <span>全局改造（可点击画布元素锁定）</span>
      </div>

      <!-- 快捷指令胶囊（对齐主页面建议卡片） -->
      <div class="flex flex-wrap gap-1.5 pt-0.5">
        <button
          v-for="chip in QUICK_PRESET_CHIPS"
          :key="chip.label"
          type="button"
          :disabled="isStreaming"
          class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full glass-panel hover:border-primary/45 text-xs text-sub hover:text-main transition-all disabled:opacity-45"
          @click="handleSubmit(chip.prompt)"
        >
          <Sparkles class="w-3.5 h-3.5 text-cyber-cyan shrink-0" />
          <span>{{ chip.label }}</span>
        </button>
      </div>
    </div>

    <!-- 中间对话与结构化 Patch 列表 -->
    <div
      ref="messagesContainerRef"
      class="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3"
    >
      <div
        v-if="uiStudioStore.messages.length === 0"
        class="py-10 px-4 text-center space-y-3 text-sub"
      >
        <div class="w-12 h-12 mx-auto rounded-xl bg-primary/10 border border-primary/25 flex items-center justify-center text-primary-light">
          <Bot class="w-6 h-6" />
        </div>
        <p class="text-[15px] font-medium text-sub">选择元素或输入修改指令</p>
      </div>

      <template v-for="msg in uiStudioStore.messages" :key="msg.id">
        <!-- 用户指令消息 -->
        <div v-if="msg.role === 'user'" class="flex flex-col items-end space-y-1">
          <div class="max-w-[92%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed cyber-btn-primary">
            {{ msg.content }}
          </div>
          <span
            v-if="msg.targetSelector"
            class="text-xs font-mono text-muted px-1.5"
          >
            {{ msg.targetSelector }}
          </span>
        </div>

        <!-- Agent 回复与 Patch 预览卡 -->
        <div
          v-else
          class="rounded-2xl p-3.5 glass-panel border border-subtle space-y-2.5 text-[15px]"
        >
          <!-- 思考折叠区 -->
          <details
            v-if="msg.thinkingContent && msg.thinkingContent.trim().length > 0"
            :open="Boolean(msg.isThinking)"
            class="rounded-xl bg-elevated/60 border border-subtle overflow-hidden"
          >
            <summary class="px-3 py-2 text-xs text-sub cursor-pointer select-none flex items-center justify-between hover:text-main">
              <span>{{ msg.isThinking ? '正在推演改造方案...' : '推演思路过程（点击展开）' }}</span>
              <span class="font-mono text-[11px] text-cyber-cyan">
                {{ msg.thinkingContent.length }} 字符
              </span>
            </summary>
            <pre class="px-3 pb-2.5 pt-1.5 text-xs text-muted whitespace-pre-wrap break-words font-mono leading-relaxed m-0 border-t border-subtle/60">{{ msg.thinkingContent }}</pre>
          </details>

          <!-- 自然语言分析正文 -->
          <div
            v-if="extractNarrativeText(msg.content, msg.isStreaming)"
            class="text-sub leading-relaxed whitespace-pre-wrap break-words"
          >
            {{ extractNarrativeText(msg.content, msg.isStreaming) }}
          </div>

          <!-- 流式接收补丁过渡态 -->
          <div
            v-if="hasPendingPatchFence(msg.content, msg.isStreaming) || (msg.isStreaming && !msg.patchBundle)"
            class="flex items-center gap-2 px-3 py-2 rounded-xl bg-cyber-cyan/10 border border-cyber-cyan/25 text-xs text-cyber-cyan font-mono"
          >
            <span class="w-2 h-2 rounded-full bg-cyber-cyan animate-ping" />
            <span>正在生成并校验 xc-ui-patch 原子操作...</span>
          </div>

          <!-- 结构化 Patch 变更预览卡 -->
          <div
            v-if="msg.patchBundle || msg.patchStatus === 'failed'"
            class="rounded-xl p-3 bg-elevated/75 border border-subtle space-y-2.5"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 space-y-0.5">
                <div class="font-semibold text-main leading-snug">
                  {{ msg.patchBundle?.summary || 'Patch 解析或应用未通过' }}
                </div>
                <div v-if="msg.patchBundle" class="text-xs text-muted font-mono">
                  共 {{ msg.patchBundle.operations.length }} 项原子操作
                </div>
              </div>
              <span
                class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-medium shrink-0"
                :class="getPatchStatusBadge(msg).className"
              >
                <CheckCircle2 v-if="msg.patchStatus === 'applied'" class="w-3.5 h-3.5" />
                <AlertCircle v-else-if="msg.patchStatus === 'failed'" class="w-3.5 h-3.5" />
                <span>{{ getPatchStatusBadge(msg).label }}</span>
              </span>
            </div>

            <!-- 操作标签清单 -->
            <div v-if="msg.patchBundle && msg.patchBundle.operations.length > 0" class="flex flex-wrap gap-1.5">
              <span
                v-for="(op, opIdx) in msg.patchBundle.operations"
                :key="opIdx"
                class="px-2 py-0.5 rounded bg-card border border-subtle font-mono text-[11px] text-sub"
              >
                {{ formatOpLabel(op) }}
              </span>
            </div>

            <!-- 错误详情 -->
            <div
              v-if="msg.patchStatus === 'failed' && msg.patchError"
              class="px-2.5 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-400 break-words"
            >
              {{ msg.patchError }}
            </div>

            <!-- 快捷动作栏 -->
            <div class="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                v-if="msg.snapshotId"
                type="button"
                class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-card hover:bg-elevated border border-subtle text-xs text-sub hover:text-main transition-colors"
                @click="emit('open-diff', msg.snapshotId)"
              >
                <GitCompare class="w-3.5 h-3.5 text-cyber-cyan" />
                <span>查看 Diff</span>
              </button>

              <button
                v-if="msg.patchStatus === 'applied'"
                type="button"
                class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs text-amber-400 transition-colors"
                @click="revertMessagePatch(msg.id)"
              >
                <RotateCcw class="w-3.5 h-3.5" />
                <span>撤销此修改</span>
              </button>

              <button
                v-if="(msg.patchStatus === 'reverted' || msg.patchStatus === 'failed') && msg.patchBundle"
                type="button"
                class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/15 hover:bg-primary/25 border border-primary/35 text-xs text-primary-light transition-colors"
                @click="reapplyMessagePatch(msg.id)"
              >
                <Play class="w-3.5 h-3.5" />
                <span>重新应用</span>
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- 底部错误提示与主站毛玻璃输入控制区 -->
    <div class="p-3 border-t border-subtle bg-card/45 space-y-2 shrink-0">
      <div
        v-if="streamError"
        class="px-3 py-2 rounded-xl studio-badge-rose border text-xs"
      >
        {{ streamError }}
      </div>

      <div class="relative rounded-2xl glass-panel focus-within:border-primary/60 transition-colors p-2.5">
        <textarea
          v-model="promptInput"
          rows="3"
          :disabled="isStreaming"
          placeholder="描述 UI 修改意图（Enter 发送，Shift+Enter 换行）..."
          class="w-full bg-transparent text-sm text-main placeholder:text-muted focus:outline-none resize-none leading-relaxed"
          @keydown="handleTextareaKeydown"
        />
        <div class="flex items-center justify-end pt-2 border-t border-subtle/60">
          <button
            v-if="isStreaming"
            type="button"
            class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl studio-badge-rose border text-sm font-medium transition-colors"
            @click="abortStream"
          >
            <Square class="w-4 h-4 fill-current" />
            <span>停止</span>
          </button>

          <button
            v-else
            type="button"
            :disabled="!promptInput.trim()"
            class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl cyber-btn-primary text-sm font-semibold"
            @click="handleSubmit()"
          >
            <Send class="w-4 h-4" />
            <span>发送改造</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
