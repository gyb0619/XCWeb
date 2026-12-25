import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  AdminModelInfo,
  CustomTool,
  EncryptedEnvKeyItem,
  ImportEnvResponse,
  ModelConnectivityTestResult,
  ModelInfo,
  ModelUpdatePayload,
  ModelsListResponse,
  SkillCatalogItem,
  SkillDetailResponse,
  SyncSettingsResponse,
  ThemeMode,
  UserSettings,
} from '@/types/api'
import type { StudioWorkspaceMode } from '@/types/uiStudio'
import { apiRequest } from '@/utils/apiClient'
import { useAuthStore } from '@/stores/authStore'

export interface PendingStudioArtifact {
  code: string
  lang: string
  title: string
  nonce: number
}

let activeHashSyncCallback: ((mode: StudioWorkspaceMode) => void) | null = null
let isHashListenerBound = false

function resolveWorkspaceFromHash(): StudioWorkspaceMode {
  if (typeof window !== 'undefined' && window.location.hash === '#/ui-studio') {
    return 'ui-studio'
  }
  return 'chat'
}

const SETTINGS_STORAGE_KEY = 'xcweb_user_settings_v1'
const CUSTOM_SUGGESTIONS_KEY = 'xcweb_custom_daily_suggestions_v1'
const CUSTOM_TOOLS_KEY = 'xcweb_custom_tools_v1'

export const DEFAULT_DAILY_SUGGESTIONS: string[] = [
  '今天有哪些值得关注的热点新闻？简短总结一下',
  '今天的天气怎么样？出门需要带伞或添衣吗？',
  '推荐几首适合现在听的轻松好听的歌',
  '今天午饭/晚饭不知道吃什么，给我 3 个快手又美味的建议',
  '周末不想宅在家里，有哪些轻松愉快的本地休闲灵感？',
  '最近有哪些口碑不错、适合下班后放松看的电影或剧集？',
  '帮我推荐几个缓解久坐肩颈疲劳的 5 分钟办公室拉伸动作',
  '怎么泡一杯好喝的日常手冲咖啡或花果茶？',
  '睡前总是刷手机睡不着，有哪些立竿见影的助眠小习惯？',
  '推荐几本轻松好读、能让人静下心来的高分书单',
]

const TRIAL_NOTICE_ACK_KEY = 'xcweb_trial_notice_ack_v1'

export interface ProxyUsageInfo {
  available: boolean
  reason?: string
  deviceId?: string
  tokenLimitEnabled?: boolean
  dailyUsedTokens?: number
  dailyTokenLimit?: number
  remainingDailyTokens?: number | null
  minuteUsedTokens?: number
  tokensPerMinuteLimit?: number
  totalTokens?: number
}

const FALLBACK_PRESET_MODELS: ModelInfo[] = [
  {
    id: 'deepseek-flash',
    name: 'DeepSeek',
    provider: 'DeepSeek',
    description: '默认 DeepSeek 试用模型（仅限日用量），本项目核心交互均基于此模型深度适配',
    supportsThinking: true,
    enabled: true,
    isDefault: true,
    isMock: false,
    keyConfigured: true,
  },
]

export const DEFAULT_USER_PREFERENCE = ''

export interface UserStylePreset {
  id: string
  label: string
  prompt: string
}

export const USER_STYLE_PRESETS: UserStylePreset[] = [
  {
    id: 'concise',
    label: '简洁直给',
    prompt: '请直接给出核心结论与可执行的精简步骤，少说客套话，单段尽量不超过 3 行。',
  },
  {
    id: 'teaching',
    label: '详尽教学',
    prompt: '请假设我是初学者，循序渐进解释底层原理，辅以类比和具体示例。',
  },
  {
    id: 'engineering',
    label: '工程实战',
    prompt: '请以资深工程师视角作答，优先给出生产可用的代码、边界条件与风险提示。',
  },
  {
    id: 'gentle',
    label: '温和易懂',
    prompt: '请用温和、通俗易懂的口吻交流，避免生硬堆积专业术语。',
  },
]

const FALLBACK_BUILTIN_SKILLS: SkillCatalogItem[] = [
  {
    id: 'markdown_format',
    title: '结构化排版规范',
    description: '使用层级标题、要点列表、表格与代码块提升可读性',
    scope: 'chat',
    version: '1.0.0',
    locked: true,
    alwaysOn: true,
    requiresCardMode: false,
    triggers: [],
    deepTriggers: [],
    referenceNames: [],
  },
  {
    id: 'code_block_protocol',
    title: '程序代码标注规范',
    description: '显式用 :code 标注可编辑运行代码，非代码文本保持只读',
    scope: 'chat',
    version: '1.0.0',
    locked: true,
    alwaysOn: false,
    requiresCardMode: false,
    triggers: ['@code_block_protocol'],
    deepTriggers: ['@code_block_protocol'],
    referenceNames: ['tags.md'],
  },
  {
    id: 'html_card',
    title: '透明分体式微卡片',
    description: '输出无边框自适应主题的交互式 html:card 微卡片',
    scope: 'chat',
    version: '1.1.0',
    locked: false,
    alwaysOn: false,
    requiresCardMode: true,
    triggers: ['@html_card'],
    deepTriggers: ['@html_card'],
    referenceNames: ['patterns.md'],
  },
  {
    id: 'html_page',
    title: '完整单文件网页',
    description: '仅在明确要求完整网页、后台或仪表盘时输出 html:page',
    scope: 'chat',
    version: '1.1.0',
    locked: false,
    alwaysOn: false,
    requiresCardMode: false,
    triggers: ['@html_page'],
    deepTriggers: ['@html_page'],
    referenceNames: ['layout.md'],
  },
  {
    id: 'ask_user',
    title: '互动提问工具',
    description: '核心条件缺失或 @ask_user 时发起 A/B/C/D 选择提问',
    scope: 'chat',
    version: '1.1.0',
    locked: false,
    alwaysOn: false,
    requiresCardMode: false,
    triggers: ['@ask_user'],
    deepTriggers: ['@ask_user'],
    referenceNames: ['schema.md'],
  },
  {
    id: 'ui_studio_patch',
    title: 'UI 工坊增量补丁协议',
    description: '专供 UI 工坊 Subagent 输出 xc-ui-patch 原子级 UI 改造补丁',
    scope: 'ui_studio',
    version: '1.0.0',
    locked: true,
    alwaysOn: true,
    requiresCardMode: false,
    triggers: ['@ui_studio_patch'],
    deepTriggers: ['@ui_studio_patch'],
    referenceNames: ['operations.md'],
  },
]

function isLegacyDefaultPrompt(promptText?: string): boolean {
  if (!promptText) return false
  return (
    promptText.includes('XCWeb（Xtreme Cognitive Web）智能认知中枢') ||
    promptText.includes('你是一个聪明、自然、简洁的 AI 助手') ||
    promptText.includes('【输出形态自主取舍原则】')
  )
}

export const useConfigStore = defineStore('config', () => {
  const saved = loadLocalSettings()

  const theme = ref<ThemeMode>(saved.theme || 'dark')
  const previousThemeBeforeIncognito = ref<'dark' | 'light'>(
    saved.theme === 'light' ? 'light' : 'dark',
  )
  const models = ref<ModelInfo[]>(FALLBACK_PRESET_MODELS)
  const allExternalKeysMissing = ref<boolean>(false)
  const allowUserEnvImport = ref<boolean>(false)
  const selectedModel = ref<string>(
    saved.defaultModel || 'deepseek-flash',
  )
  // 仅存储用户个性化回复偏好（附加指令）；平台底座与 Skills 由服务端独立维护
  const systemPrompt = ref<string>(
    isLegacyDefaultPrompt(saved.systemPrompt) ? DEFAULT_USER_PREFERENCE : (saved.systemPrompt || DEFAULT_USER_PREFERENCE),
  )
  const enableThinking = ref<boolean>(saved.enableThinking ?? true)
  const enableAgent = ref<boolean>(saved.enableAgent ?? false)
  const enableCardMode = ref<boolean>(saved.enableCardMode ?? true)
  const disabledSkills = ref<string[]>(
    Array.isArray(saved.disabledSkills) ? saved.disabledSkills.filter((s) => typeof s === 'string') : [],
  )
  const settingsUpdatedAt = ref<number>(saved.updatedAt || Date.now())
  const isSyncingSettings = ref<boolean>(false)

  // 系统级弹窗控制状态
  const showSettingsModal = ref<boolean>(false)
  const showAdminModal = ref<boolean>(false)
  const showDevConsoleModal = ref<boolean>(false)
  const showModelConfigModal = ref<boolean>(false)
  const showCustomToolsModal = ref<boolean>(false)
  const showTrialModelNoticeModal = ref<boolean>(false)
  const proxyUsageInfo = ref<ProxyUsageInfo | null>(null)
  const proxyUsageLoading = ref<boolean>(false)
  const isSidebarCollapsed = ref<boolean>(false)

  // 主工作台切换（AI 对话 <-> UI 工坊）与对话产物导入暂存
  const activeWorkspace = ref<StudioWorkspaceMode>(resolveWorkspaceFromHash())
  const pendingStudioArtifact = ref<PendingStudioArtifact | null>(null)

  activeHashSyncCallback = (mode) => {
    activeWorkspace.value = mode
  }
  if (typeof window !== 'undefined' && !isHashListenerBound) {
    isHashListenerBound = true
    window.addEventListener('hashchange', () => {
      activeHashSyncCallback?.(resolveWorkspaceFromHash())
    })
  }

  function setWorkspace(mode: StudioWorkspaceMode) {
    activeWorkspace.value = mode
    if (typeof window === 'undefined') return
    if (mode === 'ui-studio') {
      if (window.location.hash !== '#/ui-studio') {
        window.location.hash = '#/ui-studio'
      }
    } else if (window.location.hash === '#/ui-studio') {
      if (typeof window.history?.replaceState === 'function') {
        window.history.replaceState(
          null,
          '',
          window.location.pathname + window.location.search,
        )
      } else {
        window.location.hash = ''
      }
    }
  }

  function openUiStudioWithArtifact(code: string, lang = 'html', title = '') {
    pendingStudioArtifact.value = {
      code,
      lang: lang || 'html',
      title: title || '',
      nonce: Date.now(),
    }
    setWorkspace('ui-studio')
  }

  function clearPendingStudioArtifact() {
    pendingStudioArtifact.value = null
  }

  const allManageableModels = ref<AdminModelInfo[]>([])
  const encryptedEnvKeys = ref<EncryptedEnvKeyItem[]>([])
  const isImportingEnv = ref<boolean>(false)

  interface SharedSuggestionItem {
    id?: number
    content: string
    createdBy?: string
  }

  function loadCustomDailySuggestions(): SharedSuggestionItem[] {
    try {
      const raw = localStorage.getItem(CUSTOM_SUGGESTIONS_KEY)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      return parsed
        .map((item) =>
          typeof item === 'string'
            ? { content: item.trim() }
            : item && typeof item.content === 'string'
              ? { id: item.id, content: item.content.trim(), createdBy: item.createdBy }
              : null,
        )
        .filter((item): item is SharedSuggestionItem => Boolean(item && item.content))
    } catch {
      return []
    }
  }

  const sharedSuggestionItems = ref<SharedSuggestionItem[]>(loadCustomDailySuggestions())
  const customDailySuggestions = computed<string[]>(() =>
    sharedSuggestionItems.value.map((item) => item.content),
  )
  const allDailySuggestions = computed<string[]>(() => [
    ...DEFAULT_DAILY_SUGGESTIONS,
    ...customDailySuggestions.value,
  ])

  function saveCustomDailySuggestions() {
    try {
      localStorage.setItem(CUSTOM_SUGGESTIONS_KEY, JSON.stringify(sharedSuggestionItems.value))
    } catch {
      // ignore
    }
  }

  async function fetchDailySuggestions(): Promise<void> {
    try {
      const res = await apiRequest<{ suggestions?: SharedSuggestionItem[] }>('/api/suggestions')
      if (res && Array.isArray(res.suggestions)) {
        sharedSuggestionItems.value = res.suggestions
          .filter((item) => item && typeof item.content === 'string' && item.content.trim().length > 0)
          .map((item) => ({
            id: item.id,
            content: item.content.trim(),
            createdBy: item.createdBy,
          }))
        saveCustomDailySuggestions()
      }
    } catch {
      // keep local cache on offline fallback
    }
  }

  async function addCustomDailySuggestion(text: string): Promise<boolean> {
    const trimmed = text.trim()
    if (!trimmed) return false
    if (
      DEFAULT_DAILY_SUGGESTIONS.includes(trimmed) ||
      customDailySuggestions.value.includes(trimmed)
    ) {
      return false
    }
    try {
      const res = await apiRequest<{ suggestions?: SharedSuggestionItem[] }>('/api/suggestions', {
        method: 'POST',
        body: JSON.stringify({ content: trimmed }),
      })
      if (res && Array.isArray(res.suggestions)) {
        sharedSuggestionItems.value = res.suggestions
        saveCustomDailySuggestions()
        return true
      }
    } catch {
      // fallback to local append if server temporarily unreachable
    }
    sharedSuggestionItems.value = [...sharedSuggestionItems.value, { content: trimmed }]
    saveCustomDailySuggestions()
    return true
  }

  async function removeCustomDailySuggestion(index: number): Promise<void> {
    const target = sharedSuggestionItems.value[index]
    if (!target) return
    if (target.id !== undefined) {
      try {
        const res = await apiRequest<{ suggestions?: SharedSuggestionItem[] }>(
          `/api/suggestions/${target.id}`,
          { method: 'DELETE' },
        )
        if (res && Array.isArray(res.suggestions)) {
          sharedSuggestionItems.value = res.suggestions
          saveCustomDailySuggestions()
          return
        }
      } catch {
        // fallback local removal
      }
    }
    sharedSuggestionItems.value = sharedSuggestionItems.value.filter((_, i) => i !== index)
    saveCustomDailySuggestions()
  }

  const builtInSkills = ref<SkillCatalogItem[]>(FALLBACK_BUILTIN_SKILLS)

  async function fetchBuiltInSkills(): Promise<void> {
    try {
      const res = await apiRequest<{ skills?: SkillCatalogItem[] }>('/api/skills')
      if (res && Array.isArray(res.skills) && res.skills.length > 0) {
        builtInSkills.value = res.skills
      }
    } catch {
      // keep built-in fallback catalog
    }
  }

  async function fetchSkillDetail(skillId: string): Promise<SkillDetailResponse | null> {
    try {
      const res = await apiRequest<SkillDetailResponse>(`/api/skills/${encodeURIComponent(skillId)}`)
      return res && res.id ? res : null
    } catch {
      return null
    }
  }

  async function toggleSkillEnabled(skillId: string): Promise<void> {
    const target = builtInSkills.value.find((s) => s.id === skillId)
    if (!target || target.locked || target.alwaysOn) return
    const next = new Set(disabledSkills.value)
    if (next.has(skillId)) {
      next.delete(skillId)
    } else {
      next.add(skillId)
    }
    disabledSkills.value = Array.from(next)
    settingsUpdatedAt.value = Date.now()
    saveLocalSettings()
    await pushCloudSettings()
  }

  function loadLocalCustomTools(): CustomTool[] {
    try {
      const raw = localStorage.getItem(CUSTOM_TOOLS_KEY)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as CustomTool[]) : []
    } catch {
      return []
    }
  }

  const customTools = ref<CustomTool[]>(loadLocalCustomTools())
  const enabledCustomTools = computed<CustomTool[]>(() =>
    customTools.value.filter((t) => t.enabled),
  )

  function saveLocalCustomTools() {
    try {
      localStorage.setItem(CUSTOM_TOOLS_KEY, JSON.stringify(customTools.value))
    } catch {
      // ignore
    }
  }

  async function fetchCustomTools(): Promise<void> {
    try {
      const res = await apiRequest<{ tools?: CustomTool[] }>('/api/tools')
      if (res && Array.isArray(res.tools)) {
        customTools.value = res.tools
        saveLocalCustomTools()
      }
    } catch {
      // keep local fallback
    }
  }

  async function saveCustomTool(tool: Partial<CustomTool>): Promise<void> {
    const res = await apiRequest<{ tools?: CustomTool[] }>('/api/tools', {
      method: 'POST',
      body: JSON.stringify(tool),
    })
    if (res && Array.isArray(res.tools)) {
      customTools.value = res.tools
      saveLocalCustomTools()
    }
  }

  async function deleteCustomTool(id: string): Promise<void> {
    const res = await apiRequest<{ tools?: CustomTool[] }>(`/api/tools/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
    if (res && Array.isArray(res.tools)) {
      customTools.value = res.tools
      saveLocalCustomTools()
    }
  }

  // 预留给阶段 2 (@Motion-FX-Engineer) 对角线扫屏动效钩子
  const customThemeSweepHandler = ref<
    ((targetTheme: ThemeMode, commitTheme: () => void, triggerEl?: HTMLElement | null) => Promise<void> | void) | null
  >(null)

  function loadLocalSettings(): Partial<UserSettings> {
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
      if (!raw) return {}
      const parsed = JSON.parse(raw) as Partial<UserSettings>
      if (isLegacyDefaultPrompt(parsed.systemPrompt)) {
        parsed.systemPrompt = DEFAULT_USER_PREFERENCE
      }
      return parsed
    } catch {
      return {}
    }
  }

  function saveLocalSettings() {
    try {
      const payload: UserSettings = {
        systemPrompt: systemPrompt.value,
        theme: theme.value,
        defaultModel: selectedModel.value,
        enableThinking: enableThinking.value,
        enableAgent: enableAgent.value,
        enableCardMode: enableCardMode.value,
        disabledSkills: disabledSkills.value,
        updatedAt: settingsUpdatedAt.value,
      }
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // ignore
    }
  }

  function applyDomTheme(target: ThemeMode) {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', target)
    }
  }

  // 初始化时立即应用主题属性
  applyDomTheme(theme.value)

  const enabledModels = computed<ModelInfo[]>(() => {
    const active = models.value.filter((m) => m.enabled)
    return active.length > 0 ? active : FALLBACK_PRESET_MODELS
  })

  const currentModelInfo = computed<ModelInfo>(() => {
    return (
      enabledModels.value.find((m) => m.id === selectedModel.value) ||
      enabledModels.value.find((m) => m.isDefault) ||
      enabledModels.value[0] ||
      FALLBACK_PRESET_MODELS[0]
    )
  })

  // 将模型存储 ID（含私有 u<userId>__ 前缀）映射为友好显示名
  function resolveModelDisplayName(modelId?: string): string {
    const raw = (modelId || selectedModel.value || '').trim()
    if (!raw) return currentModelInfo.value.name
    const matched =
      models.value.find((m) => m.id === raw) ||
      allManageableModels.value.find((m) => m.id === raw)
    if (matched) return matched.name || matched.upstreamModelId || raw
    return raw.replace(/^u\d+__/, '')
  }

  async function setTheme(
    nextTheme: ThemeMode,
    triggerEl?: HTMLElement | null,
  ): Promise<void> {
    let committed = false
    const commitTheme = () => {
      if (committed) return
      committed = true
      if (nextTheme !== 'incognito') {
        previousThemeBeforeIncognito.value = nextTheme
      }
      theme.value = nextTheme
      applyDomTheme(nextTheme)
      settingsUpdatedAt.value = Date.now()
      saveLocalSettings()
    }

    if (customThemeSweepHandler.value && nextTheme !== theme.value) {
      await customThemeSweepHandler.value(nextTheme, commitTheme, triggerEl)
    }
    commitTheme()
  }

  function toggleLightDarkTheme(triggerEl?: HTMLElement | null) {
    if (theme.value === 'incognito') {
      // 无痕模式下保持 incognito 视觉，或者切换回明暗
      const next: ThemeMode =
        previousThemeBeforeIncognito.value === 'dark' ? 'light' : 'dark'
      previousThemeBeforeIncognito.value = next
      void setTheme(next, triggerEl)
      return
    }
    const next: ThemeMode = theme.value === 'dark' ? 'light' : 'dark'
    void setTheme(next, triggerEl)
  }

  function registerThemeSweepHandler(
    handler: (
      targetTheme: ThemeMode,
      commitTheme: () => void,
      triggerEl?: HTMLElement | null,
    ) => Promise<void> | void,
  ) {
    customThemeSweepHandler.value = handler
  }

  async function fetchProxyUsage(): Promise<void> {
    proxyUsageLoading.value = true
    try {
      const res = await apiRequest<ProxyUsageInfo>('/api/models/proxy-usage')
      proxyUsageInfo.value = res
    } catch {
      proxyUsageInfo.value = { available: false, reason: 'unreachable' }
    } finally {
      proxyUsageLoading.value = false
    }
  }

  function openTrialModelNoticeIfNeeded(force = false) {
    if (selectedModel.value !== 'deepseek-flash') return
    if (!force) {
      try {
        if (sessionStorage.getItem(TRIAL_NOTICE_ACK_KEY) === '1') {
          return
        }
      } catch {
        // ignore storage access issues
      }
    }
    showTrialModelNoticeModal.value = true
    void fetchProxyUsage()
  }

  function dismissTrialModelNotice() {
    showTrialModelNoticeModal.value = false
    try {
      sessionStorage.setItem(TRIAL_NOTICE_ACK_KEY, '1')
    } catch {
      // ignore storage access issues
    }
  }

  async function fetchModels(): Promise<ModelInfo[]> {
    try {
      const res = await apiRequest<ModelsListResponse>('/api/models')
      if (Array.isArray(res.models) && res.models.length > 0) {
        models.value = res.models
        allExternalKeysMissing.value = Boolean(res.allExternalKeysMissing)
        allowUserEnvImport.value = Boolean(res.allowUserEnvImport)
        const currentModel = res.models.find(
          (m) => m.id === selectedModel.value && m.enabled,
        )
        // 仅在当前选中模型不存在或已停用时回退，保留用户显式选择（避免未填 Key 时被静默切回）
        if (!currentModel) {
          const preferred =
            res.models.find(
              (m) => m.id === res.defaultModel && m.enabled && m.keyConfigured,
            ) ||
            res.models.find((m) => m.enabled && !m.isMock && m.keyConfigured) ||
            res.models.find((m) => m.id === res.defaultModel && m.enabled) ||
            res.models.find((m) => m.isDefault && m.enabled) ||
            res.models.find((m) => m.enabled) ||
            res.models[0]
          if (preferred) {
            selectedModel.value = preferred.id
            saveLocalSettings()
          }
        }
      }
      openTrialModelNoticeIfNeeded()
      return models.value
    } catch {
      models.value = FALLBACK_PRESET_MODELS
      allExternalKeysMissing.value = true
      openTrialModelNoticeIfNeeded()
      return models.value
    }
  }

  function selectModel(modelId: string): boolean {
    const target = enabledModels.value.find(
      (m) => m.id === modelId || (m.upstreamModelId && m.upstreamModelId === modelId),
    )
    if (!target) return false
    selectedModel.value = target.id
    if (target.supportsThinking) {
      enableThinking.value = true
    }
    settingsUpdatedAt.value = Date.now()
    saveLocalSettings()
    void pushCloudSettings()
    if (target.id === 'deepseek-flash') {
      openTrialModelNoticeIfNeeded()
    }
    return true
  }

  async function updateSettings(partial: Partial<UserSettings>): Promise<void> {
    if (partial.systemPrompt !== undefined) {
      systemPrompt.value = partial.systemPrompt
    }
    if (partial.theme !== undefined) {
      await setTheme(partial.theme)
    }
    if (partial.defaultModel !== undefined) {
      selectedModel.value = partial.defaultModel
    }
    if (partial.enableThinking !== undefined) {
      enableThinking.value = partial.enableThinking
    }
    if (partial.enableAgent !== undefined) {
      enableAgent.value = partial.enableAgent
    }
    if (partial.enableCardMode !== undefined) {
      enableCardMode.value = partial.enableCardMode
    }
    if (partial.disabledSkills !== undefined) {
      disabledSkills.value = Array.isArray(partial.disabledSkills) ? [...partial.disabledSkills] : []
    }
    settingsUpdatedAt.value = Date.now()
    saveLocalSettings()
    await pushCloudSettings()
  }

  async function pullCloudSettings(): Promise<void> {
    const authStore = useAuthStore()
    if (authStore.isGuest || !authStore.token) return

    isSyncingSettings.value = true
    try {
      const res = await apiRequest<SyncSettingsResponse>('/api/sync/settings')
      if (res && res.settingsJson) {
        const parsed = JSON.parse(res.settingsJson) as Partial<UserSettings>
        if (!res.updatedAt || res.updatedAt >= settingsUpdatedAt.value) {
          if (parsed.systemPrompt !== undefined) {
            systemPrompt.value = isLegacyDefaultPrompt(parsed.systemPrompt)
              ? DEFAULT_USER_PREFERENCE
              : parsed.systemPrompt
          }
          if (parsed.defaultModel !== undefined) selectedModel.value = parsed.defaultModel
          if (parsed.enableThinking !== undefined)
            enableThinking.value = parsed.enableThinking
          if (parsed.enableAgent !== undefined) enableAgent.value = parsed.enableAgent
          if (parsed.enableCardMode !== undefined) enableCardMode.value = parsed.enableCardMode
          if (Array.isArray(parsed.disabledSkills)) {
            disabledSkills.value = parsed.disabledSkills.filter((s) => typeof s === 'string')
          }
          if (parsed.theme && parsed.theme !== 'incognito') {
            theme.value = parsed.theme
            applyDomTheme(parsed.theme)
          }
          settingsUpdatedAt.value = res.updatedAt || Date.now()
          saveLocalSettings()
        }
      }
    } catch {
      // ignore offline or unconfigured sync endpoint
    } finally {
      isSyncingSettings.value = false
    }
  }

  async function pushCloudSettings(): Promise<void> {
    const authStore = useAuthStore()
    if (authStore.isGuest || !authStore.token) return

    isSyncingSettings.value = true
    try {
      const settingsPayload: UserSettings = {
        systemPrompt: systemPrompt.value,
        theme: theme.value === 'incognito' ? previousThemeBeforeIncognito.value : theme.value,
        defaultModel: selectedModel.value,
        enableThinking: enableThinking.value,
        enableAgent: enableAgent.value,
        enableCardMode: enableCardMode.value,
        disabledSkills: disabledSkills.value,
        updatedAt: settingsUpdatedAt.value,
      }
      await apiRequest<{ status?: string }>('/api/sync/settings', {
        method: 'PUT',
        body: JSON.stringify({
          settingsJson: JSON.stringify(settingsPayload),
          updatedAt: settingsUpdatedAt.value,
        }),
      })
    } catch {
      // ignore offline error
    } finally {
      isSyncingSettings.value = false
    }
  }

  async function fetchManageableModels(): Promise<AdminModelInfo[]> {
    const authStore = useAuthStore()
    // 游客不向 /api/models/manage 发起无权探测请求，正式用户可获取公共只读与本人私有模型
    if (!authStore.isLoggedIn) {
      allManageableModels.value = models.value.map((m) => ({
        ...m,
        keyConfigured: Boolean(m.keyConfigured ?? m.isMock),
      }))
      return allManageableModels.value
    }
    try {
      const res = await apiRequest<{ models?: AdminModelInfo[] } | AdminModelInfo[]>('/api/models/manage')
      const list = Array.isArray(res) ? res : (res.models ?? [])
      allManageableModels.value = list
      return list
    } catch {
      allManageableModels.value = models.value.map((m) => ({
        ...m,
        keyConfigured: Boolean(m.keyConfigured ?? m.isMock),
      }))
      return allManageableModels.value
    }
  }

  async function addModel(
    payload: ModelUpdatePayload,
    options?: { selectAfterCreate?: boolean },
  ): Promise<AdminModelInfo | null> {
    const added = await apiRequest<AdminModelInfo>('/api/models', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    const targetId = added?.id || payload.id || payload.modelId
    const isEnabled = added?.enabled ?? (payload.enabled !== false)
    if (targetId && isEnabled && (payload.isDefault || options?.selectAfterCreate)) {
      selectedModel.value = targetId
      settingsUpdatedAt.value = Date.now()
      saveLocalSettings()
      void pushCloudSettings()
    }
    await fetchModels()
    await fetchManageableModels()
    return added
  }

  async function updateModelConfig(payload: ModelUpdatePayload): Promise<AdminModelInfo | null> {
    const updated = await apiRequest<AdminModelInfo>('/api/models', {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
    const targetId = updated?.id || payload.id || payload.modelId
    // 仅在显式设为默认模型时同步选中态；编辑备用模型不再抢切当前对话模型
    if (targetId && payload.isDefault && (updated?.enabled ?? (payload.enabled !== false))) {
      selectedModel.value = targetId
      settingsUpdatedAt.value = Date.now()
      saveLocalSettings()
      void pushCloudSettings()
    }
    await fetchModels()
    await fetchManageableModels()
    return updated
  }

  async function deleteModel(modelId: string): Promise<boolean> {
    await apiRequest<{ success?: boolean }>(
      `/api/models?id=${encodeURIComponent(modelId)}`,
      {
        method: 'DELETE',
        body: JSON.stringify({ id: modelId }),
      },
    )
    if (selectedModel.value === modelId) {
      selectedModel.value = ''
    }
    await fetchModels()
    await fetchManageableModels()
    return true
  }

  async function restorePresetModels(): Promise<AdminModelInfo[]> {
    try {
      await apiRequest('/api/models/restore-presets', { method: 'POST' })
      await fetchModels()
      return await fetchManageableModels()
    } catch (e) {
      throw e
    }
  }

  async function fetchCachedEnvKeys(): Promise<EncryptedEnvKeyItem[]> {
    const authStore = useAuthStore()
    if (!authStore.isAdmin && !(authStore.isLoggedIn && allowUserEnvImport.value)) {
      return encryptedEnvKeys.value
    }
    try {
      const res = await apiRequest<{
        authorized?: boolean
        encryptedEnvKeys?: EncryptedEnvKeyItem[]
      }>('/api/models/env-keys')
      if (Array.isArray(res?.encryptedEnvKeys)) {
        encryptedEnvKeys.value = res.encryptedEnvKeys
      }
      return encryptedEnvKeys.value
    } catch {
      return encryptedEnvKeys.value
    }
  }

  async function testModelConnectivity(payload: {
    modelId?: string
    baseUrl?: string
    apiKey?: string
  }): Promise<ModelConnectivityTestResult> {
    return await apiRequest<ModelConnectivityTestResult>('/api/models/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  }

  async function importEnvConfig(consent: boolean): Promise<ImportEnvResponse> {
    isImportingEnv.value = true
    try {
      const res = await apiRequest<ImportEnvResponse>('/api/models/import-env', {
        method: 'POST',
        body: JSON.stringify({ consent }),
      })
      if (res && Array.isArray(res.models)) {
        allManageableModels.value = res.models
      }
      if (res && Array.isArray(res.encryptedEnvKeys)) {
        encryptedEnvKeys.value = res.encryptedEnvKeys
      }
      await fetchModels()
      return res
    } finally {
      isImportingEnv.value = false
    }
  }

  return {
    theme,
    previousThemeBeforeIncognito,
    models,
    enabledModels,
    currentModelInfo,
    resolveModelDisplayName,
    allExternalKeysMissing,
    allowUserEnvImport,
    selectedModel,
    systemPrompt,
    enableThinking,
    enableAgent,
    enableCardMode,
    disabledSkills,
    settingsUpdatedAt,
    isSyncingSettings,
    showSettingsModal,
    showAdminModal,
    showDevConsoleModal,
    showModelConfigModal,
    showCustomToolsModal,
    showTrialModelNoticeModal,
    proxyUsageInfo,
    proxyUsageLoading,
    isSidebarCollapsed,
    activeWorkspace,
    pendingStudioArtifact,
    setWorkspace,
    openUiStudioWithArtifact,
    clearPendingStudioArtifact,
    allManageableModels,
    encryptedEnvKeys,
    isImportingEnv,
    customDailySuggestions,
    allDailySuggestions,
    fetchDailySuggestions,
    addCustomDailySuggestion,
    removeCustomDailySuggestion,
    customTools,
    enabledCustomTools,
    builtInSkills,
    fetchBuiltInSkills,
    fetchSkillDetail,
    toggleSkillEnabled,
    fetchCustomTools,
    saveCustomTool,
    deleteCustomTool,
    setTheme,
    toggleLightDarkTheme,
    registerThemeSweepHandler,
    fetchModels,
    fetchManageableModels,
    fetchCachedEnvKeys,
    addModel,
    updateModelConfig,
    deleteModel,
    restorePresetModels,
    testModelConnectivity,
    importEnvConfig,
    selectModel,
    fetchProxyUsage,
    openTrialModelNoticeIfNeeded,
    dismissTrialModelNotice,
    updateSettings,
    pullCloudSettings,
    pushCloudSettings,
  }
})
