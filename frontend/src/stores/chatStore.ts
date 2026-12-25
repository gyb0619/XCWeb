import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  AgentStep,
  Attachment,
  ChatCompletionRequest,
  Conversation,
  ImageDetailLevel,
  Message,
  MessageVersion,
  RagChunk,
  SSEDeltaEvent,
  SSEDoneEvent,
  SSEErrorEvent,
  SSEMetaEvent,
  SSEUsageEvent,
  SyncConversationResponse,
} from '@/types/api'
import {
  idbDeleteConversation,
  idbGetConversations,
  idbSaveConversation,
} from '@/utils/idb'
import {
  apiRequest,
  buildAuthHeaders,
  handleHttpErrorResponse,
} from '@/utils/apiClient'
import { useAuthStore } from '@/stores/authStore'
import { useConfigStore } from '@/stores/configStore'
import { useQuotaStore } from '@/stores/quotaStore'
import {
  BUILTIN_WHITEPAPER_DOC,
  chunkDocumentText,
  scoreRagChunks,
} from '@/utils/clientRag'
import {
  replaceArtifactCodeAtOffset,
  type MessageSegment,
} from '@/utils/messageParser'
import {
  buildMultimodalContent,
  estimateImageTokens,
  extractMessageText,
  isAllowedImageDataUrl,
  MAX_IMAGES_PER_MESSAGE,
  MAX_TOTAL_IMAGES_BYTES,
  validateAndEncodeImageFile,
} from '@/utils/vision'

function createId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export const useChatStore = defineStore('chat', () => {
  const conversations = ref<Conversation[]>([])
  const activeConversationId = ref<string>('')
  const isIncognito = ref<boolean>(false)
  const incognitoConversation = ref<Conversation | null>(null)
  const incognitoNotice = ref<string | null>(null)

  const isGenerating = ref<boolean>(false)
  const abortController = ref<AbortController | null>(null)

  // 无损历史重试状态 (PRD 4.3)
  const retryingMessageId = ref<string | null>(null)
  const retryTargetAssistantId = ref<string | null>(null)
  const inputDraft = ref<string>('')

  // 端侧轻量 RAG 本地文档挂载列表 (PRD 6.2)
  const ragDocuments = ref<Attachment[]>([])
  const activeRagChunks = ref<RagChunk[]>([])
  const highlightedRagChunk = ref<RagChunk | null>(null)

  // 互动提问工具状态 (tool:ask_user，持久化至 localStorage 防止刷新丢失)
  const ASK_USER_STATE_KEY = 'xcweb_ask_user_state_v1'

  function loadAskUserState(): {
    answers: Record<string, string>
    details: Record<string, Array<{ question: string; answer: string }>>
  } {
    try {
      const raw = localStorage.getItem(ASK_USER_STATE_KEY)
      if (!raw) return { answers: {}, details: {} }
      const parsed = JSON.parse(raw) as {
        answers?: Record<string, string>
        details?: Record<string, Array<{ question: string; answer: string }>>
      }
      return {
        answers: parsed.answers || {},
        details: parsed.details || {},
      }
    } catch {
      return { answers: {}, details: {} }
    }
  }

  const initialAskState = loadAskUserState()
  const submittedAskUserAnswers = ref<Record<string, string>>(initialAskState.answers)
  const submittedAskUserDetails = ref<
    Record<string, Array<{ question: string; answer: string }>>
  >(initialAskState.details)
  const askRetryNeededIds = ref<Record<string, boolean>>({})
  const dismissedAskUserIds = ref<Record<string, boolean>>({})
  const forceOpenAskKey = ref<string | null>(null)

  function saveAskUserState() {
    try {
      localStorage.setItem(
        ASK_USER_STATE_KEY,
        JSON.stringify({
          answers: submittedAskUserAnswers.value,
          details: submittedAskUserDetails.value,
        }),
      )
    } catch {
      // ignore
    }
  }

  function markAskUserSubmitted(
    askKey: string,
    summary: string,
    details: Array<{ question: string; answer: string }> = [],
  ) {
    submittedAskUserAnswers.value = {
      ...submittedAskUserAnswers.value,
      [askKey]: summary,
    }
    submittedAskUserDetails.value = {
      ...submittedAskUserDetails.value,
      [askKey]: details,
    }
    const nextRetry = { ...askRetryNeededIds.value }
    delete nextRetry[askKey]
    askRetryNeededIds.value = nextRetry
    if (forceOpenAskKey.value === askKey) {
      forceOpenAskKey.value = null
    }
    saveAskUserState()
  }

  function clearAskUserSubmitted(askKey: string, markRetryNeeded = true) {
    const nextAnswers = { ...submittedAskUserAnswers.value }
    delete nextAnswers[askKey]
    submittedAskUserAnswers.value = nextAnswers

    const nextDetails = { ...submittedAskUserDetails.value }
    delete nextDetails[askKey]
    submittedAskUserDetails.value = nextDetails

    if (markRetryNeeded) {
      askRetryNeededIds.value = {
        ...askRetryNeededIds.value,
        [askKey]: true,
      }
    }
    saveAskUserState()
  }

  function dismissAskUser(askKey: string) {
    dismissedAskUserIds.value = {
      ...dismissedAskUserIds.value,
      [askKey]: true,
    }
  }

  function reopenAskUser(askKey: string) {
    const next = { ...dismissedAskUserIds.value }
    delete next[askKey]
    dismissedAskUserIds.value = next
    forceOpenAskKey.value = askKey
  }

  function clearDismissedAskUsers() {
    dismissedAskUserIds.value = {}
    forceOpenAskKey.value = null
  }

  // 预留给阶段 3 (@AI-LLM-Engineer) 挂载自定义流式处理器
  const externalStreamExecutor = ref<
    ((req: ChatCompletionRequest, assistantMsg: Message, signal: AbortSignal) => Promise<void>) | null
  >(null)

  // 待发送的多模态图片附件队列（独立于端侧 RAG 文本文档）
  const pendingImages = ref<Attachment[]>([])

  async function addPendingImageFiles(files: FileList | File[]): Promise<{ added: number; errors: string[] }> {
    const list = Array.from(files || [])
    const errors: string[] = []
    let added = 0
    let currentBytes = pendingImages.value.reduce((sum, img) => sum + (img.size || 0), 0)

    for (const file of list) {
      if (pendingImages.value.length >= MAX_IMAGES_PER_MESSAGE) {
        errors.push(`单条消息最多附加 ${MAX_IMAGES_PER_MESSAGE} 张图片`)
        break
      }
      if (currentBytes + file.size > MAX_TOTAL_IMAGES_BYTES) {
        errors.push(`单条消息图片总大小超过 10MB 上限，请减少或压缩图片`)
        break
      }
      const res = await validateAndEncodeImageFile(file)
      if (!res.ok || !res.attachment) {
        errors.push(res.error || `无法识别图片「${file.name}」`)
        continue
      }
      pendingImages.value.push(res.attachment)
      currentBytes += res.attachment.size
      added += 1
    }
    return { added, errors }
  }

  function removePendingImage(id: string) {
    pendingImages.value = pendingImages.value.filter((img) => img.id !== id)
  }

  function updatePendingImageDetail(id: string, detail: ImageDetailLevel) {
    pendingImages.value = pendingImages.value.map((img) =>
      img.id === id ? { ...img, detail } : img,
    )
  }

  function clearPendingImages() {
    pendingImages.value = []
  }

  const ownerStorageKey = computed<string>(() => {
    const authStore = useAuthStore()
    if (authStore.isLoggedIn && authStore.user) {
      return `user_${authStore.user.id}`
    }
    const fpPrefix = authStore.fingerprintHash ? authStore.fingerprintHash.slice(0, 12) : ''
    return `guest_${fpPrefix || authStore.guestId || 'anon'}`
  })

  const activeConversation = computed<Conversation | null>(() => {
    if (isIncognito.value) {
      return incognitoConversation.value
    }
    return (
      conversations.value.find((c) => c.id === activeConversationId.value) ||
      conversations.value[0] ||
      null
    )
  })

  const currentMessages = computed<Message[]>(() => {
    return activeConversation.value?.messages ?? []
  })

  function hydrateMessageFields(msg: Message): Message {
    let parsedAttachments: Attachment[] = msg.attachments ?? []
    if (!parsedAttachments.length && msg.attachmentsJson) {
      try {
        parsedAttachments = JSON.parse(msg.attachmentsJson) as Attachment[]
      } catch {
        parsedAttachments = []
      }
    }

    let parsedVersions: MessageVersion[] = msg.versions ?? []
    if (!parsedVersions.length && msg.versionsJson) {
      try {
        parsedVersions = JSON.parse(msg.versionsJson) as MessageVersion[]
      } catch {
        parsedVersions = []
      }
    }

    if (msg.role === 'assistant' && parsedVersions.length === 0 && msg.content) {
      parsedVersions = [
        {
          versionId: `${msg.id}_v1`,
          content: msg.content,
          thinkingContent: msg.thinkingContent ?? null,
          thinkingDurationMs: msg.thinkingDurationMs,
          agentSteps: msg.agentSteps,
          ragCitations: msg.ragCitations,
          model: msg.model,
          isMock: msg.isMock,
          fallbackReason: msg.fallbackReason,
          usage: msg.usage,
          createdAt: msg.createdAt,
        },
      ]
    }

    const inferredAskReply =
      msg.kind === 'ask_reply' ||
      (msg.role === 'user' &&
        ((/^\*\*Q\d+：/.test(msg.content) && /\nA：/.test(msg.content)) ||
          msg.content.startsWith('以下是我的回答：')))

    return {
      ...msg,
      kind: inferredAskReply ? 'ask_reply' : msg.kind,
      isRetrying: false,
      attachments: parsedAttachments,
      versions: parsedVersions,
      currentVersionIndex:
        msg.currentVersionIndex !== undefined
          ? msg.currentVersionIndex
          : Math.max(0, parsedVersions.length - 1),
    }
  }

  function serializeConversationForSync(conv: Conversation): Conversation {
    return {
      ...conv,
      messages: conv.messages.map((m) => ({
        ...m,
        // 云端同步剥离大图 base64 正文，避免单次同步 JSON 膨胀；原图仍完整保留在本地 IndexedDB
        attachmentsJson: JSON.stringify(
          (m.attachments ?? []).map((att) =>
            att.isImage && att.size > 200 * 1024 ? { ...att, dataUrl: undefined } : att,
          ),
        ),
        versionsJson: JSON.stringify(m.versions ?? []),
      })),
    }
  }

  async function loadConversations(): Promise<void> {
    const stored = await idbGetConversations(ownerStorageKey.value)
    const hydrated = stored.map((conv) => ({
      ...conv,
      messages: (conv.messages || []).map(hydrateMessageFields),
    }))
    conversations.value = hydrated

    if (hydrated.length > 0) {
      if (!hydrated.some((c) => c.id === activeConversationId.value)) {
        activeConversationId.value = hydrated[0].id
      }
    } else {
      const initial = createNewConversation(false)
      activeConversationId.value = initial.id
    }
  }

  function createNewConversation(persistImmediate = true): Conversation {
    const configStore = useConfigStore()
    const now = Date.now()
    const newConv: Conversation = {
      id: createId('conv'),
      title: isIncognito.value ? '无痕临时对话' : '新对话',
      model: configStore.selectedModel,
      createdAt: now,
      updatedAt: now,
      isIncognito: isIncognito.value,
      messages: [],
    }

    if (isIncognito.value) {
      incognitoConversation.value = newConv
      return newConv
    }

    conversations.value.unshift(newConv)
    activeConversationId.value = newConv.id
    if (persistImmediate) {
      void persistConversation(newConv)
    }
    return newConv
  }

  function selectConversation(convId: string) {
    if (isIncognito.value) {
      setIncognito(false)
    }
    const target = conversations.value.find((c) => c.id === convId)
    if (target) {
      activeConversationId.value = target.id
    }
  }

  async function deleteConversation(convId: string): Promise<void> {
    const authStore = useAuthStore()
    conversations.value = conversations.value.filter((c) => c.id !== convId)
    await idbDeleteConversation(ownerStorageKey.value, convId)

    if (activeConversationId.value === convId) {
      if (conversations.value.length > 0) {
        activeConversationId.value = conversations.value[0].id
      } else {
        createNewConversation(false)
      }
    }

    if (authStore.isLoggedIn) {
      try {
        await apiRequest<void>(`/api/sync/conversations/${encodeURIComponent(convId)}`, {
          method: 'DELETE',
        })
      } catch {
        // ignore offline delete error
      }
    }
  }

  async function persistConversationWithStatus(
    conv: Conversation,
  ): Promise<'cloud' | 'local' | 'offline_error' | 'incognito'> {
    if (conv.isIncognito) return 'incognito'

    const serialized = serializeConversationForSync(conv)
    await idbSaveConversation(ownerStorageKey.value, serialized)

    const authStore = useAuthStore()
    if (authStore.isLoggedIn && authStore.token) {
      try {
        const res = await apiRequest<SyncConversationResponse>(
          '/api/sync/conversations',
          {
            method: 'POST',
            body: JSON.stringify(serialized),
          },
        )
        if (res.status === 'server_newer' && res.conversation) {
          const serverHydrated: Conversation = {
            ...res.conversation,
            messages: (res.conversation.messages || []).map(hydrateMessageFields),
          }
          const idx = conversations.value.findIndex((c) => c.id === conv.id)
          if (idx >= 0) {
            conversations.value[idx] = serverHydrated
          }
          await idbSaveConversation(ownerStorageKey.value, serverHydrated)
        }
        return 'cloud'
      } catch {
        // 离线或请求异常时保留 IndexedDB 副本，下次同步按 updatedAt 仲裁
        return 'offline_error'
      }
    }
    return 'local'
  }

  async function persistConversation(conv: Conversation): Promise<void> {
    await persistConversationWithStatus(conv)
  }

  /**
   * 写回用户在代码沙箱内修改后的代码块正文，同步更新当前版本记录并自动持久化/云端同步。
   */
  async function updateMessageArtifactCode(
    messageId: string,
    segment: MessageSegment,
    newCode: string,
  ): Promise<'cloud' | 'local' | 'offline_error' | 'incognito'> {
    const conv = activeConversation.value
    if (!conv) return 'offline_error'
    const msg = conv.messages.find((m) => m.id === messageId)
    if (!msg) return 'offline_error'

    const updatedContent = replaceArtifactCodeAtOffset(msg.content, segment, newCode)
    if (updatedContent === msg.content) {
      return persistConversationWithStatus(conv)
    }

    msg.content = updatedContent
    if (Array.isArray(msg.versions) && msg.versions.length > 0) {
      const vIdx = Math.min(
        Math.max(0, msg.currentVersionIndex ?? msg.versions.length - 1),
        msg.versions.length - 1,
      )
      const activeVer = msg.versions[vIdx]
      if (activeVer) {
        activeVer.content = updatedContent
      }
    }
    conv.updatedAt = Date.now()
    return persistConversationWithStatus(conv)
  }

  async function syncConversationsWithCloud(): Promise<void> {
    const authStore = useAuthStore()
    if (!authStore.isLoggedIn || !authStore.token) return

    try {
      const raw = await apiRequest<Conversation[] | { conversations?: Conversation[] }>(
        '/api/sync/conversations?since=0',
      )
      const remoteList = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.conversations)
          ? raw.conversations
          : null
      if (!remoteList) return

      const remoteIdSet = new Set(remoteList.map((r) => r.id))
      const localMap = new Map<string, Conversation>()
      for (const local of conversations.value) {
        localMap.set(local.id, local)
        if (!local.isIncognito && local.messages.length > 0 && !remoteIdSet.has(local.id)) {
          await persistConversation(local)
        }
      }

      for (const remote of remoteList) {
        const hydratedRemote: Conversation = {
          ...remote,
          messages: (remote.messages || []).map(hydrateMessageFields),
        }
        const existingLocal = localMap.get(remote.id)
        if (!existingLocal || hydratedRemote.updatedAt >= existingLocal.updatedAt) {
          localMap.set(remote.id, hydratedRemote)
          await idbSaveConversation(ownerStorageKey.value, hydratedRemote)
        } else {
          // 本地比服务端更新，主动上推
          void persistConversation(existingLocal)
        }
      }

      let merged = Array.from(localMap.values()).sort(
        (a, b) => b.updatedAt - a.updatedAt,
      )
      if (merged.length > 1) {
        const filtered = merged.filter(
          (c) => !(c.messages.length === 0 && c.title === '新对话' && !remoteIdSet.has(c.id)),
        )
        if (filtered.length > 0) {
          merged = filtered
        }
      }
      conversations.value = merged
      if (merged.length > 0 && !merged.some((c) => c.id === activeConversationId.value)) {
        activeConversationId.value = merged[0].id
      }
    } catch {
      // ignore offline error
    }
  }

  /**
   * 切换无痕临时对话模式（PRD 2.1：仅登录用户可用，游客点击提示需登录）
   */
  function toggleIncognito(triggerEl?: HTMLElement | null): boolean {
    const authStore = useAuthStore()
    if (authStore.isGuest) {
      incognitoNotice.value =
        '无痕临时对话为注册用户专享功能，登录后即可开启不留痕隐私会话。'
      setTimeout(() => {
        if (incognitoNotice.value) incognitoNotice.value = null
      }, 4000)
      return false
    }

    setIncognito(!isIncognito.value, triggerEl)
    return true
  }

  function setIncognito(enabled: boolean, triggerEl?: HTMLElement | null) {
    const configStore = useConfigStore()
    isIncognito.value = enabled

    if (enabled) {
      void configStore.setTheme('incognito', triggerEl)
      incognitoConversation.value = {
        id: createId('incog'),
        title: '无痕隐私对话',
        model: configStore.selectedModel,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        isIncognito: true,
        messages: [],
      }
    } else {
      incognitoConversation.value = null
      if (configStore.theme === 'incognito') {
        void configStore.setTheme(configStore.previousThemeBeforeIncognito, triggerEl)
      }
    }
  }

  /**
   * 切换回答版本分支 (PRD 4.3 视差版本翻页数据源)
   */
  function switchMessageVersion(messageId: string, targetVersionIndex: number) {
    const conv = activeConversation.value
    if (!conv) return
    const msg = conv.messages.find((m) => m.id === messageId)
    if (!msg || !msg.versions || msg.versions.length === 0) return

    const boundedIndex = Math.max(
      0,
      Math.min(msg.versions.length - 1, targetVersionIndex),
    )
    const ver = msg.versions[boundedIndex]
    if (!ver) return

    msg.currentVersionIndex = boundedIndex
    msg.content = ver.content
    msg.thinkingContent = ver.thinkingContent ?? null
    msg.thinkingDurationMs = ver.thinkingDurationMs
    msg.agentSteps = ver.agentSteps
    msg.ragCitations = ver.ragCitations
    msg.model = ver.model
    msg.isMock = ver.isMock
    msg.fallbackReason = ver.fallbackReason
    msg.finishReason = ver.finishReason
    msg.usage = ver.usage

    conv.updatedAt = Date.now()
    void persistConversation(conv)
  }

  /**
   * 无损历史重试准备 (PRD 4.3)：
   * 不截断、不删除后续对话；标记原提问气泡偏移状态，定位其对应回答消息以追加新版本
   */
  function prepareLosslessRetry(userMessageId: string): {
    promptText: string
    targetAssistantMessageId: string | null
  } | null {
    const conv = activeConversation.value
    if (!conv) return null

    const idx = conv.messages.findIndex((m) => m.id === userMessageId)
    if (idx < 0) return null

    const userMsg = conv.messages[idx]
    userMsg.isRetrying = true
    retryingMessageId.value = userMessageId

    let targetAssistantId: string | null = null
    for (let i = idx + 1; i < conv.messages.length; i++) {
      if (conv.messages[i].role === 'assistant') {
        targetAssistantId = conv.messages[i].id
        break
      }
    }

    retryTargetAssistantId.value = targetAssistantId
    inputDraft.value = userMsg.content

    return {
      promptText: userMsg.content,
      targetAssistantMessageId: targetAssistantId,
    }
  }

  function clearLosslessRetryState(userMessageId?: string) {
    const conv = activeConversation.value
    if (conv) {
      for (const m of conv.messages) {
        if (!userMessageId || m.id === userMessageId) {
          m.isRetrying = false
        }
      }
    }
    retryingMessageId.value = null
  }

  /**
   * 执行无损重试生成：将新回答写入目标 assistant 消息的 versions 新分支（不删除后续消息）
   */
  async function executeLosslessRetry(
    userMessageId: string,
    overridePrompt?: string,
  ): Promise<void> {
    const conv = activeConversation.value
    if (!conv) return

    const idx = conv.messages.findIndex((m) => m.id === userMessageId)
    if (idx < 0) return

    const userMsg = conv.messages[idx]
    if (overridePrompt !== undefined && overridePrompt.trim()) {
      userMsg.content = overridePrompt.trim()
    }

    let assistantMsg: Message | undefined
    for (let i = idx + 1; i < conv.messages.length; i++) {
      if (conv.messages[i].role === 'assistant') {
        assistantMsg = conv.messages[i]
        break
      }
    }

    // 清理重试状态标记与底部待发送草稿状态，保持原提问气泡正常右对齐定位
    userMsg.isRetrying = false
    retryingMessageId.value = null
    inputDraft.value = ''

    try {
      if (!assistantMsg) {
        await sendMessage(userMsg.content)
        return
      }

      // 确保现有回答已保存在第 1 个版本中
      if (!assistantMsg.versions || assistantMsg.versions.length === 0) {
        assistantMsg.versions = [
          {
            versionId: `${assistantMsg.id}_v1`,
            content: assistantMsg.content,
            thinkingContent: assistantMsg.thinkingContent ?? null,
            thinkingDurationMs: assistantMsg.thinkingDurationMs,
            agentSteps: assistantMsg.agentSteps,
            ragCitations: assistantMsg.ragCitations,
            model: assistantMsg.model,
            isMock: assistantMsg.isMock,
            fallbackReason: assistantMsg.fallbackReason,
            usage: assistantMsg.usage,
            createdAt: assistantMsg.createdAt,
          },
        ]
      }

      const contextSlice = conv.messages.slice(0, idx + 1)
      await streamIntoAssistantMessage(conv, assistantMsg, contextSlice, true)
    } finally {
      userMsg.isRetrying = false
    }
  }

  /**
   * 端侧轻量 RAG 本地文档切片与挂载：380 字符滑动窗口 + 64 字符重叠（原文零上传服务端）
   */
  function attachRagTextDocument(
    name: string,
    text: string,
    size: number,
    mimeType = 'text/plain',
  ): Attachment {
    const existing = ragDocuments.value.find((d) => d.name === name)
    if (existing) {
      removeRagDocument(existing.id)
    }

    const chunks = chunkDocumentText(name, text, 380, 64, 60)
    const attachment: Attachment = {
      id: createId('doc'),
      name,
      size,
      type: mimeType || 'text/plain',
      content: text,
      chunksCount: chunks.length,
    }

    ragDocuments.value.push(attachment)
    activeRagChunks.value.push(...chunks)
    return attachment
  }

  async function addRagDocument(file: File): Promise<Attachment> {
    const text = await file.text()
    return attachRagTextDocument(file.name, text, file.size, file.type || 'text/plain')
  }

  function mountBuiltinWhitepaper(): boolean {
    if (ragDocuments.value.some((d) => d.name === BUILTIN_WHITEPAPER_DOC.name)) {
      return false
    }
    attachRagTextDocument(
      BUILTIN_WHITEPAPER_DOC.name,
      BUILTIN_WHITEPAPER_DOC.content,
      BUILTIN_WHITEPAPER_DOC.content.length,
      'text/markdown',
    )
    return true
  }

  function removeRagDocument(docId: string) {
    const doc = ragDocuments.value.find((d) => d.id === docId)
    ragDocuments.value = ragDocuments.value.filter((d) => d.id !== docId)
    if (doc) {
      activeRagChunks.value = activeRagChunks.value.filter(
        (c) => c.docName !== doc.name,
      )
      if (highlightedRagChunk.value?.docName === doc.name) {
        highlightedRagChunk.value = null
      }
    }
  }

  function clearRagDocuments() {
    ragDocuments.value = []
    activeRagChunks.value = []
    highlightedRagChunk.value = null
  }

  function retrieveTopRagChunks(query: string, topK = 3): RagChunk[] {
    return scoreRagChunks(activeRagChunks.value, query, topK)
  }

  /**
   * 发送新消息并开启 SSE 流式响应
   */
  async function sendMessage(
    rawContent?: string,
    options?: { kind?: 'ask_reply'; continueAssistantId?: string; askKey?: string },
  ): Promise<void> {
    const rawText = (rawContent ?? inputDraft.value).trim()
    const attachedImages =
      options?.kind === 'ask_reply' ? [] : [...pendingImages.value]
    if ((!rawText && attachedImages.length === 0) || isGenerating.value) return
    const text = rawText || '请描述并分析这张图片的内容。'

    const quotaStore = useQuotaStore()
    const configStore = useConfigStore()

    // 若当前已有待执行的无损重试目标，直接走无损重试分支追加
    if (retryingMessageId.value) {
      await executeLosslessRetry(retryingMessageId.value, text)
      return
    }

    // 1. 本地预校验上下文 Token 上限 (413 CONTEXT_TOO_LONG)
    let conv = activeConversation.value
    if (!conv) {
      conv = createNewConversation(false)
    }

    const historyText = conv.messages.map((m) => m.content).join('\n')
    const ragPreviewText =
      activeRagChunks.value.length > 0
        ? retrieveTopRagChunks(text, 3)
            .map((c) => c.content)
            .join('\n')
        : ''
    const currentImagesTokens = attachedImages.reduce(
      (sum, img) => sum + estimateImageTokens(img.detail),
      0,
    )
    const estimatedTotalTokens =
      quotaStore.estimateTokens(
        `${configStore.systemPrompt}\n${ragPreviewText}\n${historyText}\n${text}`,
      ) + currentImagesTokens

    if (
      !quotaStore.unlimited &&
      estimatedTotalTokens > quotaStore.contextTokenLimit
    ) {
      quotaStore.triggerContextTooLong({
        estimatedTokens: estimatedTotalTokens,
        limit: quotaStore.contextTokenLimit,
      })
      return
    }

    // 2. 本地预校验每日调用配额 (429 QUOTA_EXCEEDED)
    if (quotaStore.isQuotaExhausted) {
      quotaStore.triggerQuotaExceeded()
      return
    }

    inputDraft.value = ''
    if (attachedImages.length > 0) {
      pendingImages.value = []
    }

    const now = Date.now()
    const userMsg: Message = {
      id: createId('msg_u'),
      conversationId: conv.id,
      role: 'user',
      kind: options?.kind,
      content: text,
      attachments: [...ragDocuments.value, ...attachedImages],
      createdAt: now,
    }

    if (conv.messages.length === 0 && !conv.isIncognito) {
      conv.title = text.slice(0, 28) + (text.length > 28 ? '...' : '')
    }

    conv.messages.push(userMsg)
    conv.updatedAt = now

    if (options?.continueAssistantId) {
      const targetAssistant = conv.messages.find(
        (m) => m.id === options.continueAssistantId && m.role === 'assistant',
      )
      if (targetAssistant) {
        const beforeContent = targetAssistant.content || ''
        const beforeLen = beforeContent.trim().length
        await streamIntoAssistantMessage(
          conv,
          targetAssistant,
          conv.messages,
          false,
          true,
        )
        const afterContent = targetAssistant.content || ''
        const addedPart = afterContent.slice(beforeContent.length).trim()
        const failedOrDisconnected =
          afterContent.trim().length <= beforeLen ||
          addedPart.length === 0 ||
          addedPart.includes('流式异常') ||
          addedPart.includes('连接中断') ||
          addedPart.includes('STREAM_FAILED')
        if (failedOrDisconnected && options.askKey) {
          // 问答续接中断或未收到有效回复：回滚提交状态，让用户可再次填写或重发
          targetAssistant.content = beforeContent
          const askReplyIdx = conv.messages.findIndex((m) => m.id === userMsg.id)
          if (askReplyIdx >= 0) {
            conv.messages.splice(askReplyIdx, 1)
          }
          clearAskUserSubmitted(options.askKey, true)
          void persistConversation(conv)
        }
        return
      }
    }

    const assistantMsg: Message = {
      id: createId('msg_a'),
      conversationId: conv.id,
      role: 'assistant',
      content: '',
      thinkingContent: configStore.enableThinking ? '' : null,
      thinkingDurationMs: 0,
      isThinking: configStore.enableThinking,
      isStreaming: true,
      versions: [],
      currentVersionIndex: 0,
      agentSteps: [],
      ragCitations: [],
      model: configStore.selectedModel,
      isMock: false,
      createdAt: now + 1,
    }

    conv.messages.push(assistantMsg)
    const reactiveAssistant = conv.messages[conv.messages.length - 1]

    await streamIntoAssistantMessage(
      conv,
      reactiveAssistant,
      conv.messages.slice(0, -1),
      false,
    )
  }

  async function streamIntoAssistantMessage(
    conv: Conversation,
    assistantMsg: Message,
    contextMessages: Message[],
    isNewVersionBranch: boolean,
    appendToExisting: boolean = false,
  ): Promise<void> {
    const configStore = useConfigStore()
    const quotaStore = useQuotaStore()

    isGenerating.value = true
    const controller = new AbortController()
    abortController.value = controller

    const prevContent = assistantMsg.content || ''
    const unclosedFence =
      appendToExisting &&
      ((prevContent.match(/^\s*`{3,}/gm)?.length ?? 0) % 2 === 1)

    assistantMsg.isStreaming = true
    assistantMsg.isThinking = configStore.enableThinking
    assistantMsg.finishReason = undefined
    assistantMsg.content =
      appendToExisting && prevContent
        ? unclosedFence
          ? prevContent
          : `${prevContent.trimEnd()}\n\n`
        : ''
    assistantMsg.thinkingContent = configStore.enableThinking ? '' : null
    assistantMsg.thinkingDurationMs = 0
    assistantMsg.agentSteps = appendToExisting && assistantMsg.agentSteps ? assistantMsg.agentSteps : []
    if (!appendToExisting) {
      assistantMsg.ragCitations = []
    }
    assistantMsg.model = configStore.selectedModel

    const filteredContext = contextMessages.filter((m) => {
      if (m.role !== 'assistant') return true
      if (m.isMock) return false
      const c = m.content || ''
      return (
        !c.startsWith('### 深度认知分析报告') &&
        !c.includes('XCWeb 智能体核心给出如下结构化洞察')
      )
    })

    const latestUserPrompt =
      [...contextMessages].reverse().find((m) => m.role === 'user')?.content || ''
    const matchedRagChunks =
      activeRagChunks.value.length > 0 && latestUserPrompt
        ? retrieveTopRagChunks(latestUserPrompt, 3)
        : []
    if (!appendToExisting || matchedRagChunks.length > 0) {
      assistantMsg.ragCitations = matchedRagChunks
    }

    // 倒序分配 10MB 原始图片预算，确保最新一轮用户上传的图片优先完整发往 DeepSeek Vision API
    let remainingImageBytes = MAX_TOTAL_IMAGES_BYTES
    const mappedContext: ChatCompletionRequest['messages'] = new Array(filteredContext.length)
    for (let i = filteredContext.length - 1; i >= 0; i--) {
      const m = filteredContext[i]
      if (m.role === 'user') {
        const imageAtts = (m.attachments ?? []).filter(
          (att) => att.isImage && isAllowedImageDataUrl(att.dataUrl),
        )
        if (imageAtts.length > 0) {
          const keptImages: Attachment[] = []
          const droppedNames: string[] = []
          for (const img of imageAtts) {
            const bytes = img.size || Math.floor(((img.dataUrl?.length ?? 0) * 3) / 4)
            if (bytes <= remainingImageBytes) {
              keptImages.push(img)
              remainingImageBytes -= bytes
            } else {
              droppedNames.push(img.name)
            }
          }
          const textWithNotes =
            droppedNames.length > 0
              ? `${m.content}\n[历史图片已省略以控制请求体积：${droppedNames.join('、')}]`
              : m.content
          mappedContext[i] = {
            role: m.role,
            content: buildMultimodalContent(textWithNotes, keptImages),
          }
          continue
        }
      }
      mappedContext[i] = {
        role: m.role,
        content: m.content,
      }
    }

    const userPreference = configStore.systemPrompt.trim()
    const requestBody: ChatCompletionRequest = {
      conversationId: conv.id,
      scope: 'chat',
      disabledSkills:
        configStore.disabledSkills.length > 0 ? [...configStore.disabledSkills] : undefined,
      model: configStore.selectedModel,
      messages: [
        ...(userPreference ? [{ role: 'system' as const, content: userPreference }] : []),
        ...mappedContext,
      ],
      ragContext: matchedRagChunks.length > 0 ? matchedRagChunks : undefined,
      enableThinking: configStore.enableThinking,
      enableAgent: configStore.enableAgent,
      enableCardMode: configStore.enableCardMode,
      customTools: configStore.enabledCustomTools.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        paramsHint: t.paramsHint,
      })),
      temperature: 0.7,
    }

    const startTime = performance.now()

    try {
      if (externalStreamExecutor.value) {
        await externalStreamExecutor.value(
          requestBody,
          assistantMsg,
          controller.signal,
        )
      } else {
        await executeStandardSSEOrFallback(
          requestBody,
          assistantMsg,
          controller.signal,
          startTime,
        )
      }

      // 构建新版本记录
      const newVersion: MessageVersion = {
        versionId: `${assistantMsg.id}_v${(assistantMsg.versions?.length ?? 0) + 1}`,
        content: assistantMsg.content,
        thinkingContent: assistantMsg.thinkingContent ?? null,
        thinkingDurationMs: assistantMsg.thinkingDurationMs,
        agentSteps: assistantMsg.agentSteps ? [...assistantMsg.agentSteps] : [],
        ragCitations: assistantMsg.ragCitations ? [...assistantMsg.ragCitations] : [],
        model: assistantMsg.model,
        isMock: assistantMsg.isMock,
        fallbackReason: assistantMsg.fallbackReason,
        finishReason: assistantMsg.finishReason,
        usage: assistantMsg.usage,
        createdAt: Date.now(),
      }

      if (!assistantMsg.versions) {
        assistantMsg.versions = []
      }
      if (isNewVersionBranch || assistantMsg.versions.length === 0) {
        assistantMsg.versions.push(newVersion)
        assistantMsg.currentVersionIndex = assistantMsg.versions.length - 1
      } else {
        assistantMsg.versions[assistantMsg.currentVersionIndex ?? 0] = newVersion
      }

      conv.updatedAt = Date.now()
      await persistConversation(conv)
      await quotaStore.fetchQuotaStatus()
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        assistantMsg.content += '\n\n*[已停止生成]*'
      } else if (!assistantMsg.content) {
        // 若因 429 或 413 被拦截，移除空占位消息
        if (!isNewVersionBranch) {
          conv.messages = conv.messages.filter((m) => m.id !== assistantMsg.id)
        }
      }
    } finally {
      assistantMsg.isStreaming = false
      assistantMsg.isThinking = false
      isGenerating.value = false
      abortController.value = null
    }
  }

  async function executeStandardSSEOrFallback(
    req: ChatCompletionRequest,
    assistantMsg: Message,
    signal: AbortSignal,
    startTime: number,
  ): Promise<void> {
    const quotaStore = useQuotaStore()
    let headers: Record<string, string> = {}
    headers = await buildAuthHeaders({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    })

    let response: Response
    try {
      response = await fetch('/api/chat/completions', {
        method: 'POST',
        headers,
        body: JSON.stringify(req),
        signal,
      })
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err
      // 网络断开或后端未启动：自动触发内置 Mock 流式兜底 (PRD 3.2 & 7)
      await simulateOfflineMockStream(req, assistantMsg, signal, startTime)
      return
    }

    if (!response.ok) {
      // 若是 502 / 503 / 504 网关异常（如后端尚未启动），降级至本地 Mock
      if (response.status >= 500) {
        await simulateOfflineMockStream(req, assistantMsg, signal, startTime)
        return
      }
      await handleHttpErrorResponse(response)
    }

    if (!response.body) {
      await simulateOfflineMockStream(req, assistantMsg, signal, startTime)
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let currentEvent = 'message'

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line) continue

        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          const dataStr = line.slice(5).trim()
          if (!dataStr || dataStr === '[DONE]') continue
          try {
            const parsed = JSON.parse(dataStr) as Record<string, unknown>
            handleParsedSSEEvent(currentEvent, parsed, assistantMsg, startTime)
          } catch {
            // ignore malformed chunk
          }
        }
      }
    }

    quotaStore.recordCallAndTokens(
      assistantMsg.usage?.totalTokens ?? 0,
      Boolean(assistantMsg.isMock),
    )
  }

  function handleParsedSSEEvent(
    eventType: string,
    payload: Record<string, unknown>,
    assistantMsg: Message,
    startTime: number,
  ) {
    if (eventType === 'meta') {
      const meta = payload as unknown as SSEMetaEvent
      assistantMsg.model = meta.model || assistantMsg.model
      assistantMsg.isMock = Boolean(meta.mock)
      assistantMsg.fallbackReason = meta.fallbackReason ?? null
    } else if (eventType === 'agent_step') {
      const step = payload as unknown as AgentStep
      if (!assistantMsg.agentSteps) assistantMsg.agentSteps = []
      const existingIdx = assistantMsg.agentSteps.findIndex(
        (s) => s.stepId === step.stepId,
      )
      if (existingIdx >= 0) {
        assistantMsg.agentSteps[existingIdx] = step
      } else {
        assistantMsg.agentSteps.push(step)
      }
    } else if (eventType === 'thinking') {
      const delta = (payload as unknown as SSEDeltaEvent).delta ?? ''
      assistantMsg.isThinking = true
      assistantMsg.thinkingContent = (assistantMsg.thinkingContent ?? '') + delta
      assistantMsg.thinkingDurationMs = Math.round(performance.now() - startTime)
    } else if (eventType === 'content') {
      const delta = (payload as unknown as SSEDeltaEvent).delta ?? ''
      if (assistantMsg.isThinking) {
        assistantMsg.isThinking = false
        assistantMsg.thinkingDurationMs = Math.round(performance.now() - startTime)
      }
      assistantMsg.content += delta
    } else if (eventType === 'usage') {
      assistantMsg.usage = payload as unknown as SSEUsageEvent
    } else if (eventType === 'error') {
      const err = payload as unknown as SSEErrorEvent
      assistantMsg.content += `\n\n> **流式异常**：${err.message || '流式输出中断'}`
    } else if (eventType === 'done') {
      const _done = payload as unknown as SSEDoneEvent
      assistantMsg.isThinking = false
      assistantMsg.isStreaming = false
      void _done
    }
  }

  async function simulateOfflineMockStream(
    req: ChatCompletionRequest,
    assistantMsg: Message,
    signal: AbortSignal,
    startTime: number,
  ): Promise<void> {
    const quotaStore = useQuotaStore()
    const sleep = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            reject(new DOMException('Aborted', 'AbortError'))
          },
          { once: true },
        )
      })

    assistantMsg.isMock = true
    assistantMsg.fallbackReason = 'OFFLINE_OR_NO_API_KEY'

    const userPrompt =
      extractMessageText(req.messages[req.messages.length - 1]?.content) || '你好'

    if (req.enableAgent) {
      const mockSteps: AgentStep[] = [
        {
          stepId: 'step_plan',
          phase: 'plan',
          title: '任务规划与意图解析',
          toolName: 'planner',
          status: 'completed',
          input: userPrompt,
          output: '拆解为知识检索、指标对比与结构化合成三个阶段',
          durationMs: 92,
        },
        {
          stepId: 'step_tool',
          phase: 'tool',
          title: '白名单工具调用',
          toolName: 'data_analyzer',
          status: 'completed',
          input: `query="${userPrompt.slice(0, 32)}"`,
          output: '返回多维性能基准与架构参数矩阵',
          durationMs: 145,
        },
        {
          stepId: 'step_obs',
          phase: 'observation',
          title: '数据回传与校验',
          toolName: 'validator',
          status: 'completed',
          input: '校验上下文一致性与引用锚点',
          output: '校验通过，置信度 0.96',
          durationMs: 64,
        },
        {
          stepId: 'step_syn',
          phase: 'synthesis',
          title: '总结分析与生成',
          toolName: 'synthesizer',
          status: 'completed',
          input: '聚合推理链与结构化表格',
          output: '开始流式输出最终回答',
          durationMs: 58,
        },
      ]
      for (const step of mockSteps) {
        await sleep(110)
        assistantMsg.agentSteps = [...(assistantMsg.agentSteps ?? []), step]
      }
    }

    if (req.enableThinking) {
      assistantMsg.isThinking = true
      const thoughtChunks = [
        '正在解析用户问题：「',
        userPrompt.slice(0, 36),
        '」...\n',
        '1. 识别核心诉求：结合 XCWeb 科技深邃蓝认知架构给出结构化解答；\n',
        '2. 验证配额、权限边界与状态机规范；\n',
        '3. 组织 Markdown 层次与对比维度，确保结论清晰可操作。',
      ]
      for (const chunk of thoughtChunks) {
        await sleep(80)
        assistantMsg.thinkingContent =
          (assistantMsg.thinkingContent ?? '') + chunk
        assistantMsg.thinkingDurationMs = Math.round(performance.now() - startTime)
      }
      assistantMsg.isThinking = false
    }

    const replyChunks = [
      `针对您的提问 **「${userPrompt.slice(0, 40)}」**，以下是 XCWeb 认知引擎的分析结果：\n\n`,
      `### 核心架构洞察\n`,
      `- **四级角色配额防刷体系**：支持游客（10次/日 · 4K上下文）、普通用户（50次/日 · 16K上下文）、管理员与开发者四级权限管控。\n`,
      `- **全链路流式与平滑降级**：当前处于 **内置 Mock 仿真模式**（\`mock = true\`），无需外网或 API Key 即可完整体验深度思考抽屉、无损历史重试与多版本分支切换。`,
    ]

    for (const chunk of replyChunks) {
      await sleep(70)
      assistantMsg.content += chunk
    }

    assistantMsg.usage = {
      promptTokens: quotaStore.estimateTokens(userPrompt),
      completionTokens: quotaStore.estimateTokens(assistantMsg.content),
      totalTokens:
        quotaStore.estimateTokens(userPrompt) +
        quotaStore.estimateTokens(assistantMsg.content),
      estimated: true,
      mock: true,
    }

    // PRD 2.4: Mock 降级响应不计入 Token 统计，但仍计入调用次数
    quotaStore.recordCallAndTokens(0, true)
  }

  function stopGeneration() {
    if (abortController.value) {
      abortController.value.abort()
      abortController.value = null
    }
    isGenerating.value = false
  }

  async function continueTruncatedMessage(assistantMsgId: string): Promise<void> {
    await sendMessage(
      '请紧接上文被截断处继续输出剩余内容，不要重复已生成部分，如有未闭合代码块请直接补全并闭合。',
      {
        kind: 'ask_reply',
        continueAssistantId: assistantMsgId,
      },
    )
  }

  function registerCustomStreamExecutor(
    executor: (
      req: ChatCompletionRequest,
      assistantMsg: Message,
      signal: AbortSignal,
    ) => Promise<void>,
  ) {
    externalStreamExecutor.value = executor
  }

  return {
    conversations,
    activeConversationId,
    activeConversation,
    currentMessages,
    isIncognito,
    incognitoConversation,
    incognitoNotice,
    isGenerating,
    retryingMessageId,
    retryTargetAssistantId,
    inputDraft,
    ragDocuments,
    pendingImages,
    activeRagChunks,
    highlightedRagChunk,
    submittedAskUserAnswers,
    submittedAskUserDetails,
    askRetryNeededIds,
    dismissedAskUserIds,
    forceOpenAskKey,
    markAskUserSubmitted,
    clearAskUserSubmitted,
    dismissAskUser,
    reopenAskUser,
    clearDismissedAskUsers,
    loadConversations,
    createNewConversation,
    selectConversation,
    deleteConversation,
    persistConversation,
    updateMessageArtifactCode,
    syncConversationsWithCloud,
    toggleIncognito,
    setIncognito,
    switchMessageVersion,
    prepareLosslessRetry,
    clearLosslessRetryState,
    executeLosslessRetry,
    addRagDocument,
    addPendingImageFiles,
    removePendingImage,
    updatePendingImageDetail,
    clearPendingImages,
    mountBuiltinWhitepaper,
    removeRagDocument,
    clearRagDocuments,
    retrieveTopRagChunks,
    sendMessage,
    continueTruncatedMessage,
    stopGeneration,
    registerCustomStreamExecutor,
  }
})
