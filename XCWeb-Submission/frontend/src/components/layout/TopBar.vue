<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import {
  Cpu,
  Sun,
  Moon,
  EyeOff,
  ChevronDown,
  Check,
  Zap,
  Sliders,
} from 'lucide-vue-next'
import { useConfigStore } from '@/stores/configStore'
import { useChatStore } from '@/stores/chatStore'
import { useQuotaStore } from '@/stores/quotaStore'
import { useAuthStore } from '@/stores/authStore'

withDefaults(
  defineProps<{
    studioMode?: boolean
  }>(),
  {
    studioMode: false,
  },
)

const configStore = useConfigStore()
const chatStore = useChatStore()
const quotaStore = useQuotaStore()
const authStore = useAuthStore()

const isModelDropdownOpen = ref<boolean>(false)
const modelDropdownRef = ref<HTMLElement | null>(null)
const themeSweepBtnRef = ref<HTMLElement | null>(null)
const switchNotice = ref<boolean>(false)
let switchNoticeTimer: number | null = null

function handleSelectModel(modelId: string) {
  const changed = configStore.selectedModel !== modelId
  const ok = configStore.selectModel(modelId)
  isModelDropdownOpen.value = false
  if (ok && changed) {
    switchNotice.value = true
    if (switchNoticeTimer !== null) {
      window.clearTimeout(switchNoticeTimer)
    }
    switchNoticeTimer = window.setTimeout(() => {
      switchNotice.value = false
      switchNoticeTimer = null
    }, 1600)
  }
}

function handleToggleTheme() {
  configStore.toggleLightDarkTheme(themeSweepBtnRef.value)
}

function handleOutsideClick(e: MouseEvent) {
  if (
    isModelDropdownOpen.value &&
    modelDropdownRef.value &&
    !modelDropdownRef.value.contains(e.target as Node)
  ) {
    isModelDropdownOpen.value = false
  }
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && isModelDropdownOpen.value) {
    isModelDropdownOpen.value = false
  }
}

onMounted(() => {
  document.addEventListener('click', handleOutsideClick)
  document.addEventListener('keydown', handleKeydown)
})

onUnmounted(() => {
  document.removeEventListener('click', handleOutsideClick)
  document.removeEventListener('keydown', handleKeydown)
  if (switchNoticeTimer !== null) {
    window.clearTimeout(switchNoticeTimer)
  }
})
</script>

<template>
  <header
    class="relative h-14 px-3 sm:px-4 border-b border-subtle bg-card/75 backdrop-blur-md flex items-center justify-between gap-2.5 z-20 shrink-0"
  >
    <!-- 左侧：模型切换下拉选择器 -->
    <div class="flex items-center gap-2 min-w-0 shrink-0">
      <div ref="modelDropdownRef" class="relative flex items-center gap-1.5">
        <button
          type="button"
          class="flex items-center gap-2 px-3 py-1.5 rounded-xl glass-panel hover:border-primary/50 transition-all text-left"
          :class="switchNotice ? 'border-emerald-500/50 bg-emerald-500/10' : ''"
          title="切换当前模型"
          :aria-expanded="isModelDropdownOpen"
          @click="isModelDropdownOpen = !isModelDropdownOpen"
        >
          <Cpu class="w-4 h-4 text-primary-light shrink-0" />
          <span
            class="text-xs font-semibold text-main truncate"
            :class="studioMode ? 'max-w-[92px] xl:max-w-[140px]' : 'max-w-[120px] sm:max-w-[220px]'"
          >
            {{ configStore.currentModelInfo.name }}
          </span>
          <span
            v-if="configStore.currentModelInfo.isPrivate"
            class="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 shrink-0"
          >
            私有
          </span>
          <span
            v-else-if="!configStore.currentModelInfo.isMock && configStore.currentModelInfo.keyConfigured === false"
            class="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0"
          >
            未配 Key
          </span>
          <span
            v-if="switchNotice"
            class="text-[10px] text-emerald-400 font-medium shrink-0"
          >
            已切换
          </span>
          <ChevronDown
            class="w-3.5 h-3.5 text-muted transition-transform shrink-0"
            :class="isModelDropdownOpen ? 'rotate-180' : ''"
          />
        </button>

        <!-- 模型切换下拉面板 -->
        <div
          v-if="isModelDropdownOpen"
          class="absolute left-0 top-12 w-72 sm:w-80 p-2 rounded-2xl glass-modal shadow-2xl border border-subtle space-y-1 z-50 animate-slide-up"
        >
          <div
            class="px-2.5 py-1.5 flex items-center justify-between text-[11px] text-muted border-b border-subtle"
          >
            <span>切换模型</span>
            <span class="font-mono text-cyber-cyan">{{ configStore.enabledModels.length }} 可用</span>
          </div>

          <div class="max-h-72 overflow-y-auto space-y-1">
            <button
              v-for="model in configStore.enabledModels"
              :key="model.id"
              type="button"
              class="w-full flex items-center justify-between gap-2 p-2.5 rounded-xl text-left transition-all"
              :class="
                configStore.selectedModel === model.id
                  ? 'bg-primary/15 border border-primary/40'
                  : 'hover:bg-elevated/70 border border-transparent'
              "
              @click="handleSelectModel(model.id)"
            >
              <div class="space-y-0.5 min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="text-xs font-semibold text-main truncate">{{ model.name }}</span>
                  <span class="text-[10px] px-1.5 py-0.2 rounded bg-elevated text-sub font-mono">
                    {{ model.provider }}
                  </span>
                  <span
                    v-if="model.isPrivate"
                    class="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-300"
                  >
                    私有
                  </span>
                  <span
                    v-else-if="model.isDefault"
                    class="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300"
                  >
                    默认
                  </span>
                  <span
                    v-if="model.supportsThinking"
                    class="text-[10px] px-1.5 py-0.2 rounded bg-cyber-cyan/15 text-cyber-cyan"
                  >
                    思考
                  </span>
                  <span
                    v-if="model.isMock"
                    class="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-400"
                  >
                    Mock
                  </span>
                  <span
                    v-else-if="model.keyConfigured === false"
                    class="text-[10px] px-1.5 py-0.2 rounded bg-red-500/15 text-red-400"
                  >
                    未配 Key
                  </span>
                </div>
                <div
                  v-if="(model.upstreamModelId || model.id) !== model.name"
                  class="text-[10px] font-mono text-muted truncate"
                >
                  {{ model.upstreamModelId || model.id }}
                </div>
              </div>
              <Check
                v-if="configStore.selectedModel === model.id"
                class="w-4 h-4 text-primary-light shrink-0"
              />
            </button>
          </div>

          <div
            v-if="configStore.enabledModels.length <= 1"
            class="px-2.5 py-1 text-[11px] text-muted"
          >
            暂无其他可用模型，可在下方添加。
          </div>

          <!-- 模型管理快捷入口 -->
          <div class="pt-1 border-t border-subtle">
            <button
              type="button"
              class="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs text-cyber-cyan hover:bg-elevated transition-colors font-medium"
              @click="
                configStore.showModelConfigModal = true;
                isModelDropdownOpen = false;
              "
            >
              <span class="flex items-center gap-1.5">
                <Sliders class="w-3.5 h-3.5" />
                <span>管理模型</span>
              </span>
              <span class="text-[10px] text-muted">新增 / 密钥 / 变量</span>
            </button>
          </div>
        </div>
      </div>

      <!-- 无痕状态轻量指示胶囊 -->
      <div
        v-if="chatStore.isIncognito && configStore.activeWorkspace === 'chat'"
        class="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-indigo-300 text-xs"
      >
        <EyeOff class="w-3.5 h-3.5" />
        <span>无痕会话</span>
      </div>
    </div>

    <!-- 中间扩展槽：UI 工坊模式下直接承载画布工具栏，避免双层顶栏堆叠 -->
    <div
      v-if="studioMode"
      class="flex-1 min-w-0 flex items-center justify-start lg:justify-center overflow-x-auto no-scrollbar"
    >
      <slot name="studio-toolbar" />
    </div>

    <!-- 右侧：简洁状态与主题切换 -->
    <div class="flex items-center gap-2 shrink-0">
      <!-- 极简配额胶囊 -->
      <div
        class="items-center gap-1.5 px-2.5 py-1 rounded-full bg-elevated/60 border border-subtle text-xs text-sub"
        :class="studioMode ? 'hidden 2xl:flex' : 'hidden md:flex'"
      >
        <Zap class="w-3.5 h-3.5 text-cyber-cyan" />
        <span class="font-mono text-main font-medium">
          <template v-if="quotaStore.unlimited">无限额</template>
          <template v-else>{{ quotaStore.used }}/{{ quotaStore.limit }} 次</template>
        </span>
      </div>

      <!-- 主题切换按钮 (包含 135° 对角线扫屏动效锚点) -->
      <button
        ref="themeSweepBtnRef"
        type="button"
        id="theme-sweep-trigger"
        data-motion-anchor="theme-sweep-trigger"
        class="p-2 rounded-xl glass-panel text-sub hover:text-main hover:border-primary/50 transition-all"
        :title="`当前主题: ${configStore.theme}（点击触发对角线扫屏切换）`"
        @click="handleToggleTheme"
      >
        <Sun v-if="configStore.theme === 'light'" class="w-4 h-4 text-amber-500" />
        <EyeOff
          v-else-if="configStore.theme === 'incognito'"
          class="w-4 h-4 text-indigo-400"
        />
        <Moon v-else class="w-4 h-4 text-cyber-cyan" />
      </button>

      <!-- 游客登录快捷按钮 -->
      <button
        v-if="authStore.isGuest"
        type="button"
        class="hidden sm:inline-flex px-3 py-1.5 rounded-xl cyber-btn-primary text-xs font-medium"
        @click="authStore.openAuthOverlay('login')"
      >
        登录
      </button>
    </div>
  </header>
</template>
