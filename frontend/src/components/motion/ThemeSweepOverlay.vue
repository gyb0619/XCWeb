<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { useThemeSweep } from '@/composables/useThemeSweep'
import { useConfigStore } from '@/stores/configStore'
import type { ThemeMode } from '@/types/api'

const configStore = useConfigStore()
const {
  isFallbackActive,
  toTheme,
  triggerThemeSweep,
  cancelActiveSweep,
} = useThemeSweep()

const ribbonGradient = computed<string>(() => {
  const accentMap: Record<ThemeMode, string> = {
    dark: 'linear-gradient(90deg, transparent 0%, rgba(59,130,246,0.28) 38%, rgba(6,182,212,0.72) 50%, rgba(59,130,246,0.28) 62%, transparent 100%)',
    light: 'linear-gradient(90deg, transparent 0%, rgba(37,99,235,0.24) 38%, rgba(6,182,212,0.68) 50%, rgba(37,99,235,0.24) 62%, transparent 100%)',
    incognito: 'linear-gradient(90deg, transparent 0%, rgba(99,102,241,0.3) 38%, rgba(6,182,212,0.72) 50%, rgba(99,102,241,0.3) 62%, transparent 100%)',
  }
  return accentMap[toTheme.value]
})

onMounted(() => {
  configStore.registerThemeSweepHandler(async (targetTheme: ThemeMode, commitTheme: () => void) => {
    await triggerThemeSweep(targetTheme, commitTheme)
  })
})

onUnmounted(() => {
  cancelActiveSweep()
})
</script>

<template>
  <div
    v-if="isFallbackActive"
    class="pointer-events-none fixed inset-0 z-40 overflow-hidden"
    aria-hidden="true"
  >
    <!-- 降级环境专用的纯 GPU transform 135° 对角扫光丝带，无重排重绘 -->
    <div
      class="theme-sweep-fallback-ribbon absolute -inset-[80%] w-[260%] h-24 blur-md"
      :style="{ background: ribbonGradient }"
    />
  </div>
</template>
