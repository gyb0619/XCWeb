<script setup lang="ts">
import { ref, watch } from 'vue'
import { Settings, X, Cloud, Save, RotateCcw, Sparkles, Plus, Trash2, Layers, Lock, FileCode2 } from 'lucide-vue-next'
import type { SkillDetailResponse } from '@/types/api'
import {
  useConfigStore,
  DEFAULT_DAILY_SUGGESTIONS,
  DEFAULT_USER_PREFERENCE,
  USER_STYLE_PRESETS,
} from '@/stores/configStore'
import { useAuthStore } from '@/stores/authStore'
import { useBackdropClose } from '@/composables/useBackdropClose'

const configStore = useConfigStore()
const authStore = useAuthStore()

const draftPrompt = ref<string>(configStore.systemPrompt)
const draftThinking = ref<boolean>(configStore.enableThinking)
const draftAgent = ref<boolean>(configStore.enableAgent)
const newSuggestionText = ref<string>('')
const suggestionFeedback = ref<string | null>(null)
const saveSuccess = ref<boolean>(false)
const inspectingSkill = ref<SkillDetailResponse | null>(null)
const inspectingSkillLoading = ref<boolean>(false)

async function handleInspectSkill(skillId: string) {
  if (inspectingSkill.value?.id === skillId) {
    inspectingSkill.value = null
    return
  }
  inspectingSkillLoading.value = true
  try {
    inspectingSkill.value = await configStore.fetchSkillDetail(skillId)
  } finally {
    inspectingSkillLoading.value = false
  }
}

watch(
  () => configStore.showSettingsModal,
  (open) => {
    if (open) {
      draftPrompt.value = configStore.systemPrompt
      draftThinking.value = configStore.enableThinking
      draftAgent.value = configStore.enableAgent
      newSuggestionText.value = ''
      suggestionFeedback.value = null
      saveSuccess.value = false
      inspectingSkill.value = null
      void configStore.fetchDailySuggestions()
      void configStore.fetchBuiltInSkills()
    }
  },
)

async function handleAddSuggestion() {
  const text = newSuggestionText.value.trim()
  if (!text) return
  const added = await configStore.addCustomDailySuggestion(text)
  if (added) {
    newSuggestionText.value = ''
    suggestionFeedback.value = '已添加至全局共享轮播文案库（所有用户可见）'
  } else {
    suggestionFeedback.value = '该文案已存在'
  }
  setTimeout(() => {
    suggestionFeedback.value = null
  }, 2000)
}

function handleApplyPreset(presetPrompt: string) {
  const current = draftPrompt.value.trim()
  if (!current) {
    draftPrompt.value = presetPrompt
    return
  }
  if (!current.includes(presetPrompt)) {
    draftPrompt.value = `${current}\n${presetPrompt}`
  }
}

function handleResetPrompt() {
  draftPrompt.value = DEFAULT_USER_PREFERENCE
}

async function handleSave() {
  await configStore.updateSettings({
    systemPrompt: draftPrompt.value.trim(),
    enableThinking: draftThinking.value,
    enableAgent: draftAgent.value,
  })
  saveSuccess.value = true
  setTimeout(() => {
    saveSuccess.value = false
    configStore.showSettingsModal = false
  }, 600)
}

const { onBackdropMouseDown, onBackdropClick } = useBackdropClose(() => {
  configStore.showSettingsModal = false
})
</script>

<template>
  <div
    v-if="configStore.showSettingsModal"
    class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-md"
    @mousedown="onBackdropMouseDown"
    @click="onBackdropClick"
  >
    <div
      class="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-2xl glass-modal p-6 border border-subtle space-y-5 animate-slide-up"
    >
      <!-- 标题栏 -->
      <div class="flex items-center justify-between border-b border-subtle pb-3.5">
        <div class="flex items-center gap-2.5">
          <div
            class="w-8 h-8 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary-light"
          >
            <Settings class="w-4 h-4" />
          </div>
          <div>
            <h3 class="text-sm font-bold text-main">全局个性化设置与云端同步</h3>
            <p class="text-[11px] text-muted">
              配置个性化回复偏好、查看内置 Skills 与多端实时同步
            </p>
          </div>
        </div>
        <button
          type="button"
          class="p-1.5 rounded-lg text-muted hover:text-main hover:bg-elevated"
          @click="configStore.showSettingsModal = false"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- 用户个性化回复偏好（附加指令，不覆盖平台内置 Skills） -->
      <div class="space-y-2">
        <div class="flex items-center justify-between text-xs">
          <label class="font-semibold text-main">个性化回复偏好（附加指令）</label>
          <button
            type="button"
            data-testid="reset-preference-btn"
            class="inline-flex items-center gap-1 text-[11px] text-primary-light hover:underline"
            @click="handleResetPrompt"
          >
            <RotateCcw class="w-3 h-3" />
            <span>恢复默认</span>
          </button>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="preset in USER_STYLE_PRESETS"
            :key="preset.id"
            type="button"
            class="px-2.5 py-1 rounded-lg bg-elevated/70 border border-subtle hover:border-primary/45 text-[11px] text-sub hover:text-main transition-colors"
            @click="handleApplyPreset(preset.prompt)"
          >
            + {{ preset.label }}
          </button>
        </div>
        <textarea
          v-model="draftPrompt"
          data-testid="user-preference-textarea"
          rows="3"
          class="w-full rounded-xl bg-elevated/70 border border-subtle p-3 text-xs text-main placeholder-muted focus:outline-none focus:border-primary/60 leading-relaxed resize-none"
          placeholder="留空即使用平台默认风格。可填写语气、详略程度或领域背景，不会覆盖内置 Skills..."
        />
        <p class="text-[10px] text-muted leading-relaxed">
          平台底座指令与内置 Skills 由服务端独立维护，此处内容会作为附加偏好追加在平台规则之后。
        </p>
      </div>

      <!-- 平台内置 Skills 治理清单（L1 目录 / L2 正文 / L3 参考文档） -->
      <div
        data-testid="builtin-skills-list"
        class="space-y-2 p-3.5 rounded-xl bg-elevated/35 border border-subtle"
      >
        <div class="flex items-center justify-between text-xs">
          <span class="inline-flex items-center gap-1.5 font-semibold text-main">
            <Layers class="w-3.5 h-3.5 text-cyber-cyan" />
            <span>平台内置 Skills（L1/L2/L3 渐进加载）</span>
          </span>
          <span class="text-[10px] text-muted">{{ configStore.builtInSkills.length }} 个模块</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div
            v-for="skill in configStore.builtInSkills"
            :key="skill.id"
            class="p-2.5 rounded-lg bg-card border border-subtle space-y-1.5 transition-opacity"
            :class="configStore.disabledSkills.includes(skill.id) ? 'opacity-60' : ''"
          >
            <div class="flex items-center justify-between gap-1.5">
              <div class="flex items-center gap-1 min-w-0">
                <span class="text-[11px] font-semibold text-main truncate">{{ skill.title }}</span>
                <span class="text-[10px] font-mono text-muted shrink-0">v{{ skill.version }}</span>
              </div>
              <button
                v-if="!skill.locked && !skill.alwaysOn"
                type="button"
                :data-testid="`toggle-skill-${skill.id}`"
                class="w-7 h-4 rounded-full transition-colors relative flex items-center p-0.5 shrink-0"
                :class="!configStore.disabledSkills.includes(skill.id) ? 'bg-primary' : 'bg-elevated border border-subtle'"
                :title="configStore.disabledSkills.includes(skill.id) ? '启用该 Skill' : '停用该 Skill'"
                @click="configStore.toggleSkillEnabled(skill.id)"
              >
                <span
                  class="w-3 h-3 rounded-full bg-white transition-transform"
                  :class="!configStore.disabledSkills.includes(skill.id) ? 'translate-x-3' : 'translate-x-0'"
                />
              </button>
              <span
                v-else
                class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-cyber-cyan/15 text-cyber-cyan text-[10px] shrink-0"
                title="平台底座锁定技能，不可停用"
              >
                <Lock class="w-2.5 h-2.5" />
                <span>锁定</span>
              </span>
            </div>
            <p class="text-[10px] text-muted leading-snug">{{ skill.description }}</p>
            <div class="flex items-center justify-between gap-1 pt-0.5">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-[10px] font-mono text-sub truncate">@{{ skill.id }}</span>
                <span class="px-1 py-0.5 rounded bg-elevated text-[9px] text-muted shrink-0">
                  {{ skill.scope === 'ui_studio' ? 'UI 工坊' : '主对话' }}
                </span>
              </div>
              <button
                type="button"
                :data-testid="`inspect-skill-${skill.id}`"
                class="inline-flex items-center gap-0.5 text-[10px] text-primary-light hover:underline shrink-0"
                @click="handleInspectSkill(skill.id)"
              >
                <FileCode2 class="w-2.5 h-2.5" />
                <span>{{ inspectingSkill?.id === skill.id ? '收起' : '规范' }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- 展开查看指定 Skill 的 L2 正文与 L3 参考文档 -->
        <div
          v-if="inspectingSkillLoading || inspectingSkill"
          data-testid="skill-detail-drawer"
          class="mt-2 p-2.5 rounded-lg bg-card border border-primary/30 space-y-2 text-[10px]"
        >
          <div v-if="inspectingSkillLoading" class="text-muted">正在加载 Skill 规范详情...</div>
          <template v-else-if="inspectingSkill">
            <div class="flex items-center justify-between gap-2 border-b border-subtle pb-1">
              <span class="font-semibold text-main">
                {{ inspectingSkill.title }}（@{{ inspectingSkill.id }} · v{{ inspectingSkill.version }}）
              </span>
              <button
                type="button"
                class="text-muted hover:text-main"
                @click="inspectingSkill = null"
              >
                关闭
              </button>
            </div>
            <div>
              <div class="text-[10px] font-semibold text-cyber-cyan mb-0.5">L2 核心规范（SKILL.md）</div>
              <pre class="whitespace-pre-wrap break-words font-mono text-[10px] text-sub bg-elevated/60 rounded p-2 max-h-32 overflow-y-auto">{{ inspectingSkill.body }}</pre>
            </div>
            <div v-if="inspectingSkill.referenceNames.length > 0" class="space-y-1">
              <div class="text-[10px] font-semibold text-primary-light">
                L3 参考文档（按需加载：{{ inspectingSkill.referenceNames.join('、') }}）
              </div>
              <div
                v-for="(refBody, refName) in inspectingSkill.references"
                :key="refName"
                class="space-y-0.5"
              >
                <div class="font-mono text-muted">{{ refName }}</div>
                <pre class="whitespace-pre-wrap break-words font-mono text-[10px] text-sub bg-elevated/60 rounded p-2 max-h-28 overflow-y-auto">{{ refBody }}</pre>
              </div>
            </div>
          </template>
        </div>
      </div>

      <!-- 推理与 Agent 开关 -->
      <div class="space-y-2.5">
        <label class="flex items-center justify-between p-3 rounded-xl bg-elevated/50 border border-subtle cursor-pointer">
          <div>
            <div class="text-xs font-semibold text-main">默认开启深度思考（Thinking Drawer）</div>
            <div class="text-[11px] text-muted">在回答前展示推理模型的思维链与实时计时</div>
          </div>
          <input
            v-model="draftThinking"
            type="checkbox"
            class="w-4 h-4 accent-blue-600 rounded"
          />
        </label>

        <label class="flex items-center justify-between p-3 rounded-xl bg-elevated/50 border border-subtle cursor-pointer">
          <div>
            <div class="text-xs font-semibold text-main">默认开启 Agent 可视化思考时间轴</div>
            <div class="text-[11px] text-muted">触发白名单工具调用时展示 规划 → 调用 → 回传 → 总结 时间轴</div>
          </div>
          <input
            v-model="draftAgent"
            type="checkbox"
            class="w-4 h-4 accent-blue-600 rounded"
          />
        </label>
      </div>

      <!-- 日常灵感轮播文案管理（保留原有 10 条，支持用户新增） -->
      <div class="space-y-2.5 p-3.5 rounded-xl bg-elevated/40 border border-subtle">
        <div class="flex items-center justify-between text-xs">
          <span class="font-semibold text-main">欢迎页日常灵感轮播文案</span>
          <span class="text-[11px] text-muted">
            内置 {{ DEFAULT_DAILY_SUGGESTIONS.length }} 条保留 · 已新增 {{ configStore.customDailySuggestions.length }} 条
          </span>
        </div>
        <div class="flex items-center gap-2">
          <input
            v-model="newSuggestionText"
            type="text"
            maxlength="80"
            placeholder="输入你想加入随机轮播的日常问题..."
            class="flex-1 px-3 py-2 rounded-xl bg-card border border-subtle text-xs text-main placeholder-muted focus:outline-none focus:border-primary/60"
            @keydown.enter.prevent="handleAddSuggestion"
          />
          <button
            type="button"
            class="inline-flex items-center gap-1 px-3 py-2 rounded-xl cyber-btn-primary text-xs font-medium shrink-0"
            @click="handleAddSuggestion"
          >
            <Plus class="w-3.5 h-3.5" />
            <span>添加</span>
          </button>
        </div>
        <p v-if="suggestionFeedback" class="text-[11px] text-primary-light">
          {{ suggestionFeedback }}
        </p>
        <div
          v-if="configStore.customDailySuggestions.length > 0"
          class="flex flex-wrap gap-1.5 pt-1 max-h-24 overflow-y-auto"
        >
          <span
            v-for="(item, idx) in configStore.customDailySuggestions"
            :key="item"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-card border border-subtle text-[11px] text-sub"
          >
            <span class="truncate max-w-[260px]">{{ item }}</span>
            <button
              type="button"
              class="text-muted hover:text-red-400 transition-colors"
              title="移除此条自定义文案"
              @click="configStore.removeCustomDailySuggestion(idx)"
            >
              <Trash2 class="w-3 h-3" />
            </button>
          </span>
        </div>
      </div>

      <!-- 云端同步状态说明 -->
      <div
        class="p-3 rounded-xl border text-xs flex items-center justify-between gap-2"
        :class="
          authStore.isLoggedIn
            ? 'bg-cyber-cyan/10 border-cyber-cyan/30 text-cyber-cyan'
            : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
        "
      >
        <div class="flex items-center gap-2">
          <Cloud class="w-4 h-4 shrink-0" />
          <span v-if="authStore.isLoggedIn">
            已开启云端双向同步
          </span>
          <span v-else>
            当前为游客模式，设置仅保存在本地浏览器；登录后可开启多端同步
          </span>
        </div>
        <Sparkles class="w-4 h-4 shrink-0 opacity-75" />
      </div>

      <!-- AI 模型与自定义工具快捷通道 -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div class="p-3 rounded-xl bg-card border border-subtle flex items-center justify-between gap-2">
          <div class="space-y-0.5 min-w-0">
            <p class="text-xs font-semibold text-main">AI 模型与密钥</p>
            <p class="text-[11px] text-muted truncate">API Key / Base URL 配置</p>
          </div>
          <button
            type="button"
            class="px-2.5 py-1.5 rounded-lg cyber-btn-primary text-xs font-medium shrink-0"
            @click="
              configStore.showModelConfigModal = true;
              configStore.showSettingsModal = false;
            "
          >
            配置模型
          </button>
        </div>

        <div class="p-3 rounded-xl bg-card border border-subtle flex items-center justify-between gap-2">
          <div class="space-y-0.5 min-w-0">
            <p class="text-xs font-semibold text-main">自定义工具工坊</p>
            <p class="text-[11px] text-muted truncate">已启用 {{ configStore.enabledCustomTools.length }} 个工具</p>
          </div>
          <button
            type="button"
            class="px-2.5 py-1.5 rounded-lg bg-elevated border border-subtle hover:border-primary/50 text-xs font-medium text-main shrink-0"
            @click="
              configStore.showCustomToolsModal = true;
              configStore.showSettingsModal = false;
            "
          >
            编写工具
          </button>
        </div>
      </div>

      <!-- 底部操作栏 -->
      <div class="flex items-center justify-end gap-2.5 pt-2">
        <button
          type="button"
          class="px-4 py-2 rounded-xl bg-elevated text-sub hover:text-main text-xs"
          @click="configStore.showSettingsModal = false"
        >
          取消
        </button>
        <button
          type="button"
          class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl cyber-btn-primary text-xs font-semibold"
          @click="handleSave"
        >
          <Save class="w-3.5 h-3.5" />
          <span>{{ saveSuccess ? '已保存' : '保存设置' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
