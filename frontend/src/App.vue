<script setup lang="ts">
import { defineAsyncComponent, onMounted, ref, watch } from 'vue'
import Sidebar from '@/components/layout/Sidebar.vue'
import TopBar from '@/components/layout/TopBar.vue'
import MessageList from '@/components/chat/MessageList.vue'
import InputArea from '@/components/chat/InputArea.vue'
import QuotaExceededModal from '@/components/modals/QuotaExceededModal.vue'
import AdminModal from '@/components/modals/AdminModal.vue'
import SettingsModal from '@/components/modals/SettingsModal.vue'
import DevConsoleModal from '@/components/modals/DevConsoleModal.vue'
import ModelConfigModal from '@/components/modals/ModelConfigModal.vue'
import CustomToolsModal from '@/components/modals/CustomToolsModal.vue'
import TrialModelNoticeModal from '@/components/modals/TrialModelNoticeModal.vue'
import AuthDialog from '@/components/auth/AuthDialog.vue'
import ThemeSweepOverlay from '@/components/motion/ThemeSweepOverlay.vue'
import { useChatStream } from '@/composables/useChatStream'
import { useAuthStore } from '@/stores/authStore'
import { useConfigStore } from '@/stores/configStore'
import { useChatStore } from '@/stores/chatStore'

const authStore = useAuthStore()
const configStore = useConfigStore()
const chatStore = useChatStore()
const { executeChatStream } = useChatStream()

// 按需异步懒加载 UI Studio 独立工作台，防止浏览器端 Vue SFC 编译器拖累对话页首屏
const UiStudioWorkspace = defineAsyncComponent(
  () => import('@/components/studio/UiStudioWorkspace.vue'),
)
const hasEnteredUiStudio = ref<boolean>(configStore.activeWorkspace === 'ui-studio')

watch(
  () => configStore.activeWorkspace,
  (mode) => {
    if (mode === 'ui-studio') {
      hasEnteredUiStudio.value = true
    }
  },
  { immediate: true },
)

// 注册阶段 3 (@AI-LLM-Engineer) 全链路 SSE 流式解析与断网高仿真降级执行器
chatStore.registerCustomStreamExecutor(executeChatStream)

onMounted(async () => {
  await Promise.all([
    authStore.initAuth(),
    configStore.fetchModels(),
    configStore.fetchCustomTools(),
  ])
  await chatStore.loadConversations()
  if (authStore.isLoggedIn) {
    await Promise.all([
      chatStore.syncConversationsWithCloud(),
      configStore.pullCloudSettings(),
    ])
  }
})
</script>

<template>
  <div
    id="xcweb-app-root"
    class="relative flex h-screen w-screen overflow-hidden bg-page text-main"
  >
    <!-- 阶段 2 (@Motion-FX-Engineer) 135° SVG Polygon 对角线扫屏图层挂载点 -->
    <div id="theme-sweep-overlay-mount" class="pointer-events-none fixed inset-0 z-40">
      <ThemeSweepOverlay />
    </div>

    <!-- 左侧可折叠导航与配额栏（对话态常驻，与 UI 工坊全高左侧栏同坐标无缝衔接） -->
    <Sidebar v-show="configStore.activeWorkspace === 'chat'" />

    <!-- AI 对话主区：v-show 无损保留已挂载 DOM、滚动位置与会话状态 -->
    <div
      v-show="configStore.activeWorkspace === 'chat'"
      class="flex-1 flex flex-col min-w-0 h-full relative"
    >
      <TopBar v-if="configStore.activeWorkspace === 'chat'" />
      <MessageList />
      <InputArea />
    </div>

    <!-- UI Studio 独立全高工作台：自带与对话态同位置的全高左侧栏及统一顶栏，首次切入异步挂载后 v-show 保活 -->
    <UiStudioWorkspace
      v-if="hasEnteredUiStudio"
      v-show="configStore.activeWorkspace === 'ui-studio'"
    />

    <!-- 系统弹窗层 -->
    <QuotaExceededModal />
    <AdminModal />
    <SettingsModal />
    <DevConsoleModal />
    <ModelConfigModal v-if="configStore.showModelConfigModal" />
    <CustomToolsModal />
    <TrialModelNoticeModal />
    <AuthDialog />
  </div>
</template>
