<script setup lang="ts">
import { computed } from 'vue'
import { Sparkles, CalendarClock, Layers, X, CheckCircle2 } from 'lucide-vue-next'
import { useConfigStore } from '@/stores/configStore'
import { useBackdropClose } from '@/composables/useBackdropClose'

const configStore = useConfigStore()

const usage = computed(() => configStore.proxyUsageInfo)
const hasDailyQuotaStats = computed(() => {
  const u = usage.value
  return Boolean(u?.available && u.dailyTokenLimit && u.dailyTokenLimit > 0)
})

const dailyUsedPercent = computed(() => {
  const u = usage.value
  if (!u?.available || !u.dailyTokenLimit || u.dailyTokenLimit <= 0) return 0
  const used = u.dailyUsedTokens ?? 0
  return Math.min(100, Math.round((used / u.dailyTokenLimit) * 100))
})

function formatTokens(val?: number | null): string {
  if (val == null) return '0'
  return val.toLocaleString('zh-CN')
}

const { onBackdropMouseDown, onBackdropClick } = useBackdropClose(() => {
  configStore.showTrialModelNoticeModal = false
})
</script>

<template>
  <div
    v-if="configStore.showTrialModelNoticeModal"
    class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-md"
    @mousedown="onBackdropMouseDown"
    @click="onBackdropClick"
  >
    <div
      class="relative w-full max-w-lg rounded-2xl glass-modal p-6 border border-primary/40 shadow-cyber-glow space-y-5 animate-slide-up"
    >
      <button
        type="button"
        aria-label="关闭试用模型说明"
        class="absolute top-4 right-4 p-1.5 rounded-lg text-muted hover:text-main hover:bg-elevated transition-colors"
        @click="configStore.dismissTrialModelNotice()"
      >
        <X class="w-4 h-4" />
      </button>

      <!-- 头部标识 -->
      <div class="flex items-center gap-3">
        <div
          class="w-11 h-11 rounded-2xl cyber-btn-primary flex items-center justify-center shadow-cyber-glow shrink-0"
        >
          <Sparkles class="w-5 h-5 text-white" />
        </div>
        <div>
          <span
            class="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded bg-primary/20 text-primary-light border border-primary/30"
          >
            TRIAL MODEL · deepseek-flash
          </span>
          <h3 class="text-base font-bold text-main mt-1">试用模型与深度适配说明</h3>
        </div>
      </div>

      <!-- 1. 试用模型 & 仅日用量说明 -->
      <div class="p-4 rounded-xl bg-elevated/60 border border-subtle space-y-2.5">
        <div class="flex items-center gap-2 text-sm font-semibold text-main">
          <CalendarClock class="w-4 h-4 text-primary-light shrink-0" />
          <span>试用模型 · 仅提供日用量配额</span>
        </div>
        <p class="text-xs text-sub leading-relaxed">
          当前默认使用的 <code class="px-1.5 py-0.5 rounded bg-primary/15 text-primary-light font-mono">deepseek-flash</code> 为<strong class="text-main">试用模型</strong>，<strong class="text-main">只有日用量</strong>（每日固定 Token 配额）。当当日配额耗尽后将触发网关限流保护，并于次日自动恢复。
        </p>

        <div
          v-if="configStore.proxyUsageLoading"
          class="text-[11px] text-muted pt-1"
        >
          正在查询当前设备今日实时用量...
        </div>
        <div
          v-else-if="hasDailyQuotaStats && usage"
          class="pt-1.5 space-y-1.5"
        >
          <div class="flex items-center justify-between text-[11px]">
            <span class="text-sub">
              今日已用：<strong class="text-main font-mono">{{ formatTokens(usage.dailyUsedTokens) }}</strong> / {{ formatTokens(usage.dailyTokenLimit) }} Tokens
            </span>
            <span class="text-primary-light font-mono">
              剩余 {{ formatTokens(usage.remainingDailyTokens) }}
            </span>
          </div>
          <div class="w-full h-1.5 rounded-full bg-subtle/40 overflow-hidden">
            <div
              class="h-full rounded-full bg-primary transition-all duration-300"
              :style="{ width: dailyUsedPercent + '%' }"
            />
          </div>
        </div>
      </div>

      <!-- 2. 深度适配提醒 -->
      <div class="p-4 rounded-xl bg-elevated/60 border border-subtle space-y-2">
        <div class="flex items-center gap-2 text-sm font-semibold text-main">
          <Layers class="w-4 h-4 text-cyber-cyan shrink-0" />
          <span>基于 deepseek-flash 的全链路深度适配提醒</span>
        </div>
        <p class="text-xs text-sub leading-relaxed">
          本项目的核心交互能力（包括<strong class="text-main">深度思考思维链展示</strong>、<strong class="text-main">透明分体式交互卡片（html:card / html:page）</strong>、<strong class="text-main">结构化多步提问（tool:ask_user）</strong>以及<strong class="text-main">代码沙箱与源码提取</strong>）<strong class="text-main">基本上都是基于 deepseek-flash 的回答格式做深度适配的</strong>，建议优先保持使用此模型以获得完整体验。
        </p>
      </div>

      <!-- 确认按钮 -->
      <div class="pt-1">
        <button
          type="button"
          class="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl cyber-btn-primary text-xs font-semibold"
          @click="configStore.dismissTrialModelNotice()"
        >
          <CheckCircle2 class="w-4 h-4" />
          <span>我知道了，开始使用</span>
        </button>
      </div>
    </div>
  </div>
</template>
