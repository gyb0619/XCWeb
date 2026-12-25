<script setup lang="ts">
import { ref } from 'vue'

interface Props {
  /** 渲染场景：overlay 为登录/认证深色浮层；workspace 为主工作区底部 */
  variant?: 'overlay' | 'workspace'
}

withDefaults(defineProps<Props>(), {
  variant: 'workspace',
})

// 若外部公安备案图标在离线/受限网络中加载失败，自动切换为内置单色盾牌 SVG，避免浏览器显示裂图图标
const badgeImgFailed = ref<boolean>(false)

const ICP_RECORD_URL = 'https://beian.miit.gov.cn/'
const ICP_RECORD_TEXT = '豫ICP备2026009387号-1'
const MPS_RECORD_URL = 'https://beian.mps.gov.cn/#/query/webSearch?code=41078102000307'
const MPS_RECORD_TEXT = '豫公网安备41078102000307号'
const MPS_BADGE_ICON_URL = 'https://beian.mps.gov.cn/web/assets/logo01.6189a29f.png'
</script>

<template>
  <footer
    role="contentinfo"
    class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] leading-4 select-none"
    :class="
      variant === 'overlay'
        ? 'text-slate-400/80'
        : 'text-muted'
    "
  >
    <span>&copy; 2026 XCWeb</span>
    <a
      :href="ICP_RECORD_URL"
      target="_blank"
      rel="noopener noreferrer"
      class="transition-colors hover:underline underline-offset-2"
      :class="variant === 'overlay' ? 'hover:text-slate-200' : 'hover:text-main'"
    >
      {{ ICP_RECORD_TEXT }}
    </a>
    <a
      :href="MPS_RECORD_URL"
      target="_blank"
      rel="noopener noreferrer"
      class="inline-flex items-center gap-1 transition-colors hover:underline underline-offset-2"
      :class="variant === 'overlay' ? 'hover:text-slate-200' : 'hover:text-main'"
    >
      <img
        v-if="!badgeImgFailed"
        :src="MPS_BADGE_ICON_URL"
        alt="备案图标"
        class="w-3.5 h-3.5 object-contain shrink-0 opacity-75"
        @error="badgeImgFailed = true"
      />
      <svg
        v-else
        viewBox="0 0 16 16"
        class="w-3.5 h-3.5 shrink-0 opacity-75 fill-current"
        aria-hidden="true"
      >
        <path
          d="M8 1.2 2.5 3.4v4.3c0 3.3 2.3 6.2 5.5 7.1 3.2-.9 5.5-3.8 5.5-7.1V3.4L8 1.2zm0 2.1 3.6 1.4v3c0 2.3-1.5 4.4-3.6 5.2-2.1-.8-3.6-2.9-3.6-5.2v-3L8 3.3z"
        />
      </svg>
      <span>{{ MPS_RECORD_TEXT }}</span>
    </a>
  </footer>
</template>
