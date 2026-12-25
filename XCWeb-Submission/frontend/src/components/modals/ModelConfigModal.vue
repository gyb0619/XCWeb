<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  X,
  Cpu,
  Key,
  Check,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  ShieldCheck,
  Star,
  RefreshCw,
  Eye,
  EyeOff,
  Sparkles,
  Save,
  Plus,
  Trash2,
  RotateCcw,
} from 'lucide-vue-next'
import { useConfigStore } from '@/stores/configStore'
import { useAuthStore } from '@/stores/authStore'
import { useBackdropClose } from '@/composables/useBackdropClose'
import type {
  AdminModelInfo,
  EncryptedEnvKeyItem,
  ImportEnvResponse,
} from '@/types/api'

const configStore = useConfigStore()
const authStore = useAuthStore()

const canImportEnv = computed<boolean>(
  () => authStore.isAdmin || (authStore.isLoggedIn && configStore.allowUserEnvImport),
)

const isLoading = ref<boolean>(false)
const showConsentConfirm = ref<boolean>(false)
const actionError = ref<string | null>(null)
const envFeedback = ref<{
  type: 'success' | 'info' | 'error'
  message: string
} | null>(null)

const isAddingModel = ref<boolean>(false)
const isRestoring = ref<boolean>(false)
const modelToDelete = ref<AdminModelInfo | null>(null)
const isDeleting = ref<boolean>(false)

interface NewModelFormState {
  id: string
  name: string
  provider: string
  baseUrl: string
  apiKey: string
  description: string
  supportsThinking: boolean
  enabled: boolean
  isDefault: boolean
  selectAfterCreate: boolean
  showKeyPlain: boolean
  isSubmitting: boolean
  isTesting: boolean
  testResult: { ok: boolean; message: string } | null
  error: string | null
}

function createEmptyNewModel(): NewModelFormState {
  return {
    id: '',
    name: '',
    provider: 'DeepSeek',
    baseUrl: '',
    apiKey: '',
    description: '',
    supportsThinking: false,
    enabled: true,
    isDefault: false,
    selectAfterCreate: true,
    showKeyPlain: false,
    isSubmitting: false,
    isTesting: false,
    testResult: null,
    error: null,
  }
}

const newModel = ref<NewModelFormState>(createEmptyNewModel())

interface EditFormState {
  name: string
  provider: string
  baseUrl: string
  apiKey: string
  description: string
  supportsThinking: boolean
  enabled: boolean
  isDefault: boolean
  clearApiKey: boolean
  showKeyPlain: boolean
  isSaving: boolean
  isTesting: boolean
  testResult: { ok: boolean; message: string } | null
  saveMessage: string | null
  saveOk: boolean
}

const editDrafts = ref<Record<string, EditFormState>>({})

function toDraft(m: AdminModelInfo): EditFormState {
  return {
    name: m.name || m.upstreamModelId || m.id,
    provider: m.provider || 'Custom',
    baseUrl: m.baseUrl || '',
    apiKey: m.apiKey || '',
    description: m.description || '',
    supportsThinking: Boolean(m.supportsThinking),
    enabled: Boolean(m.enabled),
    isDefault: Boolean(m.isDefault),
    clearApiKey: false,
    showKeyPlain: false,
    isSaving: false,
    isTesting: false,
    testResult: null,
    saveMessage: null,
    saveOk: true,
  }
}

function syncDrafts(models: AdminModelInfo[], overwriteId?: string) {
  for (const m of models) {
    if (!editDrafts.value[m.id] || m.id === overwriteId) {
      editDrafts.value[m.id] = toDraft(m)
    }
  }
}

function isLockedTrialModel(model: AdminModelInfo): boolean {
  return model.id === 'deepseek-flash'
}

function formatUsageTokens(val?: number | null): string {
  return val == null ? '0' : val.toLocaleString('zh-CN')
}

const usagePercent = computed<number>(() => {
  const info = configStore.proxyUsageInfo
  if (!info?.available || !info.dailyTokenLimit || info.dailyTokenLimit <= 0) return 0
  return Math.min(100, Math.round(((info.dailyUsedTokens ?? 0) / info.dailyTokenLimit) * 100))
})

const PROVIDER_DEFAULT_MODELS: Record<string, { id: string; name: string }> = {
  DeepSeek: { id: 'deepseek-chat', name: 'DeepSeek-V3' },
  ZhipuAI: { id: 'glm-4-flash', name: 'GLM-4-Flash' },
  SiliconFlow: { id: 'Qwen/Qwen2.5-7B-Instruct', name: 'Qwen2.5-7B-Instruct' },
  OpenAI: { id: 'gpt-4o-mini', name: 'GPT-4o Mini' },
}

async function loadData() {
  isLoading.value = true
  actionError.value = null
  try {
    await configStore.fetchModels()
    const tasks: Array<Promise<unknown>> = [
      configStore.fetchProxyUsage(),
      configStore.fetchManageableModels().then((list) => syncDrafts(list)),
    ]
    if (canImportEnv.value) {
      tasks.push(configStore.fetchCachedEnvKeys())
    }
    await Promise.all(tasks)
  } finally {
    isLoading.value = false
  }
}

onMounted(() => {
  void loadData()
})

function handleUseModel(model: AdminModelInfo) {
  if (!model.enabled) return
  configStore.selectModel(model.id)
}

function applyEncryptedEnvToNewModel(item: EncryptedEnvKeyItem) {
  newModel.value.apiKey = item.encryptedToken
  if (item.baseUrl) {
    newModel.value.baseUrl = item.baseUrl
  }
  if (item.provider) {
    newModel.value.provider = item.provider
  }
  const preset = PROVIDER_DEFAULT_MODELS[item.provider]
  if (preset) {
    if (!newModel.value.id.trim()) newModel.value.id = preset.id
    if (!newModel.value.name.trim()) newModel.value.name = preset.name
  }
}

function applyEncryptedEnvToDraft(modelId: string, item: EncryptedEnvKeyItem) {
  const draft = editDrafts.value[modelId]
  if (!draft) return
  draft.apiKey = item.encryptedToken
  draft.clearApiKey = false
  if (!draft.baseUrl.trim() && item.baseUrl) {
    draft.baseUrl = item.baseUrl
  }
  draft.saveOk = true
  draft.saveMessage = `已填入 ${item.varName}，点击保存生效`
}

async function handleConfirmImportEnv() {
  showConsentConfirm.value = false
  isLoading.value = true
  envFeedback.value = null
  try {
    const res: ImportEnvResponse = await configStore.importEnvConfig(true)
    if (res.success) {
      const count = (res.encryptedEnvKeys || configStore.encryptedEnvKeys || []).length
      envFeedback.value = {
        type: count > 0 ? 'success' : 'info',
        message: count > 0 ? `已读取 ${count} 个环境变量` : '未检测到可用的 *_API_KEY 变量',
      }
      syncDrafts(configStore.allManageableModels)
    } else {
      envFeedback.value = {
        type: 'error',
        message: res.message || '读取失败',
      }
    }
  } catch (err: unknown) {
    envFeedback.value = {
      type: 'error',
      message: (err as Error)?.message || '读取环境变量异常',
    }
  } finally {
    isLoading.value = false
  }
}

async function handleTestNewModel() {
  newModel.value.isTesting = true
  newModel.value.testResult = null
  try {
    const res = await configStore.testModelConnectivity({
      baseUrl: newModel.value.baseUrl.trim(),
      apiKey: newModel.value.apiKey.trim(),
    })
    newModel.value.testResult = { ok: res.ok, message: res.message }
  } catch (err: unknown) {
    newModel.value.testResult = {
      ok: false,
      message: (err as Error)?.message || '连通性测试失败',
    }
  } finally {
    newModel.value.isTesting = false
  }
}

async function handleTestModel(model: AdminModelInfo) {
  const draft = editDrafts.value[model.id]
  if (!draft) return
  draft.isTesting = true
  draft.testResult = null
  try {
    const res = await configStore.testModelConnectivity({
      modelId: model.id,
      baseUrl: draft.baseUrl.trim(),
      apiKey: draft.clearApiKey ? '' : draft.apiKey.trim(),
    })
    draft.testResult = { ok: res.ok, message: res.message }
  } catch (err: unknown) {
    draft.testResult = {
      ok: false,
      message: (err as Error)?.message || '连通性测试失败',
    }
  } finally {
    draft.isTesting = false
  }
}

async function handleCreateModel() {
  const targetId = newModel.value.id.trim()
  if (!targetId) {
    newModel.value.error = '请填写模型 ID'
    return
  }

  newModel.value.isSubmitting = true
  newModel.value.error = null

  try {
    const added = await configStore.addModel(
      {
        id: targetId,
        name: newModel.value.name.trim() || targetId,
        provider: newModel.value.provider.trim() || 'Custom',
        baseUrl: newModel.value.baseUrl.trim(),
        apiKey: newModel.value.apiKey.trim(),
        description: newModel.value.description.trim(),
        supportsThinking: newModel.value.supportsThinking,
        enabled: newModel.value.enabled,
        isDefault: newModel.value.isDefault,
      },
      { selectAfterCreate: newModel.value.selectAfterCreate },
    )
    if (added) {
      editDrafts.value[added.id] = toDraft(added)
    }
    isAddingModel.value = false
    newModel.value = createEmptyNewModel()
  } catch (err: unknown) {
    newModel.value.error = (err as Error)?.message || '添加失败'
  } finally {
    newModel.value.isSubmitting = false
  }
}

async function handleConfirmDelete() {
  if (!modelToDelete.value) return
  isDeleting.value = true
  actionError.value = null
  const id = modelToDelete.value.id
  try {
    await configStore.deleteModel(id)
    delete editDrafts.value[id]
    modelToDelete.value = null
  } catch (err: unknown) {
    actionError.value = `删除失败：${(err as Error)?.message || '网络异常'}`
    modelToDelete.value = null
  } finally {
    isDeleting.value = false
  }
}

async function handleRestorePresets() {
  if (!confirm('确认恢复内置预设模型？同名配置将被重置为启用状态。')) return
  isRestoring.value = true
  actionError.value = null
  try {
    await configStore.restorePresetModels()
    await loadData()
  } catch (err: unknown) {
    actionError.value = `恢复失败：${(err as Error)?.message || '网络异常'}`
  } finally {
    isRestoring.value = false
  }
}

async function handleSaveModel(model: AdminModelInfo) {
  const draft = editDrafts.value[model.id]
  if (!draft) return

  draft.isSaving = true
  draft.saveMessage = null

  try {
    const updated = await configStore.updateModelConfig({
      id: model.id,
      modelId: model.id,
      name: draft.name,
      provider: draft.provider,
      baseUrl: draft.baseUrl,
      apiKey: draft.clearApiKey ? '' : draft.apiKey,
      clearApiKey: draft.clearApiKey,
      description: draft.description,
      supportsThinking: draft.supportsThinking,
      enabled: draft.enabled,
      isDefault: draft.isDefault,
    })
    // 用后端返回状态覆盖草稿，避免保存 ENC_ENV: 令牌后仍残留在输入框内
    if (updated) {
      editDrafts.value[model.id] = toDraft(updated)
    } else {
      syncDrafts(configStore.allManageableModels, model.id)
    }
    const fresh = editDrafts.value[model.id]
    if (fresh) {
      fresh.saveOk = true
      fresh.saveMessage = '已保存'
      window.setTimeout(() => {
        if (editDrafts.value[model.id]?.saveMessage === '已保存') {
          editDrafts.value[model.id].saveMessage = null
        }
      }, 2200)
    }
  } catch (err: unknown) {
    draft.saveOk = false
    draft.saveMessage = (err as Error)?.message || '保存失败'
  } finally {
    if (editDrafts.value[model.id]) {
      editDrafts.value[model.id].isSaving = false
    }
  }
}

function handleMarkClearKey(modelId: string) {
  const draft = editDrafts.value[modelId]
  if (!draft) return
  draft.apiKey = ''
  draft.clearApiKey = true
  draft.saveOk = true
  draft.saveMessage = '保存后将清空已存 Key'
}

async function handleToggleEnabled(model: AdminModelInfo) {
  const draft = editDrafts.value[model.id]
  if (!draft) return
  draft.enabled = !draft.enabled
  await handleSaveModel(model)
}

async function handleSetDefault(model: AdminModelInfo) {
  const draft = editDrafts.value[model.id]
  if (!draft) return
  draft.isDefault = true
  draft.enabled = true
  for (const [key, d] of Object.entries(editDrafts.value)) {
    if (key !== model.id) d.isDefault = false
  }
  await handleSaveModel(model)
}

const { onBackdropMouseDown, onBackdropClick } = useBackdropClose(() => {
  configStore.showModelConfigModal = false
})
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/75 backdrop-blur-md animate-fade-in"
    @mousedown="onBackdropMouseDown"
    @click="onBackdropClick"
  >
    <div
      class="relative w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl glass-modal border border-subtle shadow-2xl overflow-hidden bg-card/95"
    >
      <!-- 顶栏 -->
      <div
        class="flex items-center justify-between px-6 py-4 border-b border-subtle bg-elevated/40 shrink-0"
      >
        <div class="flex items-center gap-3">
          <div
            class="w-9 h-9 rounded-xl bg-primary/20 border border-primary/40 flex items-center justify-center shadow-cyber-glow"
          >
            <Cpu class="w-4 h-4 text-primary-light" />
          </div>
          <h2 class="text-base font-bold text-main">AI 模型管理</h2>
        </div>

        <button
          type="button"
          class="p-2 rounded-xl glass-panel text-muted hover:text-main hover:bg-elevated transition-colors"
          aria-label="关闭模型管理"
          @click="configStore.showModelConfigModal = false"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- 主体滚动区 -->
      <div class="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
        <!-- 非管理员权限提示（仅出现一次，不再在底部重复） -->
        <div
          v-if="!authStore.isAdmin"
          class="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-center gap-2"
        >
          <AlertCircle class="w-4 h-4 shrink-0 text-amber-400" />
          <span v-if="authStore.isGuest">游客只读；登录后可新增和管理私有模型。</span>
          <span v-else-if="canImportEnv">可管理私有模型并读取系统环境变量；公共模型仅管理员可修改。</span>
          <span v-else>可管理私有模型；公共模型与服务器环境变量仅管理员可用。</span>
        </div>

        <!-- 全局操作错误反馈 -->
        <div
          v-if="actionError"
          class="px-3.5 py-2.5 rounded-xl bg-red-500/10 border border-red-500/35 text-xs text-red-400 flex items-center justify-between gap-2"
        >
          <span>{{ actionError }}</span>
          <button type="button" class="opacity-80 hover:opacity-100" @click="actionError = null">
            <X class="w-3.5 h-3.5" />
          </button>
        </div>

        <!-- 系统环境变量卡片 -->
        <div
          v-if="canImportEnv"
          class="p-4 rounded-2xl bg-gradient-to-r from-primary/10 via-cyber-cyan/10 to-indigo-500/10 border border-primary/30 space-y-3"
        >
          <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div class="space-y-0.5">
              <div class="flex items-center gap-2 text-sm font-semibold text-main">
                <Sparkles class="w-4 h-4 text-cyber-cyan" />
                <span>系统环境变量</span>
              </div>
              <p class="text-xs text-muted">
                读取宿主机 <code class="font-mono text-cyber-cyan">*_API_KEY</code> 变量，AES-GCM 加密暂存后可直接填入模型。
              </p>
            </div>

            <button
              type="button"
              class="cyber-btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 flex items-center gap-1.5 shadow-cyber-glow"
              :disabled="configStore.isImportingEnv || isLoading"
              @click="showConsentConfirm = true"
            >
              <RefreshCw
                class="w-3.5 h-3.5"
                :class="configStore.isImportingEnv ? 'animate-spin' : ''"
              />
              <span>{{ configStore.encryptedEnvKeys.length > 0 ? '重新读取' : '读取环境变量' }}</span>
            </button>
          </div>

          <div
            v-if="showConsentConfirm"
            class="p-3 rounded-xl bg-card border border-amber-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
          >
            <div class="flex items-center gap-2 text-amber-300">
              <ShieldCheck class="w-4 h-4 shrink-0" />
              <span>确认授权读取当前宿主机的 AI API 密钥环境变量？</span>
            </div>
            <div class="flex items-center gap-2 shrink-0 justify-end">
              <button
                type="button"
                class="px-3 py-1 rounded-lg border border-subtle text-sub hover:text-main hover:bg-elevated"
                @click="showConsentConfirm = false"
              >
                取消
              </button>
              <button
                type="button"
                class="cyber-btn-primary px-3 py-1 rounded-lg font-semibold"
                @click="handleConfirmImportEnv"
              >
                确认读取
              </button>
            </div>
          </div>

          <div
            v-if="envFeedback"
            class="px-3 py-2 rounded-xl border text-xs flex items-center gap-2"
            :class="
              envFeedback.type === 'success'
                ? 'bg-cyber-cyan/10 border-cyber-cyan/35 text-cyber-cyan'
                : envFeedback.type === 'error'
                  ? 'bg-red-500/10 border-red-500/35 text-red-400'
                  : 'bg-elevated border-subtle text-sub'
            "
          >
            <CheckCircle2 v-if="envFeedback.type === 'success'" class="w-3.5 h-3.5 shrink-0" />
            <AlertCircle v-else class="w-3.5 h-3.5 shrink-0" />
            <span>{{ envFeedback.message }}</span>
          </div>

          <!-- 常驻展示已缓存的加密环境变量芯片（重开弹窗可见） -->
          <div
            v-if="configStore.encryptedEnvKeys.length > 0"
            class="flex flex-wrap gap-2"
          >
            <div
              v-for="item in configStore.encryptedEnvKeys"
              :key="item.varName"
              class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/45 border border-emerald-500/30 text-[11px] font-mono"
            >
              <Key class="w-3 h-3 text-emerald-400" />
              <span class="text-main font-semibold">{{ item.varName }}</span>
              <span class="text-emerald-400">{{ item.maskedKey }}</span>
            </div>
          </div>
        </div>

        <!-- 模型列表工具栏 -->
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-sm font-bold text-main flex items-center gap-2">
            <span>模型列表</span>
            <span class="text-xs font-mono text-muted">
              ({{ configStore.allManageableModels.length }})
            </span>
          </h3>
          <div class="flex items-center gap-2">
            <button
              v-if="authStore.isAdmin"
              type="button"
              class="px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 border border-cyber-cyan/30 bg-cyber-cyan/10 hover:bg-cyber-cyan/20 text-cyber-cyan transition-colors"
              :disabled="isRestoring"
              @click="handleRestorePresets"
            >
              <RotateCcw class="w-3.5 h-3.5" :class="isRestoring ? 'animate-spin' : ''" />
              <span>恢复预设</span>
            </button>
            <button
              v-if="authStore.isLoggedIn"
              type="button"
              class="cyber-btn-primary px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-cyber-glow"
              @click="isAddingModel = !isAddingModel"
            >
              <Plus class="w-3.5 h-3.5" />
              <span>新增模型</span>
            </button>
            <button
              type="button"
              class="text-xs text-sub hover:text-main flex items-center gap-1 px-2.5 py-1.5 rounded-xl glass-panel"
              @click="loadData"
            >
              <RefreshCw class="w-3 h-3" :class="isLoading ? 'animate-spin' : ''" />
              <span>刷新</span>
            </button>
          </div>
        </div>

        <!-- 新增模型表单 -->
        <div
          v-if="isAddingModel && authStore.isLoggedIn"
          class="p-4 sm:p-5 rounded-2xl bg-card border border-primary/50 shadow-2xl space-y-4 animate-slide-up"
        >
          <div class="flex items-center justify-between pb-2 border-b border-subtle">
            <h4 class="text-xs font-bold text-main flex items-center gap-1.5">
              <Plus class="w-4 h-4 text-primary-light" />
              <span>新增模型</span>
            </h4>
            <button
              type="button"
              class="text-muted hover:text-main"
              @click="isAddingModel = false"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <div
            v-if="newModel.error"
            class="px-3 py-2 rounded-xl bg-red-500/15 border border-red-500/40 text-red-400 text-xs"
          >
            {{ newModel.error }}
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div class="space-y-1">
              <label class="text-sub font-medium">模型 ID *</label>
              <input
                v-model="newModel.id"
                type="text"
                placeholder="deepseek-chat"
                class="w-full px-3 py-2 rounded-xl bg-elevated border border-subtle text-main focus:border-primary/60 focus:outline-none font-mono text-xs"
              />
            </div>
            <div class="space-y-1">
              <label class="text-sub font-medium">显示名称</label>
              <input
                v-model="newModel.name"
                type="text"
                placeholder="DeepSeek-V3"
                class="w-full px-3 py-2 rounded-xl bg-elevated border border-subtle text-main focus:border-primary/60 focus:outline-none"
              />
            </div>
            <div class="space-y-1">
              <label class="text-sub font-medium">服务商</label>
              <input
                v-model="newModel.provider"
                type="text"
                placeholder="DeepSeek / ZhipuAI / SiliconFlow"
                class="w-full px-3 py-2 rounded-xl bg-elevated border border-subtle text-main focus:border-primary/60 focus:outline-none"
              />
            </div>
            <div class="space-y-1">
              <label class="text-sub font-medium">Base URL</label>
              <input
                v-model="newModel.baseUrl"
                type="text"
                placeholder="https://api.deepseek.com/v1"
                class="w-full px-3 py-2 rounded-xl bg-elevated border border-subtle text-main focus:border-primary/60 focus:outline-none font-mono text-xs"
              />
            </div>
            <div class="space-y-1 sm:col-span-2">
              <label class="text-sub font-medium">API Key</label>
              <div class="relative flex items-center">
                <input
                  v-model="newModel.apiKey"
                  :type="newModel.showKeyPlain ? 'text' : 'password'"
                  placeholder="sk-..."
                  class="w-full pl-3 pr-10 py-2 rounded-xl bg-elevated border border-subtle text-main focus:border-primary/60 focus:outline-none font-mono text-xs"
                />
                <button
                  type="button"
                  class="absolute right-2.5 p-1 text-muted hover:text-main"
                  @click="newModel.showKeyPlain = !newModel.showKeyPlain"
                >
                  <EyeOff v-if="newModel.showKeyPlain" class="w-4 h-4" />
                  <Eye v-else class="w-4 h-4" />
                </button>
              </div>
              <div
                v-if="configStore.encryptedEnvKeys.length > 0"
                class="flex flex-wrap items-center gap-1.5 pt-1"
              >
                <button
                  v-for="envItem in configStore.encryptedEnvKeys"
                  :key="envItem.varName"
                  type="button"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 hover:bg-emerald-500/25 transition-colors"
                  @click="applyEncryptedEnvToNewModel(envItem)"
                >
                  <Key class="w-2.5 h-2.5" />
                  <span>{{ envItem.varName }} · {{ envItem.maskedKey }}</span>
                </button>
              </div>
            </div>
            <div class="space-y-1 sm:col-span-2">
              <label class="text-sub font-medium">描述</label>
              <input
                v-model="newModel.description"
                type="text"
                placeholder="可选"
                class="w-full px-3 py-2 rounded-xl bg-elevated border border-subtle text-main focus:border-primary/60 focus:outline-none"
              />
            </div>
            <div class="sm:col-span-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <div class="flex flex-wrap items-center gap-4">
                <label class="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    v-model="newModel.supportsThinking"
                    type="checkbox"
                    class="rounded bg-elevated border-subtle text-primary focus:ring-primary w-4 h-4"
                  />
                  <span>支持深度思考</span>
                </label>
                <label class="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    v-model="newModel.selectAfterCreate"
                    type="checkbox"
                    class="rounded bg-elevated border-subtle text-primary focus:ring-primary w-4 h-4"
                  />
                  <span>添加后立即使用</span>
                </label>
                <label
                  v-if="authStore.isAdmin"
                  class="flex items-center gap-2 cursor-pointer select-none"
                >
                  <input
                    v-model="newModel.isDefault"
                    type="checkbox"
                    class="rounded bg-elevated border-subtle text-primary focus:ring-primary w-4 h-4"
                  />
                  <span>设为全局默认</span>
                </label>
              </div>
              <div class="flex items-center gap-2 flex-wrap justify-end">
                <span
                  v-if="newModel.testResult"
                  class="text-[11px]"
                  :class="newModel.testResult.ok ? 'text-emerald-400' : 'text-red-400'"
                >
                  {{ newModel.testResult.message }}
                </span>
                <button
                  type="button"
                  class="px-3 py-1.5 rounded-xl border border-cyber-cyan/35 bg-cyber-cyan/10 hover:bg-cyber-cyan/20 text-cyber-cyan font-medium flex items-center gap-1"
                  :disabled="newModel.isTesting"
                  @click="handleTestNewModel"
                >
                  <RefreshCw v-if="newModel.isTesting" class="w-3 h-3 animate-spin" />
                  <span>测试连通性</span>
                </button>
                <button
                  type="button"
                  class="px-3 py-1.5 rounded-xl border border-subtle hover:bg-elevated text-sub hover:text-main"
                  @click="isAddingModel = false"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="cyber-btn-primary px-4 py-1.5 rounded-xl font-semibold shadow-cyber-glow flex items-center gap-1.5"
                  :disabled="newModel.isSubmitting"
                  @click="handleCreateModel"
                >
                  <RefreshCw v-if="newModel.isSubmitting" class="w-3.5 h-3.5 animate-spin" />
                  <span>添加</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 删除确认 -->
        <div
          v-if="modelToDelete"
          class="p-4 rounded-2xl bg-card border border-red-500/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
        >
          <div class="flex items-center gap-2 text-red-400">
            <Trash2 class="w-4 h-4 shrink-0" />
            <span>
              确认删除「<strong class="text-main">{{ modelToDelete.name }}</strong>」
              (<code class="font-mono">{{ modelToDelete.upstreamModelId || modelToDelete.id }}</code>)？
            </span>
          </div>
          <div class="flex items-center gap-2 shrink-0 justify-end">
            <button
              type="button"
              class="px-3 py-1.5 rounded-lg border border-subtle text-sub hover:text-main hover:bg-elevated"
              @click="modelToDelete = null"
            >
              取消
            </button>
            <button
              type="button"
              class="px-3.5 py-1.5 rounded-lg font-semibold bg-red-600 hover:bg-red-500 text-white"
              :disabled="isDeleting"
              @click="handleConfirmDelete"
            >
              {{ isDeleting ? '删除中...' : '确认删除' }}
            </button>
          </div>
        </div>

        <!-- 模型卡片列表 -->
        <div class="space-y-3.5">
          <div
            v-for="model in configStore.allManageableModels"
            :key="model.id"
            class="p-4 rounded-2xl glass-panel border transition-all space-y-3.5"
            :class="
              configStore.selectedModel === model.id
                ? 'border-primary/60 bg-primary/5 ring-1 ring-primary/30'
                : 'border-subtle hover:border-primary/35'
            "
          >
            <!-- 卡片头部：名称、状态与切换操作 -->
            <div
              class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 pb-2.5 border-b border-subtle/60"
            >
              <div class="flex items-center gap-2 flex-wrap min-w-0">
                <span class="font-bold text-sm text-main">
                  {{ editDrafts[model.id]?.name || model.name }}
                </span>
                <span
                  v-if="(model.upstreamModelId || model.id) !== (editDrafts[model.id]?.name || model.name)"
                  class="font-mono text-[11px] px-2 py-0.5 rounded bg-elevated text-sub border border-subtle"
                >
                  {{ model.upstreamModelId || model.id }}
                </span>
                <span class="text-[10px] px-2 py-0.5 rounded bg-elevated text-muted font-mono">
                  {{ editDrafts[model.id]?.provider || model.provider }}
                </span>
                <span
                  v-if="model.isPrivate"
                  class="text-[10px] px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                >
                  私有
                </span>
                <span
                  v-if="model.isMock"
                  class="text-[10px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30"
                >
                  Mock
                </span>
                <span
                  v-else-if="!model.hasApiKey && !model.keyConfigured"
                  class="text-[10px] px-2 py-0.5 rounded bg-red-500/15 text-red-400 border border-red-500/30"
                >
                  未配 Key
                </span>
                <span
                  v-if="!model.enabled"
                  class="text-[10px] px-2 py-0.5 rounded bg-elevated text-muted border border-subtle"
                >
                  已停用
                </span>
              </div>

              <div class="flex items-center gap-2 shrink-0 flex-wrap">
                <!-- 一键切换当前使用模型 -->
                <button
                  v-if="model.enabled"
                  type="button"
                  class="px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors"
                  :class="
                    configStore.selectedModel === model.id
                      ? 'bg-primary/25 text-primary-light border border-primary/50 cursor-default'
                      : 'cyber-btn-primary shadow-cyber-glow'
                  "
                  :disabled="configStore.selectedModel === model.id"
                  @click="handleUseModel(model)"
                >
                  <Check v-if="configStore.selectedModel === model.id" class="w-3 h-3" />
                  <span>{{ configStore.selectedModel === model.id ? '使用中' : '使用' }}</span>
                </button>

                <!-- 管理员设为全局默认 -->
                <button
                  v-if="authStore.isAdmin && !model.isPrivate"
                  type="button"
                  class="px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors"
                  :class="
                    editDrafts[model.id]?.isDefault
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'glass-panel text-muted hover:text-main'
                  "
                  @click="handleSetDefault(model)"
                >
                  <Star class="w-3 h-3" :class="editDrafts[model.id]?.isDefault ? 'fill-current' : ''" />
                  <span>{{ editDrafts[model.id]?.isDefault ? '默认' : '设为默认' }}</span>
                </button>

                <!-- 启用/停用 -->
                <button
                  v-if="!isLockedTrialModel(model) && model.canManage"
                  type="button"
                  class="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors"
                  :class="
                    editDrafts[model.id]?.enabled
                      ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/35'
                      : 'bg-elevated text-muted border border-subtle'
                  "
                  @click="handleToggleEnabled(model)"
                >
                  {{ editDrafts[model.id]?.enabled ? '已启用' : '启用' }}
                </button>

                <!-- 删除 -->
                <button
                  v-if="!isLockedTrialModel(model) && model.canManage"
                  type="button"
                  class="p-1.5 rounded-lg text-muted hover:text-red-400 hover:bg-red-500/10 transition-colors"
                  title="删除"
                  @click="modelToDelete = model"
                >
                  <Trash2 class="w-4 h-4" />
                </button>
              </div>
            </div>

            <!-- 锁定试用模型（deepseek-flash）：精简用量与单句适配提示 -->
            <div v-if="isLockedTrialModel(model)" class="space-y-2.5 text-xs">
              <div class="p-3 rounded-xl bg-card/65 border border-subtle space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-medium text-main flex items-center gap-1.5">
                    <CalendarClock class="w-3.5 h-3.5 text-primary-light" />
                    <span>今日用量</span>
                  </span>
                  <button
                    type="button"
                    class="px-2 py-0.5 rounded-lg glass-panel text-[11px] text-sub hover:text-main flex items-center gap-1"
                    :disabled="configStore.proxyUsageLoading"
                    @click="configStore.fetchProxyUsage()"
                  >
                    <RefreshCw
                      class="w-3 h-3"
                      :class="configStore.proxyUsageLoading ? 'animate-spin' : ''"
                    />
                    <span>刷新</span>
                  </button>
                </div>

                <div v-if="configStore.proxyUsageLoading" class="text-[11px] text-muted">
                  查询中...
                </div>
                <template
                  v-else-if="
                    configStore.proxyUsageInfo?.available &&
                    configStore.proxyUsageInfo.dailyTokenLimit &&
                    configStore.proxyUsageInfo.dailyTokenLimit > 0
                  "
                >
                  <div class="flex items-center justify-between text-[11px]">
                    <span class="text-sub font-mono">
                      {{ formatUsageTokens(configStore.proxyUsageInfo.dailyUsedTokens) }} /
                      {{ formatUsageTokens(configStore.proxyUsageInfo.dailyTokenLimit) }} Tokens
                    </span>
                    <span class="text-primary-light font-mono">
                      余 {{ formatUsageTokens(configStore.proxyUsageInfo.remainingDailyTokens) }}
                    </span>
                  </div>
                  <div class="w-full h-1.5 rounded-full bg-subtle/40 overflow-hidden">
                    <div
                      class="h-full rounded-full bg-primary transition-all duration-300"
                      :style="{ width: usagePercent + '%' }"
                    />
                  </div>
                </template>
                <div v-else class="text-[11px] text-muted">
                  网关托管 · 每日固定 Token 配额
                </div>
              </div>

              <div class="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 flex items-center gap-2">
                <AlertTriangle class="w-3.5 h-3.5 shrink-0 text-amber-400" />
                <span>网关托管试用模型（仅限日用量，不支持修改/停用）；核心卡片与交互均基于此模型适配。</span>
              </div>
            </div>

            <!-- 只读公共模型（非管理员） -->
            <div
              v-else-if="!model.canManage"
              class="text-xs text-muted flex flex-wrap items-center justify-between gap-2"
            >
              <span>{{ model.description || '公共模型（仅管理员可修改）' }}</span>
              <span class="text-[11px]">{{ model.supportsThinking ? '支持深度思考' : '标准输出' }}</span>
            </div>

            <!-- 可编辑模型表单 -->
            <div v-else-if="editDrafts[model.id]" class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div class="space-y-1">
                <label class="text-sub font-medium">显示名称</label>
                <input
                  v-model="editDrafts[model.id].name"
                  type="text"
                  class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main focus:border-primary/60 focus:outline-none"
                />
              </div>

              <div class="space-y-1">
                <label class="text-sub font-medium">服务商</label>
                <input
                  v-model="editDrafts[model.id].provider"
                  type="text"
                  class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main focus:border-primary/60 focus:outline-none"
                />
              </div>

              <div class="space-y-1 sm:col-span-2">
                <label class="text-sub font-medium">Base URL</label>
                <input
                  v-model="editDrafts[model.id].baseUrl"
                  type="text"
                  placeholder="https://api.deepseek.com/v1"
                  class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main focus:border-primary/60 focus:outline-none font-mono text-xs"
                />
              </div>

              <div class="space-y-1 sm:col-span-2">
                <label class="text-sub font-medium flex items-center justify-between">
                  <span>API Key</span>
                  <button
                    v-if="model.hasApiKey && !editDrafts[model.id].clearApiKey"
                    type="button"
                    class="text-[11px] text-red-400 hover:underline font-normal"
                    @click="handleMarkClearKey(model.id)"
                  >
                    清空已存 Key
                  </button>
                  <span v-else-if="editDrafts[model.id].clearApiKey" class="text-[11px] text-amber-400 font-normal">
                    保存后清空
                  </span>
                </label>
                <div class="relative flex items-center">
                  <input
                    v-model="editDrafts[model.id].apiKey"
                    :type="editDrafts[model.id].showKeyPlain ? 'text' : 'password'"
                    :placeholder="model.hasApiKey && !editDrafts[model.id].clearApiKey ? '留空或保持掩码则不修改' : 'sk-...'"
                    class="w-full pl-3 pr-10 py-2 rounded-xl bg-card border border-subtle text-main focus:border-primary/60 focus:outline-none font-mono text-xs"
                    @input="editDrafts[model.id].clearApiKey = false"
                  />
                  <button
                    type="button"
                    class="absolute right-2.5 p-1 text-muted hover:text-main transition-colors"
                    @click="editDrafts[model.id].showKeyPlain = !editDrafts[model.id].showKeyPlain"
                  >
                    <EyeOff v-if="editDrafts[model.id].showKeyPlain" class="w-4 h-4" />
                    <Eye v-else class="w-4 h-4" />
                  </button>
                </div>
                <div
                  v-if="configStore.encryptedEnvKeys.length > 0 && !model.isMock"
                  class="flex flex-wrap items-center gap-1.5 pt-1"
                >
                  <button
                    v-for="envItem in configStore.encryptedEnvKeys"
                    :key="envItem.varName"
                    type="button"
                    class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 hover:bg-emerald-500/25 transition-colors"
                    @click="applyEncryptedEnvToDraft(model.id, envItem)"
                  >
                    <Key class="w-2.5 h-2.5" />
                    <span>{{ envItem.varName }} · {{ envItem.maskedKey }}</span>
                  </button>
                </div>
              </div>

              <div class="space-y-1 sm:col-span-2">
                <label class="text-sub font-medium">描述</label>
                <input
                  v-model="editDrafts[model.id].description"
                  type="text"
                  placeholder="可选"
                  class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main focus:border-primary/60 focus:outline-none"
                />
              </div>

              <div class="sm:col-span-2 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pt-1">
                <label class="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    v-model="editDrafts[model.id].supportsThinking"
                    type="checkbox"
                    class="rounded bg-card border-subtle text-primary focus:ring-primary w-4 h-4"
                  />
                  <span class="text-xs text-main">支持深度思考</span>
                </label>

                <div class="flex items-center gap-2 flex-wrap justify-end self-end sm:self-auto">
                  <span
                    v-if="editDrafts[model.id].testResult"
                    class="text-[11px]"
                    :class="editDrafts[model.id].testResult?.ok ? 'text-emerald-400' : 'text-red-400'"
                  >
                    {{ editDrafts[model.id].testResult?.message }}
                  </span>
                  <span
                    v-if="editDrafts[model.id].saveMessage"
                    class="text-xs"
                    :class="editDrafts[model.id].saveOk ? 'text-emerald-400' : 'text-red-400'"
                  >
                    {{ editDrafts[model.id].saveMessage }}
                  </span>
                  <button
                    v-if="!model.isMock"
                    type="button"
                    class="px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1 border border-cyber-cyan/35 bg-cyber-cyan/10 hover:bg-cyber-cyan/20 text-cyber-cyan"
                    :disabled="editDrafts[model.id].isTesting"
                    @click="handleTestModel(model)"
                  >
                    <RefreshCw v-if="editDrafts[model.id].isTesting" class="w-3 h-3 animate-spin" />
                    <span>测试连通性</span>
                  </button>
                  <button
                    type="button"
                    class="cyber-btn-primary px-3.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 shadow-cyber-glow"
                    :disabled="editDrafts[model.id].isSaving"
                    @click="handleSaveModel(model)"
                  >
                    <RefreshCw v-if="editDrafts[model.id].isSaving" class="w-3.5 h-3.5 animate-spin" />
                    <Save v-else class="w-3.5 h-3.5" />
                    <span>保存</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 底部精简状态条 -->
      <div
        class="flex items-center justify-between px-6 py-3 border-t border-subtle bg-elevated/40 text-xs text-muted shrink-0"
      >
        <span>当前使用：<strong class="text-main">{{ configStore.currentModelInfo.name }}</strong></span>
        <button
          type="button"
          class="px-4 py-1.5 rounded-xl glass-panel text-main hover:bg-elevated transition-colors font-medium"
          @click="configStore.showModelConfigModal = false"
        >
          完成
        </button>
      </div>
    </div>
  </div>
</template>
