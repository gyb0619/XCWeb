<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  HelpCircle,
  ChevronLeft,
  ChevronRight,
  Send,
  X,
} from 'lucide-vue-next'
import { useChatStore } from '@/stores/chatStore'
import { getCachedMessageSegments } from '@/utils/messageParser'

interface AskQuestionItem {
  id: string
  question: string
  options?: string[]
  allowCustom?: boolean
}

interface AskUserPayload {
  title?: string
  questions?: AskQuestionItem[]
}

const chatStore = useChatStore()

const currentStep = ref<number>(0)
const selectedOptions = ref<Record<string, string>>({})
const customInputs = ref<Record<string, string>>({})

const activeAskContext = computed<{
  askKey: string
  assistantMsgId: string
  isStreaming: boolean
  payload: AskUserPayload | null
} | null>(() => {
  const msgs = chatStore.currentMessages
  if (!msgs || msgs.length === 0) return null

  // 从后向前跳过隐藏的 ask_reply 消息，定位最新的 AI 回复消息
  let targetAssistant = null as (typeof msgs)[number] | null
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]
    if (m.role === 'user' && m.kind === 'ask_reply') {
      continue
    }
    if (m.role === 'assistant') {
      targetAssistant = m
    }
    break
  }

  if (!targetAssistant || !targetAssistant.content) return null

  const segments = getCachedMessageSegments(targetAssistant.id, targetAssistant.content)
  const askSeg = [...segments].reverse().find((s) => s.type === 'ask_user')
  if (!askSeg) return null

  const askKey = `${targetAssistant.id}:v${targetAssistant.currentVersionIndex ?? 0}:${askSeg.id}`
  const isForcedOpen = chatStore.forceOpenAskKey === askKey

  if (
    !isForcedOpen &&
    (chatStore.submittedAskUserAnswers[askKey] ||
      chatStore.dismissedAskUserIds[askKey])
  ) {
    return null
  }

  if (askSeg.isStreaming) {
    return { askKey, assistantMsgId: targetAssistant.id, isStreaming: true, payload: null }
  }

  try {
    const parsed = JSON.parse(askSeg.text.trim()) as AskUserPayload
    if (!parsed || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
      return null
    }
    return { askKey, assistantMsgId: targetAssistant.id, isStreaming: false, payload: parsed }
  } catch {
    return null
  }
})

watch(
  () => chatStore.activeConversationId,
  () => {
    // 切换或进入会话时清除暂收标记：只要该会话存在未回答的提问，立即自动弹出供用户选择
    chatStore.clearDismissedAskUsers()
  },
  { immediate: true },
)

watch(
  () => activeAskContext.value?.askKey,
  () => {
    currentStep.value = 0
    selectedOptions.value = {}
    customInputs.value = {}
  },
)

const questions = computed<AskQuestionItem[]>(
  () => activeAskContext.value?.payload?.questions ?? [],
)
const totalSteps = computed<number>(() => questions.value.length)
const isConfirmStep = computed<boolean>(
  () => totalSteps.value > 0 && currentStep.value >= totalSteps.value,
)
const currentQuestion = computed<AskQuestionItem | null>(
  () => (!isConfirmStep.value ? (questions.value[currentStep.value] ?? null) : null),
)

function getQuestionAnswerText(q: AskQuestionItem): string {
  const key = q.id || q.question
  const chosen = selectedOptions.value[key]?.trim()
  const custom = customInputs.value[key]?.trim()
  return [chosen, custom].filter(Boolean).join('；')
}

const hasAnyAnswer = computed<boolean>(() => {
  return questions.value.some((q) => Boolean(getQuestionAnswerText(q)))
})

function handleSelectOption(q: AskQuestionItem, opt: string) {
  const qKey = q.id || q.question
  const prev = selectedOptions.value[qKey]
  selectedOptions.value[qKey] = prev === opt ? '' : opt

  // 选中后自动翻页：前几题翻到下一题，最后一题翻到「再次确认页」
  if (selectedOptions.value[qKey] && currentStep.value < totalSteps.value) {
    window.setTimeout(() => {
      if (currentStep.value < totalSteps.value) {
        currentStep.value += 1
      }
    }, 180)
  }
}

function goPrev() {
  if (currentStep.value > 0) {
    currentStep.value -= 1
  }
}

function goNext() {
  if (currentStep.value < totalSteps.value) {
    currentStep.value += 1
  }
}

function handleInputEnter() {
  if (!isConfirmStep.value) {
    goNext()
  } else if (hasAnyAnswer.value) {
    void handleSubmit()
  }
}

async function handleSubmit() {
  const ctx = activeAskContext.value
  if (!ctx || !ctx.payload?.questions || chatStore.isGenerating) return

  const lines: string[] = []
  const compactParts: string[] = []
  const details: Array<{ question: string; answer: string }> = []
  ctx.payload.questions.forEach((q, idx) => {
    const key = q.id || q.question
    const chosen = selectedOptions.value[key]?.trim()
    const custom = customInputs.value[key]?.trim()
    const combined = [chosen, custom].filter(Boolean).join('；')
    if (combined) {
      lines.push(`**Q${idx + 1}：${q.question}**  \nA：${combined}`)
      compactParts.push(combined)
      details.push({ question: q.question, answer: combined })
    }
  })
  if (lines.length === 0) return

  chatStore.markAskUserSubmitted(ctx.askKey, compactParts.join(' · '), details)
  await chatStore.sendMessage(lines.join('\n\n'), {
    kind: 'ask_reply',
    continueAssistantId: ctx.assistantMsgId,
    askKey: ctx.askKey,
  })
}

function optionLetter(idx: number): string {
  return String.fromCharCode(65 + idx)
}

function stripOptionPrefix(opt: string): string {
  return opt.replace(/^[A-Za-z][.、:：\s]+/, '').trim() || opt
}

function handleDismiss() {
  if (activeAskContext.value) {
    chatStore.dismissAskUser(activeAskContext.value.askKey)
  }
}
</script>

<template>
  <div
    v-if="activeAskContext"
    class="mb-2.5 rounded-2xl glass-panel border border-primary/35 p-3.5 shadow-cyber-glow animate-slide-up"
  >
    <!-- 顶栏：标题 + 翻页进度指示 + 收起 -->
    <div class="flex items-center justify-between gap-2 pb-2.5 border-b border-subtle">
      <div class="flex items-center gap-2 min-w-0">
        <div
          class="w-6 h-6 rounded-lg bg-primary/15 border border-primary/35 flex items-center justify-center text-primary-light shrink-0"
        >
          <HelpCircle class="w-3.5 h-3.5" />
        </div>
        <span class="text-xs font-semibold text-main truncate">
          {{ activeAskContext.payload?.title || 'AI 互动提问 · 请依次确认需求' }}
        </span>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <div v-if="totalSteps > 0" class="flex items-center gap-1">
          <button
            v-for="(q, idx) in questions"
            :key="q.id || idx"
            type="button"
            class="px-1.5 py-0.5 rounded-md text-[10px] font-mono transition-colors"
            :class="
              idx === currentStep
                ? 'bg-primary text-white font-semibold'
                : 'bg-elevated text-muted hover:text-main'
            "
            @click="currentStep = idx"
          >
            Q{{ idx + 1 }}
          </button>
          <button
            type="button"
            class="px-1.5 py-0.5 rounded-md text-[10px] font-mono transition-colors"
            :class="
              isConfirmStep
                ? 'bg-primary text-white font-semibold'
                : 'bg-elevated text-muted hover:text-main'
            "
            @click="currentStep = totalSteps"
          >
            确认
          </button>
          <span class="text-[11px] text-muted font-mono ml-1">
            {{ isConfirmStep ? '确认页' : `${currentStep + 1}/${totalSteps}` }}
          </span>
        </div>

        <button
          type="button"
          class="p-1 rounded-lg text-muted hover:text-main hover:bg-elevated transition-colors"
          title="暂收提问面板"
          @click="handleDismiss"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    <!-- 流式生成占位 -->
    <div v-if="activeAskContext.isStreaming" class="py-3 text-xs text-sub animate-pulse">
      AI 正在整理互动提问选项...
    </div>

    <!-- 单页聚焦当前问题 (q1 -> q2 顺序翻页) -->
    <div v-else-if="currentQuestion" class="pt-3 space-y-2.5">
      <div
        v-if="chatStore.askRetryNeededIds[activeAskContext.askKey]"
        class="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-[11px] text-amber-400"
      >
        检测到上次问答未收到完整回复，请重新确认或提交回答。
      </div>
      <div class="text-xs font-medium text-main">
        {{ currentStep + 1 }}. {{ currentQuestion.question }}
      </div>

      <div
        v-if="currentQuestion.options && currentQuestion.options.length > 0"
        class="flex flex-col gap-1.5"
      >
        <button
          v-for="(opt, optIdx) in currentQuestion.options"
          :key="opt"
          type="button"
          class="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs border text-left transition-all"
          :class="
            selectedOptions[currentQuestion.id || currentQuestion.question] === opt
              ? 'bg-primary/15 text-primary-light border-primary/60 font-semibold shadow-sm'
              : 'bg-elevated/60 text-sub border-subtle hover:text-main hover:border-primary/40'
          "
          @click="handleSelectOption(currentQuestion, opt)"
        >
          <span
            class="w-5 h-5 rounded-md flex items-center justify-center text-[11px] font-mono font-bold shrink-0 border transition-colors"
            :class="
              selectedOptions[currentQuestion.id || currentQuestion.question] === opt
                ? 'bg-primary text-white border-primary'
                : 'bg-card text-muted border-subtle'
            "
          >
            {{ optionLetter(optIdx) }}
          </span>
          <span class="flex-1">{{ stripOptionPrefix(opt) }}</span>
        </button>
      </div>

      <input
        v-if="currentQuestion.allowCustom !== false"
        v-model="customInputs[currentQuestion.id || currentQuestion.question]"
        type="text"
        placeholder="也可输入自定义内容（按 Enter 确认）..."
        class="w-full px-3 py-1.5 rounded-xl bg-elevated/60 border border-subtle text-xs text-main placeholder-muted focus:outline-none focus:border-primary/60"
        @keydown.enter.prevent="handleInputEnter"
      />

      <!-- 翻页与提交控制栏 -->
      <div class="flex items-center justify-between pt-1">
        <button
          type="button"
          :disabled="currentStep === 0"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-elevated text-xs text-sub hover:text-main disabled:opacity-35 transition-colors"
          @click="goPrev"
        >
          <ChevronLeft class="w-3.5 h-3.5" />
          <span>上一题</span>
        </button>

        <div class="flex items-center gap-2">
          <button
            type="button"
            class="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-primary/15 text-primary-light border border-primary/35 hover:bg-primary/25 text-xs font-medium transition-colors"
            @click="goNext"
          >
            <span>{{ currentStep === totalSteps - 1 ? '下一步 · 确认回答' : '下一题' }}</span>
            <ChevronRight class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>

    <!-- 再次确认页：展示所有问题与已选答案，支持逐题修改或最终提交 -->
    <div v-else-if="isConfirmStep" class="pt-3 space-y-2.5">
      <div
        v-if="chatStore.askRetryNeededIds[activeAskContext.askKey]"
        class="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-[11px] text-amber-400"
      >
        检测到上次问答未收到完整回复，请重新确认或提交回答。
      </div>

      <div class="text-xs font-semibold text-main">
        请再次确认你的全部回答（可点击任意项修改）：
      </div>

      <div class="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
        <div
          v-for="(q, idx) in questions"
          :key="q.id || idx"
          class="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-elevated/60 border border-subtle text-xs"
        >
          <div class="min-w-0 space-y-0.5">
            <div class="text-[11px] text-muted truncate">
              Q{{ idx + 1 }}：{{ q.question }}
            </div>
            <div
              class="font-medium truncate"
              :class="getQuestionAnswerText(q) ? 'text-primary-light' : 'text-muted italic'"
            >
              {{ getQuestionAnswerText(q) || '未作答（可点击右侧修改）' }}
            </div>
          </div>
          <button
            type="button"
            class="px-2.5 py-1 rounded-lg bg-card border border-subtle text-[11px] text-sub hover:text-main hover:border-primary/50 shrink-0 transition-colors"
            @click="currentStep = idx"
          >
            修改
          </button>
        </div>
      </div>

      <div class="flex items-center justify-between pt-1">
        <button
          type="button"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-elevated text-xs text-sub hover:text-main transition-colors"
          @click="goPrev"
        >
          <ChevronLeft class="w-3.5 h-3.5" />
          <span>返回修改</span>
        </button>

        <button
          type="button"
          :disabled="!hasAnyAnswer || chatStore.isGenerating"
          class="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl cyber-btn-primary text-xs font-semibold disabled:opacity-45"
          @click="handleSubmit"
        >
          <Send class="w-3.5 h-3.5" />
          <span>确认并提交</span>
        </button>
      </div>
    </div>
  </div>
</template>
