<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { marked } from 'marked'
import {
  Sparkles,
  RotateCcw,
  Edit3,
  Check,
  X,
  RefreshCw,
  Code2,
  Download,
  Copy,
  FileCode,
  BookOpen,
  AlertTriangle,
} from 'lucide-vue-next'
import hljs from '@/utils/hljs'
import VersionSwitcher from '@/components/chat/VersionSwitcher.vue'
import ThinkingBlock from '@/components/chat/ThinkingBlock.vue'
import AgentTimeline from '@/components/chat/AgentTimeline.vue'
import CodeSandboxArtifact from '@/components/chat/CodeSandboxArtifact.vue'
import GenerativeUIRenderer from '@/components/chat/GenerativeUIRenderer.vue'
import AskUserToolCard from '@/components/chat/AskUserToolCard.vue'
import CustomToolCallCard from '@/components/chat/CustomToolCallCard.vue'
import { useLosslessRetry } from '@/composables/useLosslessRetry'
import { useInlineEdit } from '@/composables/useInlineEdit'
import { useAuthStore } from '@/stores/authStore'
import { useChatStore } from '@/stores/chatStore'
import { useConfigStore } from '@/stores/configStore'
import { resolveUserGreetingName } from '@/utils/authMode'
import { sanitizeHtml } from '@/utils/sanitizeHtml'
import { getCachedMessageSegments } from '@/utils/messageParser'
import { buildTruncatedAnswerNotice } from '@/utils/streamNotice'
import { isAllowedImageDataUrl } from '@/utils/vision'
import { BUILTIN_WHITEPAPER_DOC } from '@/utils/clientRag'
import { useBackdropClose } from '@/composables/useBackdropClose'
import { useSuggestionParticles } from '@/composables/useSuggestionParticles'
import type { Message } from '@/types/api'

const authStore = useAuthStore()
const chatStore = useChatStore()
const configStore = useConfigStore()
const { isFlying, handleLosslessRetry } = useLosslessRetry()
const {
  editingMessageId,
  editingDraft,
  handleInlineEdit,
  cancelInlineEdit,
  saveInlineEdit,
} = useInlineEdit()

const scrollContainerRef = ref<HTMLElement | null>(null)
const suggestionCardRef = ref<HTMLElement | null>(null)
const suggestionParticleCanvasRef = ref<HTMLCanvasElement | null>(null)
const { emitDissolveFromElement, stopParticles } = useSuggestionParticles()
const { onBackdropMouseDown, onBackdropClick } = useBackdropClose(() => {
  sourceViewerFile.value = null
})
const {
  onBackdropMouseDown: onRagBackdropMouseDown,
  onBackdropClick: onRagBackdropClick,
} = useBackdropClose(() => {
  chatStore.highlightedRagChunk = null
})

function handleSuggestionBeforeLeave(el: Element) {
  emitDissolveFromElement(
    suggestionCardRef.value,
    suggestionParticleCanvasRef.value,
    el as HTMLElement,
  )
}

// 记录每条消息在深度思考完成时的滑升动画重播 key (PRD 4.4: 600ms slideUp)
const answerSlideAnimKey = ref<Record<string, number>>({})

const visibleMessages = computed<Message[]>(() =>
  chatStore.currentMessages.filter(
    (m) => !(m.role === 'user' && m.kind === 'ask_reply'),
  ),
)

const suggestionIndex = ref<number>(
  Math.floor(Math.random() * Math.max(1, configStore.allDailySuggestions.length)),
)
const isRefreshingSuggestion = ref<boolean>(false)
const currentSuggestion = computed<string>(() => {
  const list = configStore.allDailySuggestions
  if (list.length === 0) return ''
  return list[suggestionIndex.value % list.length]
})

function pickRandomSuggestion() {
  const list = configStore.allDailySuggestions
  if (list.length <= 1) return
  isRefreshingSuggestion.value = false
  window.requestAnimationFrame(() => {
    isRefreshingSuggestion.value = true
  })
  let nextIdx = Math.floor(Math.random() * list.length)
  if (nextIdx === suggestionIndex.value % list.length) {
    nextIdx = (nextIdx + 1) % list.length
  }
  suggestionIndex.value = nextIdx
  window.setTimeout(() => {
    isRefreshingSuggestion.value = false
  }, 620)
}

function getWeekdayName(date: Date): string {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()]
}

function getHelloPool(now: Date, username?: string): string[] {
  const hour = now.getHours()
  const weekday = getWeekdayName(now)
  const u = username?.trim()
  if (hour >= 23 || hour < 5) {
    return u
      ? ['夜猫子，凌晨了', `hi~ ${u}，还没睡呀`, `你好，${u}，夜深了`]
      : ['夜猫子，凌晨了', 'hi~ 夜深了，还没睡呀', '你好，夜猫子']
  }
  if (hour >= 5 && hour < 11) {
    return u
      ? [`hi~ ${u}`, `你好，${u}`, `${u} ${weekday}快乐`, `${u} 早安`]
      : ['hi~ 早安', '你好呀！', `${weekday}快乐，早安`]
  }
  if (hour >= 11 && hour < 14) {
    return u
      ? [`hi~ ${u}`, `你好，${u}`, `${u} ${weekday}快乐`, `${u} 中午好`]
      : ['hi~ 中午好', '你好呀！', `${weekday}快乐`]
  }
  if (hour >= 14 && hour < 18) {
    return u
      ? [`hi~ ${u}`, `你好，${u}`, `${u} ${weekday}快乐`, `${u} 下午好`]
      : ['hi~ 下午好', '你好呀！', `${weekday}快乐`]
  }
  return u
    ? [`hi~ ${u}`, `你好，${u}`, `${u} 晚上好`, `辛苦啦，${u}`]
    : ['hi~ 晚上好', '你好呀！', '忙碌一天辛苦啦']
}

function getCarePool(hour: number): string[] {
  if (hour >= 23 || hour < 5) {
    return [
      '少熬夜，注意身体，夜猫子',
      '忙完记得早点休息，别太累啦',
      '夜深了，记得喝口温水准备休息哦',
    ]
  }
  if (hour >= 5 && hour < 11) {
    return ['记得吃早饭哦', '今天吃早饭了吗？', '新的一天也要元气满满哦']
  }
  if (hour >= 11 && hour < 14) {
    return ['中午吃饭了吗？', '记得吃饭，午休一小会儿吧', '今天午餐想吃点什么好吃的？']
  }
  if (hour >= 14 && hour < 18) {
    return ['下午还顺利吗？喝杯水歇会儿吧', '记得按时补水，活动下肩颈哦', '午后时光，保持好心情呀']
  }
  return ['晚上记得吃饭哦', '今天过得怎么样？好好放松一下吧', '少熬夜，注意身体呀']
}

function pickFromPool(pool: string[], exclude?: string): string {
  const candidates = exclude ? pool.filter((item) => item !== exclude) : pool
  const activePool = candidates.length > 0 ? candidates : pool
  return activePool[Math.floor(Math.random() * activePool.length)]
}

const greetingUserName = computed(() => resolveUserGreetingName(authStore.user))
const displayedHelloLine = ref<string>(
  pickFromPool(getHelloPool(new Date(), greetingUserName.value)),
)
const displayedCareLine = ref<string>(pickFromPool(getCarePool(new Date().getHours())))
const activeCursorTarget = ref<'hello' | 'care' | null>(null)
let greetingAnimSession = 0

watch(
  greetingUserName,
  (newName) => {
    if (activeCursorTarget.value === null) {
      displayedHelloLine.value = pickFromPool(getHelloPool(new Date(), newName))
    }
  },
)

async function typewriterReplace(
  targetRef: { value: string },
  nextText: string,
  sessionId: number,
) {
  while (targetRef.value.length > 0) {
    if (sessionId !== greetingAnimSession) return
    targetRef.value = targetRef.value.slice(0, -1)
    await new Promise((r) => window.setTimeout(r, 32))
  }
  await new Promise((r) => window.setTimeout(r, 140))
  if (sessionId !== greetingAnimSession) return
  for (let i = 1; i <= nextText.length; i++) {
    if (sessionId !== greetingAnimSession) return
    targetRef.value = nextText.slice(0, i)
    await new Promise((r) => window.setTimeout(r, 52))
  }
}

async function animateGreetingModules() {
  const sessionId = ++greetingAnimSession
  const now = new Date()
  const nextHello = pickFromPool(
    getHelloPool(now, greetingUserName.value),
    displayedHelloLine.value,
  )
  const nextCare = pickFromPool(getCarePool(now.getHours()), displayedCareLine.value)

  activeCursorTarget.value = 'hello'
  await typewriterReplace(displayedHelloLine, nextHello, sessionId)
  if (sessionId !== greetingAnimSession) return

  activeCursorTarget.value = 'care'
  await typewriterReplace(displayedCareLine, nextCare, sessionId)
  if (sessionId !== greetingAnimSession) return

  await new Promise((r) => window.setTimeout(r, 420))
  if (sessionId === greetingAnimSession) {
    activeCursorTarget.value = null
  }
}

let suggestionTimer: number | null = null
let greetingTickTimer: number | null = null

function scheduleNextTenMinuteGreetingTick() {
  const now = new Date()
  const nextMinuteBlock = (Math.floor(now.getMinutes() / 10) + 1) * 10
  const nextTick = new Date(now.getTime())
  nextTick.setSeconds(0, 0)
  if (nextMinuteBlock >= 60) {
    nextTick.setHours(now.getHours() + 1, 0, 0, 0)
  } else {
    nextTick.setMinutes(nextMinuteBlock, 0, 0)
  }
  const delayMs = Math.max(1000, nextTick.getTime() - now.getTime())
  greetingTickTimer = window.setTimeout(() => {
    void animateGreetingModules()
    scheduleNextTenMinuteGreetingTick()
  }, delayMs)
}

onMounted(() => {
  void configStore.fetchDailySuggestions()
  suggestionTimer = window.setInterval(pickRandomSuggestion, 30_000)
  scheduleNextTenMinuteGreetingTick()
})

onUnmounted(() => {
  greetingAnimSession++
  stopParticles()
  if (suggestionTimer !== null) {
    window.clearInterval(suggestionTimer)
    suggestionTimer = null
  }
  if (greetingTickTimer !== null) {
    window.clearTimeout(greetingTickTimer)
    greetingTickTimer = null
  }
})

function renderMarkdown(raw: string): string {
  if (!raw) return ''
  const parsed = marked.parse(raw, { async: false })
  const html = typeof parsed === 'string' ? parsed : ''
  const withCitations = html.replace(
    /【\s*引用来源\s*\[?(\d+)\]?\s*】/g,
    '<span class="rag-cite-badge" data-rag-cite="$1" title="点击查看端侧原文切片 #$1">引用来源 [$1]</span>',
  )
  return sanitizeHtml(withCitations)
}

function openRagCitation(msg: Message, citeIdx: number) {
  const fromMsg = msg.ragCitations?.find((c) => c.index === citeIdx)
  const fromStore = chatStore.activeRagChunks.find((c) => c.index === citeIdx)
  const target = fromMsg || fromStore || msg.ragCitations?.[0] || null
  if (target) {
    chatStore.highlightedRagChunk = target
  }
}

function onMarkdownClick(event: MouseEvent, msg: Message) {
  const el = (event.target as HTMLElement | null)?.closest('[data-rag-cite]')
  if (!el) return
  const num = Number.parseInt(el.getAttribute('data-rag-cite') || '', 10)
  if (Number.isFinite(num) && num > 0) {
    openRagCitation(msg, num)
  }
}

const highlightedRagDocParts = computed<{
  docName: string
  before: string
  match: string
  after: string
}>(() => {
  const chunk = chatStore.highlightedRagChunk
  if (!chunk) {
    return { docName: '', before: '', match: '', after: '' }
  }
  const mountedDoc = chatStore.ragDocuments.find((d) => d.name === chunk.docName)
  const fullText =
    mountedDoc?.content ||
    (chunk.docName === BUILTIN_WHITEPAPER_DOC.name ? BUILTIN_WHITEPAPER_DOC.content : chunk.content)
  const normalizedFull = fullText.replace(/\r\n/g, '\n')
  const matchIdx = normalizedFull.indexOf(chunk.content)
  if (matchIdx >= 0) {
    return {
      docName: chunk.docName,
      before: normalizedFull.slice(0, matchIdx),
      match: chunk.content,
      after: normalizedFull.slice(matchIdx + chunk.content.length),
    }
  }
  if (
    typeof chunk.startOffset === 'number' &&
    typeof chunk.endOffset === 'number' &&
    chunk.endOffset > chunk.startOffset &&
    chunk.endOffset <= normalizedFull.length
  ) {
    return {
      docName: chunk.docName,
      before: normalizedFull.slice(0, chunk.startOffset),
      match: normalizedFull.slice(chunk.startOffset, chunk.endOffset),
      after: normalizedFull.slice(chunk.endOffset),
    }
  }
  return {
    docName: chunk.docName,
    before: '',
    match: chunk.content,
    after: '',
  }
})

function handleThinkingComplete(messageId: string) {
  // 思考结束时触发正文重播 600ms 自下而上滑升动效 (PRD 4.4)
  answerSlideAnimKey.value[messageId] = Date.now()
}

function onStartInlineEdit(msg: Message) {
  const el = document.querySelector(`[data-message-id="${msg.id}"] .message-user-bubble`)
  void handleInlineEdit(msg, el as HTMLElement | null)
}

function onCancelInlineEdit(msg: Message) {
  const el = document.querySelector(`[data-message-id="${msg.id}"] .message-user-bubble`)
  void cancelInlineEdit(msg, el as HTMLElement | null)
}

function onSaveInlineEdit(msg: Message) {
  const el = document.querySelector(`[data-message-id="${msg.id}"] .message-user-bubble`)
  void saveInlineEdit(msg, el as HTMLElement | null)
}

function onLosslessRetryClick(msg: Message) {
  const bubbleEl = document.querySelector(
    `[data-message-id="${msg.id}"] .message-user-bubble`,
  ) as HTMLElement | null

  void handleLosslessRetry(msg.id, bubbleEl)
}

interface ArtifactFileItem {
  id: string
  filename: string
  lang: string
  code: string
  sizeLabel: string
}

const EXT_MAP: Record<string, string> = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
  css: 'css',
  javascript: 'js',
  js: 'js',
  typescript: 'ts',
  ts: 'ts',
  vue: 'vue',
  markdown: 'md',
  md: 'md',
  cpp: 'cpp',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  c: 'c',
  python: 'py',
  py: 'py',
  java: 'java',
  go: 'go',
  rust: 'rs',
  sql: 'sql',
  bash: 'sh',
  sh: 'sh',
  json: 'json',
  yaml: 'yml',
}

function getMessageArtifactFiles(msg: Message): ArtifactFileItem[] {
  if (!msg.content) return []
  const artifacts = getCachedMessageSegments(msg.id, msg.content).filter(
    (s) => s.type === 'artifact' && !s.isStreaming,
  )
  return artifacts.map((seg, idx) => {
    const lang = (seg.lang || 'txt').toLowerCase()
    const ext = EXT_MAP[lang] || lang || 'txt'
    const baseName =
      lang === 'html' || lang === 'htm'
        ? seg.mode === 'page'
          ? 'index'
          : 'card'
        : lang === 'markdown' || lang === 'md'
          ? 'document'
          : lang === 'cpp' || lang === 'c++' || lang === 'c'
            ? 'main'
            : 'snippet'
    const suffix = artifacts.length > 1 ? `_${idx + 1}` : ''
    const bytes = new Blob([seg.text]).size
    const sizeLabel =
      bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`
    return {
      id: seg.id,
      filename: `${baseName}${suffix}.${ext}`,
      lang,
      code: seg.text,
      sizeLabel,
    }
  })
}

const sourceViewerFile = ref<ArtifactFileItem | null>(null)
const isSourceCopied = ref<boolean>(false)
const copiedAssistantMsgId = ref<string | null>(null)
let copiedAssistantTimer: number | null = null
const previewImage = ref<{ src: string; name: string } | null>(null)

async function copyAssistantMessage(msg: Message) {
  if (!msg.content) return
  try {
    await navigator.clipboard.writeText(msg.content)
  } catch {
    const helper = document.createElement('textarea')
    helper.value = msg.content
    helper.style.position = 'fixed'
    helper.style.opacity = '0'
    document.body.appendChild(helper)
    helper.select()
    document.execCommand('copy')
    document.body.removeChild(helper)
  }
  copiedAssistantMsgId.value = msg.id
  if (copiedAssistantTimer !== null) window.clearTimeout(copiedAssistantTimer)
  copiedAssistantTimer = window.setTimeout(() => {
    if (copiedAssistantMsgId.value === msg.id) {
      copiedAssistantMsgId.value = null
    }
    copiedAssistantTimer = null
  }, 1600)
}

function findPrecedingUserMessageId(assistantMsgId: string): string | null {
  const list = chatStore.currentMessages
  const idx = list.findIndex((m) => m.id === assistantMsgId)
  if (idx <= 0) return null
  for (let i = idx - 1; i >= 0; i--) {
    if (list[i].role === 'user') return list[i].id
  }
  return null
}

function retryAssistantMessage(assistantMsgId: string) {
  const userMsgId = findPrecedingUserMessageId(assistantMsgId)
  if (!userMsgId || chatStore.isGenerating) return
  void handleLosslessRetry(userMsgId)
}
const {
  onBackdropMouseDown: onImageBackdropMouseDown,
  onBackdropClick: onImageBackdropClick,
} = useBackdropClose(() => {
  previewImage.value = null
})

function getMessageImageAttachments(msg: Message) {
  return (msg.attachments ?? []).filter(
    (att) => att.isImage && isAllowedImageDataUrl(att.dataUrl),
  )
}

const highlightedModalSource = computed<string>(() => {
  const file = sourceViewerFile.value
  if (!file) return ''
  try {
    if (hljs.getLanguage(file.lang)) {
      return hljs.highlight(file.code, { language: file.lang }).value
    }
    return hljs.highlightAuto(file.code).value
  } catch {
    return file.code
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }
})

function openSourceViewer(file: ArtifactFileItem) {
  sourceViewerFile.value = file
  isSourceCopied.value = false
}

async function copyModalSource() {
  if (!sourceViewerFile.value) return
  try {
    await navigator.clipboard.writeText(sourceViewerFile.value.code)
    isSourceCopied.value = true
    window.setTimeout(() => {
      isSourceCopied.value = false
    }, 2000)
  } catch {
    // ignore
  }
}

function downloadArtifactFile(file: ArtifactFileItem) {
  const blob = new Blob([file.code], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = file.filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

watch(
  () => chatStore.currentMessages.length,
  () => {
    void nextTick(() => {
      if (scrollContainerRef.value) {
        scrollContainerRef.value.scrollTop = scrollContainerRef.value.scrollHeight
      }
    })
  },
)
</script>

<template>
  <main
    ref="scrollContainerRef"
    class="flex-1 overflow-y-auto overflow-x-hidden px-4 py-6 scroll-smooth [scrollbar-width:thin]"
  >
    <div class="max-w-4xl mx-auto space-y-6">
      <!-- 空状态欢迎面板 (简洁精致) -->
      <div
        v-if="chatStore.currentMessages.length === 0"
        class="py-16 flex flex-col items-center text-center space-y-6 animate-slide-up"
      >
        <div
          class="w-14 h-14 rounded-2xl cyber-btn-primary flex items-center justify-center shadow-cyber-glow"
        >
          <Sparkles class="w-7 h-7 text-white" />
        </div>

        <div class="space-y-1.5 max-w-xl">
          <h1 class="text-2xl font-bold text-main tracking-tight min-h-[2rem]">
            <span>{{ displayedHelloLine }}</span>
            <span
              v-if="activeCursorTarget === 'hello'"
              class="inline-block w-[2px] h-[1.05em] align-middle bg-primary-light ml-0.5 animate-pulse"
            />
          </h1>
          <p class="text-base sm:text-lg font-medium text-sub min-h-[1.75rem]">
            <span>{{ displayedCareLine }}</span>
            <span
              v-if="activeCursorTarget === 'care'"
              class="inline-block w-[2px] h-[1.05em] align-middle bg-primary-light ml-0.5 animate-pulse"
            />
          </p>
        </div>

        <!-- 日常生活随机轮播灵感卡片（每次刷新随机，30秒自动轮播） -->
        <div class="w-full max-w-lg pt-2">
          <div
            ref="suggestionCardRef"
            role="button"
            tabindex="0"
            class="group/card relative flex items-center justify-between gap-3 p-4 rounded-2xl glass-panel text-left text-sm text-sub hover:text-main hover:border-primary/50 transition-all leading-relaxed cursor-pointer overflow-hidden"
            @click="chatStore.sendMessage(currentSuggestion)"
            @keydown.enter.prevent="chatStore.sendMessage(currentSuggestion)"
          >
            <!-- 向右上方消散粒子画布叠层（不拦截点击事件） -->
            <canvas
              ref="suggestionParticleCanvasRef"
              class="pointer-events-none absolute inset-0 w-full h-full z-10"
              aria-hidden="true"
            />
            <div class="relative z-0 flex-1 min-w-0 overflow-hidden py-0.5">
              <Transition
                name="suggestion-slide"
                mode="out-in"
                @before-leave="handleSuggestionBeforeLeave"
              >
                <span :key="currentSuggestion" class="block will-change-[transform,opacity,filter]">
                  {{ currentSuggestion }}
                </span>
              </Transition>
            </div>
            <button
              type="button"
              class="p-1.5 rounded-lg text-muted hover:text-primary-light hover:bg-elevated/70 transition-colors shrink-0"
              title="换一个日常问题"
              @click.stop="pickRandomSuggestion"
            >
              <RefreshCw
                class="w-3.5 h-3.5"
                :class="{ 'animate-refresh-spring text-primary-light': isRefreshingSuggestion }"
              />
            </button>
          </div>
        </div>
      </div>

      <!-- 消息列表流 -->
      <div
        v-for="msg in visibleMessages"
        :key="msg.id"
        :data-message-id="msg.id"
        class="group relative"
      >
        <!-- 用户提问气泡 -->
        <div v-if="msg.role === 'user'" class="flex flex-col items-end space-y-1.5">
          <div
            class="message-user-bubble max-w-2xl rounded-2xl px-4 py-3 text-sm leading-relaxed transition-colors duration-200"
            :class="[
              editingMessageId === msg.id
                ? 'w-full max-w-none bg-card border border-primary/50 shadow-cyber-glow'
                : 'cyber-btn-primary',
            ]"
          >
            <!-- 动效 4：自适应内联编辑态 (PRD 4.3) -->
            <div v-if="editingMessageId === msg.id" class="space-y-2.5">
              <textarea
                v-model="editingDraft"
                rows="3"
                class="w-full rounded-xl bg-elevated/80 border border-subtle p-2.5 text-xs text-main focus:outline-none focus:border-primary/60 resize-none"
                placeholder="修改历史提问内容..."
                @keydown.esc.stop="onCancelInlineEdit(msg)"
              />
              <div class="flex items-center justify-end gap-2">
                <button
                  type="button"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-elevated text-sub hover:text-main text-xs transition-colors"
                  @click="onCancelInlineEdit(msg)"
                >
                  <X class="w-3.5 h-3.5" />
                  <span>取消</span>
                </button>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 px-3 py-1 rounded-lg cyber-btn-primary text-xs font-medium"
                  @click="onSaveInlineEdit(msg)"
                >
                  <Check class="w-3.5 h-3.5" />
                  <span>保存并生成新分支</span>
                </button>
              </div>
            </div>

            <div v-else class="space-y-2">
              <div
                v-if="getMessageImageAttachments(msg).length > 0"
                class="flex flex-wrap gap-2"
              >
                <button
                  v-for="img in getMessageImageAttachments(msg)"
                  :key="img.id"
                  type="button"
                  class="rounded-xl overflow-hidden border border-white/20 hover:border-white/50 transition-colors cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                  :title="`点击放大查看 ${img.name}`"
                  @click="previewImage = { src: img.dataUrl!, name: img.name }"
                >
                  <img
                    :src="img.dataUrl"
                    :alt="img.name"
                    class="max-h-52 max-w-[260px] object-cover block"
                  />
                </button>
              </div>
              <div v-if="msg.content" class="whitespace-pre-wrap break-words">
                {{ msg.content }}
              </div>
            </div>
          </div>

          <!-- 用户消息操作栏：自适应内联编辑 & 无损历史重试与飞移 -->
          <div
            v-if="editingMessageId !== msg.id"
            class="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity text-[11px] text-muted"
          >
            <button
              type="button"
              data-motion-anchor="inline-edit-trigger"
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-elevated hover:text-main transition-colors"
              @click="onStartInlineEdit(msg)"
            >
              <Edit3 class="w-3 h-3" />
              <span>编辑</span>
            </button>

            <button
              type="button"
              data-motion-anchor="lossless-retry-trigger"
              :disabled="chatStore.isGenerating || isFlying"
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-elevated hover:text-primary-light disabled:opacity-40 transition-colors"
              @click="onLosslessRetryClick(msg)"
            >
              <RotateCcw class="w-3 h-3" />
              <span>无损重试</span>
            </button>
          </div>
        </div>

        <!-- AI 回答卡片 -->
        <div v-else class="flex items-start gap-3">
          <div
            class="w-8 h-8 rounded-xl bg-primary/15 border border-primary/35 flex items-center justify-center text-primary-light shrink-0 mt-0.5"
          >
            <Sparkles class="w-4 h-4" />
          </div>

          <div class="flex-1 min-w-0 space-y-3">
            <!-- 元信息栏：模型标识 + Mock 降级可感知标签 (PRD 3.2) -->
            <div class="flex items-center flex-wrap gap-2 text-[11px]">
              <span class="font-semibold text-main font-mono">
                {{ configStore.resolveModelDisplayName(msg.model || configStore.selectedModel) }}
              </span>
              <span
                v-if="msg.isMock"
                class="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-400 border border-amber-500/30 font-mono"
              >
                Mock 降级响应
              </span>
              <span v-if="msg.usage" class="text-muted font-mono">
                · {{ msg.usage.totalTokens }} Tokens
              </span>
            </div>

            <!-- 动效 3：视差版本翻页容器与底部持久控制栏 (PRD 4.3) -->
            <VersionSwitcher :message="msg">
              <div class="space-y-3">
                <!-- 1. Agent 可视化思考时间轴组件 (PRD 6.1) -->
                <AgentTimeline
                  v-if="msg.agentSteps && msg.agentSteps.length > 0"
                  :steps="msg.agentSteps"
                />

                <!-- 2. 深度思考独立抽屉组件 (PRD 4.4) -->
                <ThinkingBlock
                  v-if="msg.thinkingContent !== null && msg.thinkingContent !== undefined"
                  :message-id="msg.id"
                  :thinking-content="msg.thinkingContent"
                  :is-thinking="Boolean(msg.isThinking)"
                  :duration-ms="msg.thinkingDurationMs"
                  @thinking-complete="handleThinkingComplete"
                />

                <!-- 3. 正文区域：分段渲染 Markdown、交互表格图表与代码沙箱演示 Artifact -->
                <div
                  v-if="msg.content"
                  :key="answerSlideAnimKey[msg.id] || msg.id"
                  class="space-y-3 answer-slide-up"
                >
                  <template v-for="seg in getCachedMessageSegments(msg.id, msg.content)" :key="seg.id">
                    <!-- 普通 Markdown 文本：采用无感无边框与边界模糊化容器 (彻底消除卡片硬棱角) -->
                    <div
                      v-if="seg.type === 'markdown'"
                      class="seamless-bubble markdown-body rounded-2xl p-5 max-w-none transition-all duration-300"
                      @click="onMarkdownClick($event, msg)"
                      v-html="renderMarkdown(seg.text)"
                    />

                    <!-- 互动提问工具调用状态条 (tool:ask_user，实际作答面板在输入栏上方分页展示) -->
                    <AskUserToolCard
                      v-else-if="seg.type === 'ask_user'"
                      :ask-key="`${msg.id}:v${msg.currentVersionIndex ?? 0}:${seg.id}`"
                      :raw-json="seg.text"
                      :is-streaming="Boolean(seg.isStreaming)"
                    />

                    <!-- 用户自定义工具调用卡片 (tool:<customName>) -->
                    <CustomToolCallCard
                      v-else-if="seg.type === 'custom_tool'"
                      :tool-name="seg.toolName || ''"
                      :raw-json="seg.text"
                      :is-streaming="Boolean(seg.isStreaming)"
                    />

                    <!-- 在线代码沙箱演示 Artifact (流式生成期实时高亮，闭合后可预览并直接编辑运行自动同步) -->
                    <CodeSandboxArtifact
                      v-else-if="seg.type === 'artifact'"
                      :code="seg.text"
                      :lang="seg.lang"
                      :mode="seg.mode"
                      :editable="Boolean(seg.editableCode)"
                      :is-streaming="Boolean(seg.isStreaming)"
                      :save-handler="(newCode) => chatStore.updateMessageArtifactCode(msg.id, seg, newCode)"
                    />

                    <!-- 挂载结构化表格 -> 交互筛选与 ECharts 图表生成组件 -->
                    <GenerativeUIRenderer
                      v-if="seg.type === 'markdown' && !msg.isStreaming && seg.text.includes('|')"
                      :content="seg.text"
                      :message-id="`${msg.id}-${seg.id}`"
                      hide-markdown
                    />
                  </template>

                  <!-- 端侧隐私 RAG 参考来源快速溯源胶囊 -->
                  <div
                    v-if="!msg.isStreaming && msg.ragCitations && msg.ragCitations.length > 0"
                    class="flex flex-wrap items-center gap-1.5 pt-1"
                  >
                    <span class="inline-flex items-center gap-1 text-[10px] text-muted">
                      <BookOpen class="w-3 h-3 text-cyber-cyan" />
                      <span>端侧参考切片：</span>
                    </span>
                    <button
                      v-for="cite in msg.ragCitations"
                      :key="cite.chunkId"
                      type="button"
                      class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-cyber-cyan/10 border border-cyber-cyan/30 text-cyber-cyan hover:bg-cyber-cyan/20 transition-colors"
                      @click="chatStore.highlightedRagChunk = cite"
                    >
                      <span class="font-mono font-semibold">[{{ cite.index }}]</span>
                      <span class="truncate max-w-[160px]">{{ cite.docName }}</span>
                      <span class="text-[10px] opacity-80 font-mono">{{ Math.round(cite.score * 100) }}%</span>
                    </button>
                  </div>

                  <!-- 半截输出截断或断流提醒 + 一键续写 -->
                  <div
                    v-if="!msg.isStreaming && msg.content.trim() && buildTruncatedAnswerNotice(msg.finishReason || '')"
                    class="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-300"
                  >
                    <div class="flex items-start gap-2 min-w-0 flex-1">
                      <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                      <span class="leading-relaxed">{{ buildTruncatedAnswerNotice(msg.finishReason || '') }}</span>
                    </div>
                    <button
                      type="button"
                      :disabled="chatStore.isGenerating"
                      class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/45 text-amber-200 font-medium shrink-0 disabled:opacity-45 transition-colors"
                      @click="chatStore.continueTruncatedMessage(msg.id)"
                    >
                      <RotateCcw class="w-3.5 h-3.5" />
                      <span>继续生成</span>
                    </button>
                  </div>

                  <!-- AI 回复常用操作栏：置于文件清单上方，提供复制与重新生成（无损版本重置） -->
                  <div
                    v-if="!msg.isStreaming && msg.content.trim()"
                    data-testid="assistant-action-bar"
                    class="flex items-center gap-1 pt-1"
                  >
                    <button
                      type="button"
                      data-testid="assistant-copy-btn"
                      class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] transition-colors"
                      :class="
                        copiedAssistantMsgId === msg.id
                          ? 'text-emerald-400 bg-emerald-500/10'
                          : 'text-muted hover:text-main hover:bg-elevated/70'
                      "
                      :title="copiedAssistantMsgId === msg.id ? '已复制全文' : '复制回复全文'"
                      @click="copyAssistantMessage(msg)"
                    >
                      <Check v-if="copiedAssistantMsgId === msg.id" class="w-3.5 h-3.5" />
                      <Copy v-else class="w-3.5 h-3.5" />
                      <span>{{ copiedAssistantMsgId === msg.id ? '已复制' : '复制' }}</span>
                    </button>

                    <button
                      v-if="findPrecedingUserMessageId(msg.id)"
                      type="button"
                      data-testid="assistant-retry-btn"
                      :disabled="chatStore.isGenerating || isFlying"
                      class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] text-muted hover:text-main hover:bg-elevated/70 disabled:opacity-40 transition-colors"
                      title="重新生成本轮回复（保留历史版本）"
                      @click="retryAssistantMessage(msg.id)"
                    >
                      <RotateCcw class="w-3.5 h-3.5" />
                      <span>重新生成</span>
                    </button>
                  </div>

                  <!-- 对话底部生成文件 / 源代码栏：纵向全宽单行排列，放大文件图标 -->
                  <div
                    v-if="!msg.isStreaming && getMessageArtifactFiles(msg).length > 0"
                    data-testid="artifact-file-list"
                    class="flex flex-col gap-2.5 w-full pt-1"
                  >
                    <div
                      v-for="file in getMessageArtifactFiles(msg)"
                      :key="file.id"
                      class="w-full flex items-center justify-between gap-4 px-4 py-3 rounded-2xl glass-panel border border-subtle hover:border-primary/40 transition-colors"
                    >
                      <div class="flex items-center gap-3.5 min-w-0 flex-1">
                        <div class="w-11 h-11 rounded-xl bg-primary/15 border border-primary/25 flex items-center justify-center shrink-0">
                          <FileCode class="w-6 h-6 text-primary-light" />
                        </div>
                        <div class="min-w-0 flex-1">
                          <div class="text-sm font-mono font-semibold text-main truncate">
                            {{ file.filename }}
                          </div>
                          <div class="text-[11px] font-mono text-muted mt-0.5">
                            {{ file.lang.toUpperCase() }} · {{ file.sizeLabel }}
                          </div>
                        </div>
                      </div>
                      <div class="flex items-center gap-2 shrink-0 text-xs">
                        <button
                          type="button"
                          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-elevated/80 hover:bg-elevated text-sub hover:text-main border border-subtle transition-colors"
                          @click="openSourceViewer(file)"
                        >
                          <Code2 class="w-3.5 h-3.5 text-primary-light" />
                          <span>查看源码</span>
                        </button>
                        <button
                          type="button"
                          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary/15 hover:bg-primary/25 text-primary-light border border-primary/30 transition-colors"
                          @click="downloadArtifactFile(file)"
                        >
                          <Download class="w-3.5 h-3.5" />
                          <span>下载</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </VersionSwitcher>
          </div>
        </div>
      </div>
    </div>

    <!-- 源码查看弹窗 -->
    <Teleport to="body">
      <div
        v-if="sourceViewerFile"
        class="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
        @mousedown="onBackdropMouseDown"
        @click="onBackdropClick"
      >
        <div class="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl glass-modal border border-subtle shadow-2xl overflow-hidden animate-slide-up">
          <div class="flex items-center justify-between px-4 py-3 border-b border-subtle bg-elevated/40 shrink-0">
            <div class="flex items-center gap-2 text-xs">
              <FileCode class="w-4 h-4 text-primary-light" />
              <span class="font-mono font-semibold text-main">{{ sourceViewerFile.filename }}</span>
              <span class="text-[11px] text-muted font-mono">{{ sourceViewerFile.sizeLabel }}</span>
            </div>
            <div class="flex items-center gap-1.5 text-xs">
              <button
                type="button"
                class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-elevated border border-subtle text-sub hover:text-main transition-colors"
                @click="copyModalSource"
              >
                <Check v-if="isSourceCopied" class="w-3.5 h-3.5 text-emerald-500" />
                <Copy v-else class="w-3.5 h-3.5" />
                <span>{{ isSourceCopied ? '已复制' : '复制' }}</span>
              </button>
              <button
                type="button"
                class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg cyber-btn-primary font-medium"
                @click="downloadArtifactFile(sourceViewerFile)"
              >
                <Download class="w-3.5 h-3.5" />
                <span>下载</span>
              </button>
              <button
                type="button"
                class="p-1.5 rounded-lg text-muted hover:text-main hover:bg-elevated"
                @click="sourceViewerFile = null"
              >
                <X class="w-4 h-4" />
              </button>
            </div>
          </div>
          <div
            class="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed"
            :class="configStore.theme !== 'light' ? 'bg-[#212328] text-zinc-100' : 'bg-[#f8fafc] text-slate-900'"
          >
            <pre class="m-0 p-0 bg-transparent whitespace-pre-wrap break-all"><code class="hljs" v-html="highlightedModalSource" /></pre>
          </div>
        </div>
      </div>
    </Teleport>
    <!-- 端侧 RAG 原文高亮预览弹窗 -->
    <Teleport to="body">
      <div
        v-if="chatStore.highlightedRagChunk"
        class="fixed inset-0 z-[115] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
        @mousedown="onRagBackdropMouseDown"
        @click="onRagBackdropClick"
      >
        <div class="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-2xl glass-modal border border-subtle shadow-2xl overflow-hidden animate-slide-up">
          <div class="flex items-center justify-between px-4 py-3 border-b border-subtle bg-elevated/40 shrink-0">
            <div class="flex items-center gap-2 text-xs min-w-0">
              <BookOpen class="w-4 h-4 text-cyber-cyan shrink-0" />
              <span class="font-mono font-semibold text-main truncate">{{ highlightedRagDocParts.docName }}</span>
              <span class="px-1.5 py-0.5 rounded bg-cyber-cyan/15 text-cyber-cyan font-mono text-[10px] shrink-0">
                切片 #{{ chatStore.highlightedRagChunk.index }} · 匹配度 {{ Math.round(chatStore.highlightedRagChunk.score * 100) }}%
              </span>
            </div>
            <button
              type="button"
              class="p-1.5 rounded-lg text-muted hover:text-main hover:bg-elevated shrink-0"
              @click="chatStore.highlightedRagChunk = null"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
          <div class="flex-1 overflow-auto p-4 text-xs leading-relaxed whitespace-pre-wrap break-words text-sub font-mono">
            <span>{{ highlightedRagDocParts.before }}</span>
            <mark class="px-1 py-0.5 rounded bg-cyber-cyan/25 text-main border border-cyber-cyan/50">{{ highlightedRagDocParts.match }}</mark>
            <span>{{ highlightedRagDocParts.after }}</span>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 图片原图放大预览弹窗 -->
    <Teleport to="body">
      <div
        v-if="previewImage"
        role="dialog"
        aria-modal="true"
        :aria-label="previewImage.name"
        class="fixed inset-0 z-[125] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
        @mousedown="onImageBackdropMouseDown"
        @click="onImageBackdropClick"
      >
        <div class="relative max-w-[92vw] max-h-[90vh] flex flex-col items-center gap-2">
          <div class="w-full flex items-center justify-between gap-4 px-3 py-1.5 rounded-xl glass-panel text-xs text-main">
            <span class="truncate max-w-md font-medium">{{ previewImage.name }}</span>
            <button
              type="button"
              aria-label="关闭图片预览"
              class="p-1 rounded-lg text-muted hover:text-main hover:bg-elevated transition-colors"
              @click="previewImage = null"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
          <img
            :src="previewImage.src"
            :alt="previewImage.name"
            class="max-w-[90vw] max-h-[82vh] rounded-2xl object-contain border border-subtle shadow-2xl"
          />
        </div>
      </div>
    </Teleport>
  </main>
</template>