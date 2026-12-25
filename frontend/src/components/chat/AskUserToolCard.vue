<script setup lang="ts">
import { computed, ref } from 'vue'
import { HelpCircle, CheckCircle2, ArrowDownCircle, Eye, EyeOff, Clock } from 'lucide-vue-next'
import { useChatStore } from '@/stores/chatStore'

interface AskQuestionItem {
  id?: string
  question: string
  options?: string[]
}

interface AskUserPayload {
  title?: string
  questions?: AskQuestionItem[]
}

const props = withDefaults(
  defineProps<{
    askKey: string
    rawJson: string
    isStreaming?: boolean
  }>(),
  {
    isStreaming: false,
  },
)

const chatStore = useChatStore()
const isDetailsOpen = ref<boolean>(false)

const parsedPayload = computed<AskUserPayload | null>(() => {
  if (!props.rawJson || props.isStreaming) return null
  try {
    return JSON.parse(props.rawJson.trim()) as AskUserPayload
  } catch {
    return null
  }
})

function parseAskReplyPairs(content: string): Array<{ question: string; answer: string }> {
  const pairs: Array<{ question: string; answer: string }> = []
  const regex = /\*\*Q\d+：([^\n*]+)\*\*\s*\nA：([^\n]+)/g
  let m: RegExpExecArray | null
  while ((m = regex.exec(content)) !== null) {
    pairs.push({ question: m[1].trim(), answer: m[2].trim() })
  }
  return pairs
}

const fallbackPairedReply = computed<Array<{ question: string; answer: string }>>(() => {
  const msgId = props.askKey.split(':')[0]
  const msgs = chatStore.currentMessages
  const idx = msgs.findIndex((m) => m.id === msgId)
  if (idx < 0) return []
  const targetMsg = msgs[idx]
  // 仅当同一版本内已包含续接回答或无多版本覆盖时，才从相邻 ask_reply 回溯还原
  if ((targetMsg.currentVersionIndex ?? 0) > 0 && !chatStore.submittedAskUserAnswers[props.askKey]) {
    return []
  }
  for (let i = idx - 1; i >= 0; i--) {
    const m = msgs[i]
    if (m.role === 'user' && m.kind === 'ask_reply') {
      const pairs = parseAskReplyPairs(m.content)
      if (pairs.length > 0) return pairs
    }
    if (m.role === 'assistant') break
  }
  for (let i = idx + 1; i < msgs.length; i++) {
    const m = msgs[i]
    if (m.role === 'user' && m.kind === 'ask_reply') {
      const pairs = parseAskReplyPairs(m.content)
      if (pairs.length > 0) return pairs
    }
    if (m.role === 'assistant') break
  }
  return []
})

const submittedSummary = computed<string | undefined>(() => {
  if (chatStore.submittedAskUserAnswers[props.askKey]) {
    return chatStore.submittedAskUserAnswers[props.askKey]
  }
  if (fallbackPairedReply.value.length > 0) {
    return fallbackPairedReply.value.map((p) => p.answer).join(' · ')
  }
  return undefined
})

const submittedDetails = computed<Array<{ question: string; answer: string }>>(() => {
  const cached = chatStore.submittedAskUserDetails[props.askKey]
  if (cached && cached.length > 0) return cached
  return fallbackPairedReply.value
})

const isDismissed = computed<boolean>(
  () => Boolean(chatStore.dismissedAskUserIds[props.askKey]),
)

const questionCount = computed<number>(
  () => parsedPayload.value?.questions?.length ?? 0,
)

function toggleDetails() {
  if (props.isStreaming) return
  isDetailsOpen.value = !isDetailsOpen.value
}
</script>

<template>
  <div
    class="rounded-xl glass-panel border border-primary/25 px-3.5 py-2.5 text-xs transition-all"
  >
    <div
      class="flex items-center justify-between gap-3"
      :class="{ 'cursor-pointer': !isStreaming }"
      @click="toggleDetails"
    >
      <div class="flex items-center gap-2.5 min-w-0">
        <div
          class="w-6 h-6 rounded-lg bg-primary/15 border border-primary/30 flex items-center justify-center text-primary-light shrink-0"
        >
          <HelpCircle class="w-3.5 h-3.5" />
        </div>
        <div class="min-w-0">
          <div class="font-medium text-main truncate">
            {{ parsedPayload?.title || '互动提问工具 (tool:ask_user)' }}
          </div>
          <div class="text-[11px] text-muted truncate">
            <template v-if="isStreaming">
              正在生成提问选项...
            </template>
            <template v-else-if="submittedSummary">
              已回答：{{ submittedSummary }}
            </template>
            <template v-else-if="isDismissed">
              提问面板已收起（共 {{ questionCount }} 题）
            </template>
            <template v-else>
              已在下方输入栏上方展开 {{ questionCount }} 个步骤提问，请依次选择或填写
            </template>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <!-- 查看详细问题按钮（眼睛图标） -->
        <button
          v-if="!isStreaming && parsedPayload?.questions?.length"
          type="button"
          class="p-1.5 rounded-lg text-muted hover:text-primary-light hover:bg-elevated/80 transition-colors"
          :title="isDetailsOpen ? '收起详细问题' : '查看详细问题'"
          @click.stop="toggleDetails"
        >
          <EyeOff v-if="isDetailsOpen" class="w-3.5 h-3.5 text-primary-light" />
          <Eye v-else class="w-3.5 h-3.5" />
        </button>

        <span
          v-if="submittedSummary"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-500 border border-emerald-500/30"
        >
          <CheckCircle2 class="w-3 h-3" />
          <span>已完成回答</span>
        </span>
        <span
          v-else-if="!isStreaming"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-400 border border-amber-500/30"
        >
          <Clock class="w-3 h-3" />
          <span>待回答</span>
        </span>
        <button
          v-if="!submittedSummary && !isStreaming"
          type="button"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary/15 text-primary-light border border-primary/35 hover:bg-primary/25 text-[11px] font-medium transition-colors"
          @click.stop="chatStore.reopenAskUser(askKey)"
        >
          <ArrowDownCircle class="w-3 h-3" />
          <span>{{ isDismissed ? '展开作答' : '立即作答' }}</span>
        </button>
      </div>
    </div>

    <!-- 展开后的详细问题与回答面板 -->
    <div
      v-if="isDetailsOpen && parsedPayload?.questions?.length"
      class="mt-2.5 pt-2.5 border-t border-subtle/70 space-y-2"
    >
      <div
        v-for="(q, idx) in parsedPayload.questions"
        :key="q.id || idx"
        class="rounded-lg bg-elevated/60 border border-subtle/60 px-3 py-2 space-y-1"
      >
        <div class="font-medium text-main text-[11px]">
          Q{{ idx + 1 }}：{{ q.question }}
        </div>
        <div
          v-if="submittedDetails[idx]"
          class="text-[11px] text-primary-light"
        >
          已选回答：{{ submittedDetails[idx].answer }}
        </div>
        <div
          v-else-if="q.options && q.options.length > 0"
          class="text-[11px] text-muted"
        >
          备选：{{ q.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join(' / ') }}
        </div>
      </div>
    </div>
  </div>
</template>
