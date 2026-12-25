<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  Send,
  Square,
  Brain,
  Bot,
  LayoutGrid,
  RotateCcw,
  Sliders,
  ChevronUp,
  Wrench,
  Plus,
  Paperclip,
  ImagePlus,
  BookOpen,
  X,
  FileText,
} from 'lucide-vue-next'
import type { ImageDetailLevel } from '@/types/api'
import {
  estimateImageTokens,
  IMAGE_DETAIL_OPTIONS,
  isLikelyImageFile,
} from '@/utils/vision'
import { useChatStore } from '@/stores/chatStore'
import { useConfigStore } from '@/stores/configStore'
import { useQuotaStore } from '@/stores/quotaStore'
import AskUserDock from '@/components/chat/AskUserDock.vue'
import IcpFooter from '@/components/common/IcpFooter.vue'

const chatStore = useChatStore()
const configStore = useConfigStore()
const quotaStore = useQuotaStore()

const textareaRef = ref<HTMLTextAreaElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const imageInputRef = ref<HTMLInputElement | null>(null)
const isCapabilityPopoverOpen = ref<boolean>(false)
const capabilityContainerRef = ref<HTMLElement | null>(null)
const isDraggingFile = ref<boolean>(false)
const ragFeedback = ref<{ type: 'error' | 'info'; message: string } | null>(null)

const MAX_RAG_FILE_BYTES = 2 * 1024 * 1024
const MAX_RAG_DOCS = 10
const ALLOWED_RAG_EXTS = new Set([
  'md',
  'markdown',
  'txt',
  'json',
  'csv',
  'js',
  'ts',
  'jsx',
  'tsx',
  'vue',
  'html',
  'htm',
  'css',
  'java',
  'py',
  'cpp',
  'c',
  'h',
  'hpp',
  'sql',
  'yml',
  'yaml',
  'xml',
  'log',
])

function showRagNotice(type: 'error' | 'info', message: string) {
  ragFeedback.value = { type, message }
  window.setTimeout(() => {
    if (ragFeedback.value?.message === message) {
      ragFeedback.value = null
    }
  }, 3200)
}

function isSupportedTextFile(file: File): boolean {
  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  return ALLOWED_RAG_EXTS.has(ext) || file.type.startsWith('text/')
}

async function processRagFiles(files: FileList | File[]) {
  const list = Array.from(files || [])
  if (list.length === 0) return

  let addedCount = 0
  for (const file of list) {
    if (chatStore.ragDocuments.length >= MAX_RAG_DOCS) {
      showRagNotice('error', `最多同时挂载 ${MAX_RAG_DOCS} 份本地文档`)
      break
    }
    if (!isSupportedTextFile(file)) {
      showRagNotice('error', `暂不支持解析「${file.name}」，请上传文本、Markdown 或代码文件`)
      continue
    }
    if (file.size > MAX_RAG_FILE_BYTES) {
      showRagNotice('error', `「${file.name}」超过 2MB 上限，请精简后挂载`)
      continue
    }
    await chatStore.addRagDocument(file)
    addedCount += 1
  }

  if (addedCount > 0) {
    showRagNotice('info', `已挂载 ${addedCount} 份本地文档`)
  }
}

function triggerRagFilePicker() {
  fileInputRef.value?.click()
}

async function handleRagFileSelect(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files && input.files.length > 0) {
    await processRagFiles(input.files)
    input.value = ''
  }
}

function triggerImagePicker() {
  imageInputRef.value?.click()
}

async function processImageFiles(files: FileList | File[]) {
  const { added, errors } = await chatStore.addPendingImageFiles(files)
  if (errors.length > 0) {
    showRagNotice('error', errors[0])
  } else if (added > 0) {
    showRagNotice('info', `已添加 ${added} 张图片，将随消息发送至 DeepSeek 视觉模型`)
  }
}

async function handleImageFileSelect(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files && input.files.length > 0) {
    await processImageFiles(input.files)
    input.value = ''
  }
}

async function handlePaste(e: ClipboardEvent) {
  const items = e.clipboardData?.items
  if (!items || items.length === 0) return
  const pastedImages: File[] = []
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile()
      if (f) pastedImages.push(f)
    }
  }
  if (pastedImages.length > 0) {
    e.preventDefault()
    await processImageFiles(pastedImages)
  }
}

async function handleRagDrop(e: DragEvent) {
  isDraggingFile.value = false
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    const allFiles = Array.from(e.dataTransfer.files)
    const imageFiles = allFiles.filter(isLikelyImageFile)
    const docFiles = allFiles.filter((f) => !isLikelyImageFile(f))
    if (imageFiles.length > 0) {
      await processImageFiles(imageFiles)
    }
    if (docFiles.length > 0) {
      await processRagFiles(docFiles)
    }
  }
}

function handleMountWhitepaper() {
  const mounted = chatStore.mountBuiltinWhitepaper()
  showRagNotice(
    'info',
    mounted
      ? '已挂载内置《XCWeb 2026 技术白皮书》，可直接提问并点击引用溯源'
      : '当前已挂载《XCWeb 2026 技术白皮书》',
  )
}

// @ 工具调用菜单状态
interface MentionToolItem {
  name: string
  title: string
  description: string
  isCustom?: boolean
}

const isMentionOpen = ref<boolean>(false)
const mentionQuery = ref<string>('')
const mentionHighlightIdx = ref<number>(0)

const BUILTIN_MENTION_TOOLS: MentionToolItem[] = [
  {
    name: 'ask_user',
    title: '互动提问工具',
    description: '让 AI 先向你发起 A/B/C/D 选项提问',
  },
  {
    name: 'html_card',
    title: '透明微卡片',
    description: '生成无边框可交互 HTML 微卡片',
  },
  {
    name: 'html_page',
    title: '完整单文件网页',
    description: '生成全屏多栏交互式网页应用',
  },
  {
    name: 'rag',
    title: '知识库检索',
    description: '结合当前已挂载的参考文档回答',
  },
]

const filteredMentionTools = computed<MentionToolItem[]>(() => {
  const customList: MentionToolItem[] = configStore.enabledCustomTools.map((t) => ({
    name: t.name,
    title: t.title || t.name,
    description: t.description,
    isCustom: true,
  }))
  const all = [...BUILTIN_MENTION_TOOLS, ...customList]
  const q = mentionQuery.value.toLowerCase()
  if (!q) return all
  return all.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.title.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q),
  )
})

function updateMentionState() {
  const el = textareaRef.value
  const text = chatStore.inputDraft
  const cursor = el ? (el.selectionStart ?? text.length) : text.length
  const beforeCursor = text.slice(0, cursor)
  const match = beforeCursor.match(/(?:^|\s)@([a-zA-Z0-9_]*)$/)
  if (match) {
    isMentionOpen.value = true
    mentionQuery.value = match[1] || ''
    mentionHighlightIdx.value = 0
  } else {
    isMentionOpen.value = false
    mentionQuery.value = ''
  }
}

function selectMentionTool(item: MentionToolItem) {
  const el = textareaRef.value
  const text = chatStore.inputDraft
  const cursor = el ? (el.selectionStart ?? text.length) : text.length
  const beforeCursor = text.slice(0, cursor)
  const afterCursor = text.slice(cursor)
  const replacedBefore = beforeCursor.replace(/@([a-zA-Z0-9_]*)$/, `@${item.name} `)
  chatStore.inputDraft = `${replacedBefore}${afterCursor}`
  isMentionOpen.value = false
  mentionQuery.value = ''
  void nextTick(() => {
    if (textareaRef.value) {
      textareaRef.value.focus()
      const pos = replacedBefore.length
      textareaRef.value.setSelectionRange(pos, pos)
      adjustTextareaHeight()
    }
  })
}

function openCustomToolsWorkshop() {
  isMentionOpen.value = false
  configStore.showCustomToolsModal = true
}

// 估算当前上下文 + 端侧 RAG 命中切片 + 输入框的累计 Token 数量
const estimatedContextTokens = computed<number>(() => {
  const historyText = chatStore.currentMessages.map((m) => m.content).join('\n')
  const ragText =
    chatStore.activeRagChunks.length > 0
      ? chatStore
          .retrieveTopRagChunks(chatStore.inputDraft || '概述', 3)
          .map((c) => c.content)
          .join('\n')
      : ''
  const combined = [
    configStore.systemPrompt,
    ragText,
    historyText,
    chatStore.inputDraft,
  ]
    .filter(Boolean)
    .join('\n')
  const pendingImageTokens = chatStore.pendingImages.reduce(
    (sum, img) => sum + estimateImageTokens(img.detail),
    0,
  )
  const textTokens =
    chatStore.inputDraft.trim() || chatStore.currentMessages.length > 0 || Boolean(ragText)
      ? quotaStore.estimateTokens(combined)
      : 0
  return textTokens + pendingImageTokens
})

const isOverContextLimit = computed<boolean>(() => {
  if (quotaStore.unlimited) return false
  return estimatedContextTokens.value > quotaStore.contextTokenLimit
})

function adjustTextareaHeight() {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(180, Math.max(48, el.scrollHeight))}px`
}

watch(
  () => chatStore.inputDraft,
  () => {
    void nextTick(() => {
      adjustTextareaHeight()
      updateMentionState()
    })
  },
)

function handleKeydown(e: KeyboardEvent) {
  if (isMentionOpen.value && filteredMentionTools.value.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      mentionHighlightIdx.value =
        (mentionHighlightIdx.value + 1) % filteredMentionTools.value.length
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      mentionHighlightIdx.value =
        (mentionHighlightIdx.value - 1 + filteredMentionTools.value.length) %
        filteredMentionTools.value.length
      return
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      selectMentionTool(filteredMentionTools.value[mentionHighlightIdx.value])
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      isMentionOpen.value = false
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    void handleSend()
  }
}

async function handleSend() {
  if ((!chatStore.inputDraft.trim() && chatStore.pendingImages.length === 0) || chatStore.isGenerating) return
  await chatStore.sendMessage(chatStore.inputDraft)
  await nextTick(adjustTextareaHeight)
}

function handleClickOutside(e: MouseEvent) {
  if (
    capabilityContainerRef.value &&
    !capabilityContainerRef.value.contains(e.target as Node)
  ) {
    isCapabilityPopoverOpen.value = false
  }
}

onMounted(() => {
  document.addEventListener('click', handleClickOutside)
})

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside)
})
</script>

<template>
  <div class="w-full max-w-4xl mx-auto px-4 pb-2.5 pt-1 z-10">
    <!-- 无损历史重试状态微横幅 -->
    <div
      v-if="chatStore.retryingMessageId"
      class="mb-2 px-3 py-1.5 rounded-xl bg-primary/15 border border-primary/40 flex items-center justify-between text-xs text-primary-light"
    >
      <div class="flex items-center gap-2">
        <RotateCcw class="w-3.5 h-3.5 animate-spin" />
        <span>正在无损重试：后续对话将保留，新回答作为新版本分支生成</span>
      </div>
      <button
        type="button"
        class="text-muted hover:text-main"
        @click="chatStore.clearLosslessRetryState()"
      >
        取消
      </button>
    </div>

    <!-- 互动提问分页 Dock（位于输入栏上方，q1 选择后自动翻页到 q2） -->
    <AskUserDock />

    <!-- 隐藏本地文档与图片选择框 -->
    <input
      ref="fileInputRef"
      type="file"
      multiple
      accept=".md,.markdown,.txt,.json,.csv,.js,.ts,.jsx,.tsx,.vue,.html,.htm,.css,.java,.py,.cpp,.c,.h,.hpp,.sql,.yml,.yaml,.xml,.log"
      class="hidden"
      @change="handleRagFileSelect"
    />
    <input
      ref="imageInputRef"
      type="file"
      multiple
      accept="image/jpeg,image/png,image/gif,image/webp"
      class="hidden"
      @change="handleImageFileSelect"
    />

    <!-- 主输入容器：带 .chat-input-target 锚点供无损历史重试克隆气泡飞入定位，并支持文件拖拽挂载 -->
    <div
      class="chat-input-target relative rounded-2xl glass-panel p-3 transition-all focus-within:border-primary/60 focus-within:shadow-cyber-glow"
      :class="isDraggingFile ? 'border-cyber-cyan ring-2 ring-cyber-cyan/35 bg-cyber-cyan/5' : ''"
      @dragover.prevent="isDraggingFile = true"
      @dragleave.prevent="isDraggingFile = false"
      @drop.prevent="handleRagDrop"
    >
      <!-- 端侧隐私 RAG 提示条 -->
      <div
        v-if="ragFeedback"
        class="mb-2 px-2.5 py-1.5 rounded-xl text-[11px] flex items-center justify-between border"
        :class="
          ragFeedback.type === 'error'
            ? 'bg-red-500/10 border-red-500/35 text-red-400'
            : 'bg-cyber-cyan/10 border-cyber-cyan/35 text-cyber-cyan'
        "
      >
        <span>{{ ragFeedback.message }}</span>
        <button type="button" class="opacity-70 hover:opacity-100" @click="ragFeedback = null">
          <X class="w-3 h-3" />
        </button>
      </div>

      <!-- 已挂载的待发送图片缩略图队列（支持 DeepSeek Vision 细节级别调节） -->
      <div
        v-if="chatStore.pendingImages.length > 0"
        data-testid="pending-images-strip"
        class="mb-2 pb-2 border-b border-subtle/60 flex flex-wrap items-center gap-2"
      >
        <div
          v-for="img in chatStore.pendingImages"
          :key="img.id"
          class="group relative flex items-center gap-2 p-1.5 pr-2 rounded-xl bg-elevated/75 border border-subtle max-w-[260px]"
        >
          <img
            v-if="img.dataUrl"
            :src="img.dataUrl"
            :alt="img.name"
            class="w-11 h-11 rounded-lg object-cover border border-subtle shrink-0"
          />
          <div class="min-w-0 flex-1 space-y-1">
            <div class="text-[11px] font-medium text-main truncate" :title="img.name">
              {{ img.name }}
            </div>
            <div class="flex items-center gap-1.5">
              <span v-if="img.width && img.height" class="text-[10px] font-mono text-muted">
                {{ img.width }}x{{ img.height }}
              </span>
              <select
                :value="img.detail || 'auto'"
                :aria-label="`${img.name} 图像精度`"
                class="studio-branded-select px-1.5 py-0.5 rounded-md border text-[10px] font-mono"
                @change="chatStore.updatePendingImageDetail(img.id, ($event.target as HTMLSelectElement).value as ImageDetailLevel)"
              >
                <option v-for="opt in IMAGE_DETAIL_OPTIONS" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </div>
          </div>
          <button
            type="button"
            class="p-1 rounded-lg text-muted hover:text-rose-400 hover:bg-card transition-colors shrink-0"
            :aria-label="`移除图片 ${img.name}`"
            @click="chatStore.removePendingImage(img.id)"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <!-- 已挂载的端侧隐私知识库文档列表 -->
      <div
        v-if="chatStore.ragDocuments.length > 0"
        class="mb-2 pb-2 border-b border-subtle/60 flex flex-wrap items-center gap-1.5"
      >
        <span class="inline-flex items-center gap-1 text-[10px] font-medium text-cyber-cyan px-1.5 py-0.5 rounded bg-cyber-cyan/10 border border-cyber-cyan/25">
          <BookOpen class="w-3 h-3" />
          <span>已挂载文档</span>
        </span>
        <div
          v-for="doc in chatStore.ragDocuments"
          :key="doc.id"
          class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-elevated/80 border border-subtle text-[11px] text-main max-w-[220px]"
        >
          <FileText class="w-3 h-3 text-primary-light shrink-0" />
          <span class="truncate">{{ doc.name }}</span>
          <span class="text-[10px] text-muted font-mono shrink-0">{{ doc.chunksCount ?? 0 }}段</span>
          <button
            type="button"
            class="text-muted hover:text-red-400 transition-colors shrink-0"
            title="移除该文档"
            @click="chatStore.removeRagDocument(doc.id)"
          >
            <X class="w-3 h-3" />
          </button>
        </div>
      </div>
      <!-- @ 工具调用浮层 -->
      <div
        v-if="isMentionOpen"
        class="absolute left-0 right-0 bottom-full mb-2 rounded-2xl glass-modal border border-subtle p-2 shadow-2xl z-30 animate-slide-up"
      >
        <div class="flex items-center justify-between px-2 py-1 text-[11px] text-muted border-b border-subtle/60 mb-1">
          <span class="flex items-center gap-1.5 font-medium text-sub">
            <Wrench class="w-3 h-3 text-primary-light" />
            <span>选择要调用的工具（@工具名）</span>
          </span>
          <button
            type="button"
            class="inline-flex items-center gap-1 text-primary-light hover:underline"
            @mousedown.prevent="openCustomToolsWorkshop"
          >
            <Plus class="w-3 h-3" />
            <span>编写自定义工具</span>
          </button>
        </div>

        <div class="max-h-52 overflow-y-auto space-y-0.5">
          <button
            v-for="(item, idx) in filteredMentionTools"
            :key="item.name"
            type="button"
            class="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl text-left text-xs transition-colors"
            :class="
              idx === mentionHighlightIdx
                ? 'bg-primary/15 text-main border border-primary/35'
                : 'text-sub hover:bg-elevated/70 hover:text-main border border-transparent'
            "
            @mousedown.prevent="selectMentionTool(item)"
          >
            <div class="flex items-center gap-2 min-w-0">
              <span class="font-mono font-semibold text-primary-light shrink-0">
                @{{ item.name }}
              </span>
              <span class="font-medium text-main truncate">{{ item.title }}</span>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <span
                v-if="item.isCustom"
                class="px-1.5 py-0.5 rounded bg-cyber-cyan/15 text-cyber-cyan text-[10px]"
              >
                自定义
              </span>
              <span class="text-[11px] text-muted hidden sm:inline truncate max-w-[220px]">
                {{ item.description }}
              </span>
            </div>
          </button>
        </div>
      </div>

      <textarea
        ref="textareaRef"
        v-model="chatStore.inputDraft"
        rows="2"
        placeholder="输入问题，支持拖拽/粘贴图片 (JPEG/PNG/GIF/WebP) 或文档，输入 @ 调用工具，Enter 发送..."
        class="w-full bg-transparent text-sm text-main placeholder-muted resize-none focus:outline-none leading-relaxed max-h-44"
        @keydown="handleKeydown"
        @click="updateMentionState"
        @paste="handlePaste"
      />

      <!-- 底部精简工具栏 -->
      <div class="flex items-center justify-between gap-2 pt-2 border-t border-subtle/60">
        <!-- 左侧：二级模式配置浮层入口 + 快速状态微胶囊 -->
        <div ref="capabilityContainerRef" class="relative flex items-center gap-1.5">
          <!-- 二级配置唤起按钮 -->
          <button
            type="button"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs transition-all border"
            :class="
              isCapabilityPopoverOpen
                ? 'bg-primary/20 text-primary-light border-primary/50'
                : 'bg-elevated/70 text-sub border-subtle hover:text-main hover:border-primary/40'
            "
            title="展开二级模式配置"
            @click="isCapabilityPopoverOpen = !isCapabilityPopoverOpen"
          >
            <Sliders class="w-3.5 h-3.5 text-primary-light" />
            <span>模式配置</span>
            <ChevronUp
              class="w-3 h-3 text-muted transition-transform"
              :class="isCapabilityPopoverOpen ? 'rotate-180' : ''"
            />
          </button>

          <!-- 快速状态微指示标签 (可直接点击微调) -->
          <button
            type="button"
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] border transition-all"
            :class="
              configStore.enableThinking
                ? 'bg-cyber-cyan/15 text-cyber-cyan border-cyber-cyan/35'
                : 'bg-elevated/40 text-muted border-transparent hover:text-sub'
            "
            :title="`深度思考: ${configStore.enableThinking ? '开启' : '关闭'}`"
            @click="configStore.updateSettings({ enableThinking: !configStore.enableThinking })"
          >
            <Brain class="w-3 h-3" />
            <span>思考</span>
          </button>

          <button
            type="button"
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] border transition-all"
            :class="
              configStore.enableAgent
                ? 'bg-primary/20 text-primary-light border-primary/40'
                : 'bg-elevated/40 text-muted border-transparent hover:text-sub'
            "
            :title="`Agent 规划: ${configStore.enableAgent ? '开启' : '关闭'}`"
            @click="configStore.updateSettings({ enableAgent: !configStore.enableAgent })"
          >
            <Bot class="w-3 h-3" />
            <span>Agent</span>
          </button>

          <!-- 图片理解上传入口（DeepSeek Vision） -->
          <button
            type="button"
            data-testid="upload-image-btn"
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] border transition-all"
            :class="
              chatStore.pendingImages.length > 0
                ? 'bg-primary/15 text-primary-light border-primary/35'
                : 'bg-elevated/40 text-sub border-transparent hover:text-main hover:bg-elevated/70'
            "
            title="上传或粘贴图片（支持 JPEG / PNG / GIF / WebP，单张不超过 8MB）"
            @click="triggerImagePicker"
          >
            <ImagePlus class="w-3 h-3" />
            <span>图片{{ chatStore.pendingImages.length > 0 ? ` (${chatStore.pendingImages.length})` : '' }}</span>
          </button>

          <!-- 端侧隐私文档挂载入口 -->
          <button
            type="button"
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] border transition-all"
            :class="
              chatStore.ragDocuments.length > 0
                ? 'bg-cyber-cyan/15 text-cyber-cyan border-cyber-cyan/35'
                : 'bg-elevated/40 text-sub border-transparent hover:text-main hover:bg-elevated/70'
            "
            title="挂载本地 Markdown / 文本 / 代码文档执行端侧隐私 RAG"
            @click="triggerRagFilePicker"
          >
            <Paperclip class="w-3 h-3" />
            <span>文档{{ chatStore.ragDocuments.length > 0 ? ` (${chatStore.ragDocuments.length})` : '' }}</span>
          </button>

          <!-- 二级模式配置浮层面板 (Capability Popover) -->
          <div
            v-if="isCapabilityPopoverOpen"
            class="absolute left-0 bottom-10 w-72 p-3 rounded-2xl glass-modal shadow-2xl border border-subtle space-y-3 z-50 text-xs animate-slide-up"
          >
            <div class="flex items-center justify-between text-xs font-semibold text-main pb-1 border-b border-subtle">
              <span>模型推理与协同能力</span>
            </div>

            <!-- 深度思考开关 -->
            <div
              class="flex items-center justify-between p-2 rounded-xl bg-elevated/50 border border-subtle cursor-pointer hover:border-primary/40 transition-colors"
              @click="configStore.updateSettings({ enableThinking: !configStore.enableThinking })"
            >
              <div class="space-y-0.5 min-w-0 pr-2">
                <div class="flex items-center gap-1.5 font-medium text-main">
                  <Brain class="w-3.5 h-3.5 text-cyber-cyan" />
                  <span>深度思考思维链</span>
                </div>
                <p class="text-[10px] text-muted leading-tight">
                  呈现模型反思推理过程与跳动计时器
                </p>
              </div>
              <div
                class="w-9 h-5 rounded-full transition-colors relative flex items-center p-0.5 shrink-0"
                :class="configStore.enableThinking ? 'bg-cyber-cyan' : 'bg-elevated border border-subtle'"
              >
                <div
                  class="w-4 h-4 rounded-full bg-white transition-transform"
                  :class="configStore.enableThinking ? 'translate-x-4' : 'translate-x-0'"
                />
              </div>
            </div>

            <!-- Agent 规划开关 -->
            <div
              class="flex items-center justify-between p-2 rounded-xl bg-elevated/50 border border-subtle cursor-pointer hover:border-primary/40 transition-colors"
              @click="configStore.updateSettings({ enableAgent: !configStore.enableAgent })"
            >
              <div class="space-y-0.5 min-w-0 pr-2">
                <div class="flex items-center gap-1.5 font-medium text-main">
                  <Bot class="w-3.5 h-3.5 text-primary-light" />
                  <span>Agent 规划与工具链</span>
                </div>
                <p class="text-[10px] text-muted leading-tight">
                  多阶段决策（规划、工具调用、数据总结）
                </p>
              </div>
              <div
                class="w-9 h-5 rounded-full transition-colors relative flex items-center p-0.5 shrink-0"
                :class="configStore.enableAgent ? 'bg-primary' : 'bg-elevated border border-subtle'"
              >
                <div
                  class="w-4 h-4 rounded-full bg-white transition-transform"
                  :class="configStore.enableAgent ? 'translate-x-4' : 'translate-x-0'"
                />
              </div>
            </div>

            <!-- 智能卡片优先展示开关 -->
            <div
              class="flex items-center justify-between p-2 rounded-xl bg-elevated/50 border border-subtle cursor-pointer hover:border-emerald-500/40 transition-colors"
              @click="configStore.updateSettings({ enableCardMode: !configStore.enableCardMode })"
            >
              <div class="space-y-0.5 min-w-0 pr-2">
                <div class="flex items-center gap-1.5 font-medium text-main">
                  <LayoutGrid class="w-3.5 h-3.5 text-emerald-400" />
                  <span>智能卡片优先展示</span>
                </div>
                <p class="text-[10px] text-muted leading-tight">
                  优先以无边框自适应卡片呈现内容，提升易读性与美观度
                </p>
              </div>
              <div
                class="w-9 h-5 rounded-full transition-colors relative flex items-center p-0.5 shrink-0"
                :class="configStore.enableCardMode ? 'bg-emerald-500' : 'bg-elevated border border-subtle'"
              >
                <div
                  class="w-4 h-4 rounded-full bg-white transition-transform"
                  :class="configStore.enableCardMode ? 'translate-x-4' : 'translate-x-0'"
                />
              </div>
            </div>

            <!-- 端侧轻量 RAG 快捷入口 -->
            <div class="p-2 rounded-xl bg-elevated/40 border border-subtle space-y-2">
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5 font-medium text-main">
                  <BookOpen class="w-3.5 h-3.5 text-cyber-cyan" />
                  <span>本地知识库</span>
                </div>
              </div>
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  class="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-card border border-subtle text-[11px] text-sub hover:text-main hover:border-primary/40 transition-colors"
                  @click="triggerRagFilePicker"
                >
                  <Paperclip class="w-3 h-3" />
                  <span>选择本地文件</span>
                </button>
                <button
                  type="button"
                  class="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-cyber-cyan/15 border border-cyber-cyan/35 text-[11px] text-cyber-cyan hover:bg-cyber-cyan/25 transition-colors"
                  @click="handleMountWhitepaper"
                >
                  <BookOpen class="w-3 h-3" />
                  <span>挂载技术白皮书</span>
                </button>
              </div>
            </div>

            <!-- 上下文 Token 详情 -->
            <div class="p-2 rounded-xl bg-elevated/30 border border-subtle text-[11px] space-y-1">
              <div class="flex items-center justify-between text-muted">
                <span>上下文占用估算</span>
                <span class="font-mono text-main">
                  {{ estimatedContextTokens.toLocaleString() }}
                  /
                  {{ quotaStore.unlimited ? '∞' : `${quotaStore.contextTokenLimit / 1000}K` }}
                </span>
              </div>
              <div
                v-if="!quotaStore.unlimited"
                class="w-full h-1 rounded-full bg-elevated overflow-hidden"
              >
                <div
                  class="h-full rounded-full transition-all"
                  :class="isOverContextLimit ? 'bg-red-500' : 'bg-primary-light'"
                  :style="{
                    width: `${Math.min(100, (estimatedContextTokens / quotaStore.contextTokenLimit) * 100)}%`,
                  }"
                />
              </div>
            </div>
          </div>
        </div>

        <!-- 右侧：简洁 Token 计数 + 发送/停止按钮 -->
        <div class="flex items-center gap-2.5 ml-auto">
          <span
            class="text-[11px] font-mono text-muted"
            :class="isOverContextLimit ? 'text-red-400 font-semibold' : ''"
          >
            {{ estimatedContextTokens.toLocaleString() }} Tokens
          </span>

          <button
            v-if="chatStore.isGenerating"
            type="button"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 hover:bg-red-500/30 text-xs font-medium transition-all"
            @click="chatStore.stopGeneration()"
          >
            <Square class="w-3.5 h-3.5 fill-current" />
            <span>停止</span>
          </button>

          <button
            v-else
            type="button"
            :disabled="!chatStore.inputDraft.trim() && chatStore.pendingImages.length === 0"
            class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl cyber-btn-primary text-xs font-medium"
            @click="handleSend"
          >
            <Send class="w-3.5 h-3.5" />
            <span>发送</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 主工作区底部 ICP 与公安联网备案信息 -->
    <IcpFooter variant="workspace" class="mt-2" />
  </div>
</template>