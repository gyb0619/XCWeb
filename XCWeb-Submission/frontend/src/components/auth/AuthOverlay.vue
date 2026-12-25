<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { X, LogIn, UserPlus, User, Eye, EyeOff } from 'lucide-vue-next'
import NeuralCanvas from '@/components/auth/NeuralCanvas.vue'
import { useAuthStore } from '@/stores/authStore'
import { ApiHttpError } from '@/utils/apiClient'
import { getBrowserFingerprint } from '@/utils/fingerprint'
import type { UserRole } from '@/types/api'

type AuthTab = 'login' | 'register'

const authStore = useAuthStore()

const activeTab = ref<AuthTab>(
  authStore.authOverlayInitialTab === 'register' ? 'register' : 'login',
)
const username = ref<string>('')
const email = ref<string>('')
const emailCode = ref<string>('')
const password = ref<string>('')
const showPassword = ref<boolean>(false)
const isFadingOut = ref<boolean>(false)
const sendCodeCooldown = ref<number>(0)
const isSendingCode = ref<boolean>(false)
const emailCodeDisabledNotice = ref<string>('')
let cooldownTimer: number | null = null

onBeforeUnmount(() => {
  if (cooldownTimer !== null) {
    window.clearInterval(cooldownTimer)
    cooldownTimer = null
  }
})

const tabs: Array<{ key: AuthTab; label: string }> = [
  { key: 'login', label: '登录' },
  { key: 'register', label: '注册' },
]

const activeTabIndex = computed<number>(() => (activeTab.value === 'register' ? 1 : 0))

watch(
  () => authStore.authOverlayInitialTab,
  (tab) => {
    activeTab.value = tab === 'register' ? 'register' : 'login'
  },
)

watch(activeTab, () => {
  emailCodeDisabledNotice.value = ''
})

function handleDisabledEmailCodeClick() {
  emailCodeDisabledNotice.value = '无服务器连接，无法使用邮箱验证，直接点击注册按键进行注册'
}

watch(
  () => authStore.showAuthOverlay,
  (visible) => {
    if (visible) {
      isFadingOut.value = false
      emailCodeDisabledNotice.value = ''
    }
  },
  { immediate: true },
)

async function fadeOutAndClose(action?: () => Promise<void>) {
  if (action) {
    await action()
  }
  isFadingOut.value = true
  window.setTimeout(() => {
    authStore.closeAuthOverlay()
    isFadingOut.value = false
  }, 240)
}

async function handleGuestExperience() {
  if (authStore.isLoading || isFadingOut.value) return
  const fp = await getBrowserFingerprint()
  authStore.fingerprintHash = fp

  isFadingOut.value = true
  try {
    await authStore.loginAsGuest(true)
  } finally {
    window.setTimeout(() => {
      authStore.closeAuthOverlay()
      isFadingOut.value = false
    }, 240)
  }
}

async function handleSendEmailCode() {
  const targetEmail = email.value.trim()
  if (!targetEmail) {
    authStore.authError = '请先输入电子邮箱'
    return
  }
  if (isSendingCode.value || sendCodeCooldown.value > 0) return

  isSendingCode.value = true
  try {
    await authStore.sendEmailCode(targetEmail, 'register')
    sendCodeCooldown.value = 60
    if (cooldownTimer !== null) window.clearInterval(cooldownTimer)
    cooldownTimer = window.setInterval(() => {
      if (sendCodeCooldown.value <= 1) {
        sendCodeCooldown.value = 0
        if (cooldownTimer !== null) {
          window.clearInterval(cooldownTimer)
          cooldownTimer = null
        }
      } else {
        sendCodeCooldown.value -= 1
      }
    }, 1000)
  } finally {
    isSendingCode.value = false
  }
}

async function handleFormSubmit() {
  const trimmedUser = username.value.trim()
  const trimmedPass = password.value.trim()
  if (!trimmedUser || !trimmedPass) return

  try {
    if (activeTab.value === 'login') {
      await authStore.login(trimmedUser, trimmedPass)
    } else {
      const regEmail =
        email.value.trim() || (authStore.requiresEmailCode ? '' : `${trimmedUser}@xcweb.ai`)
      await authStore.register(
        trimmedUser,
        regEmail,
        trimmedPass,
        authStore.requiresEmailCode ? emailCode.value.trim() : undefined,
      )
    }
  } catch (err) {
    if (err instanceof ApiHttpError || !authStore.canUseDemoSwitch) {
      return
    }
    const lower = trimmedUser.toLowerCase()
    const targetRole: UserRole =
      lower === 'admin' ? 'admin' : lower === 'dev' || lower === 'developer' ? 'dev' : 'user'
    await fadeOutAndClose(async () => {
      await authStore.switchDemoRole(targetRole)
    })
  }
}

async function handleQuickRoleSwitch(role: UserRole) {
  await fadeOutAndClose(async () => {
    await authStore.switchDemoRole(role)
  })
}
</script>

<template>
  <Transition name="auth-overlay-fade">
    <div
      v-if="authStore.showAuthOverlay"
      id="auth-overlay-mount"
      class="fixed inset-0 z-50 flex flex-col items-center p-4 overflow-y-auto transition-opacity duration-300"
      :class="isFadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'"
      role="dialog"
      aria-modal="true"
      aria-labelledby="xcweb-auth-title"
    >
      <NeuralCanvas />

      <div
        class="absolute inset-0 bg-black/55 backdrop-blur-[6px] pointer-events-none"
        aria-hidden="true"
      />

      <div class="relative z-10 my-auto w-full max-w-[400px] flex flex-col items-center gap-4">
        <!-- 主登录卡片：精炼中性毛玻璃设计 -->
        <div
          class="relative w-full rounded-3xl bg-[#16181d]/88 backdrop-blur-2xl border border-white/10 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.75),inset_0_1px_0_0_rgba(255,255,255,0.08)] p-7 sm:p-8 space-y-6 transition-all duration-300"
          :class="isFadingOut ? 'scale-95 opacity-0' : 'scale-100 opacity-100 animate-slide-up'"
        >
          <button
            type="button"
            class="absolute top-4 right-4 p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
            title="关闭"
            aria-label="关闭"
            @click="fadeOutAndClose()"
          >
            <X class="w-4 h-4" />
          </button>

          <!-- 品牌标识 -->
          <div class="flex flex-col items-center gap-3 pt-1">
            <div
              class="w-12 h-12 rounded-2xl bg-[#1e222b] border border-white/12 flex items-center justify-center shadow-lg"
            >
              <svg
                class="w-7 h-7"
                viewBox="0 0 64 64"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-label="XCWeb Logo"
              >
                <defs>
                  <linearGradient id="xcwebLogoPrimary" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#2563EB" />
                    <stop offset="50%" stop-color="#3B82F6" />
                    <stop offset="100%" stop-color="#06B6D4" />
                  </linearGradient>
                  <linearGradient id="xcwebLogoAccent" x1="54" y1="10" x2="12" y2="54" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#06B6D4" />
                    <stop offset="100%" stop-color="#3B82F6" />
                  </linearGradient>
                </defs>
                <polygon
                  points="32,4 56,18 56,46 32,60 8,46 8,18"
                  stroke="url(#xcwebLogoPrimary)"
                  stroke-width="2.5"
                  fill="rgba(37, 99, 235, 0.12)"
                />
                <path
                  d="M19 19L45 45M45 19L19 45"
                  stroke="url(#xcwebLogoAccent)"
                  stroke-width="3.2"
                  stroke-linecap="round"
                />
                <path
                  d="M39 22C36.8 19.8 33.6 18.8 30.2 19.4C24.8 20.3 21 25.4 21 32C21 38.6 24.8 43.7 30.2 44.6C33.6 45.2 36.8 44.2 39 42"
                  stroke="#F8FAFC"
                  stroke-width="2.6"
                  stroke-linecap="round"
                />
                <circle cx="32" cy="32" r="4.2" fill="#06B6D4" />
              </svg>
            </div>
            <h2
              id="xcweb-auth-title"
              class="text-xl font-semibold tracking-tight text-white"
            >
              XCWeb
            </h2>
          </div>

          <!-- 双栏滑动胶囊切换：登录 / 注册 -->
          <div
            class="relative grid grid-cols-2 p-1 rounded-xl bg-[#0e1014]/90 border border-white/10 text-sm select-none"
            role="tablist"
          >
            <div
              class="auth-tab-pill pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/2)] rounded-lg bg-[#2563EB] shadow-md"
              :style="{
                transform: `translate3d(${activeTabIndex * 100}%, 0, 0)`,
              }"
            />
            <button
              v-for="tab in tabs"
              :key="tab.key"
              type="button"
              role="tab"
              :aria-selected="activeTab === tab.key"
              class="relative z-10 py-2 rounded-lg font-medium transition-colors duration-200"
              :class="activeTab === tab.key ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'"
              @click="activeTab = tab.key"
            >
              {{ tab.label }}
            </button>
          </div>

          <!-- 错误提示 -->
          <div
            v-if="authStore.authError"
            class="px-3.5 py-2.5 rounded-xl bg-rose-500/12 border border-rose-500/30 text-xs text-rose-200 flex items-center justify-between gap-2"
          >
            <span>{{ authStore.authError }}</span>
            <button
              type="button"
              class="text-rose-300 hover:text-white shrink-0"
              @click="authStore.authError = null"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <!-- 登录 / 注册表单 -->
          <form class="space-y-4" @submit.prevent="handleFormSubmit">
            <div class="space-y-1.5">
              <label class="text-xs font-medium text-zinc-300 block">
                {{ activeTab === 'login' ? '账号' : '用户名' }}
              </label>
              <input
                v-model="username"
                type="text"
                required
                autocomplete="username"
                :placeholder="activeTab === 'login' ? '输入用户名或邮箱' : '输入用户名'"
                class="w-full px-3.5 py-2.5 rounded-xl bg-[#0e1014]/90 border border-white/10 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40 transition-all"
              />
            </div>

            <div v-if="activeTab === 'register'" class="space-y-1.5">
              <label class="text-xs font-medium text-zinc-300 block">邮箱</label>
              <input
                v-model="email"
                type="email"
                :required="authStore.requiresEmailCode"
                autocomplete="email"
                placeholder="输入邮箱"
                class="w-full px-3.5 py-2.5 rounded-xl bg-[#0e1014]/90 border border-white/10 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40 transition-all"
              />
            </div>

            <div
              v-if="activeTab === 'register'"
              class="space-y-1.5"
            >
              <label class="text-xs font-medium text-zinc-300 block">验证码</label>
              <div
                v-if="authStore.requiresEmailCode"
                class="flex items-center gap-2"
              >
                <input
                  v-model="emailCode"
                  type="text"
                  required
                  maxlength="6"
                  placeholder="6 位验证码"
                  class="flex-1 px-3.5 py-2.5 rounded-xl bg-[#0e1014]/90 border border-white/10 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40 transition-all font-mono"
                />
                <button
                  type="button"
                  :disabled="isSendingCode || sendCodeCooldown > 0"
                  class="shrink-0 px-3.5 py-2.5 rounded-xl border border-white/12 bg-white/5 hover:bg-white/10 disabled:opacity-45 text-xs font-medium text-zinc-200 transition-colors"
                  @click="handleSendEmailCode"
                >
                  {{ sendCodeCooldown > 0 ? `${sendCodeCooldown}s` : '获取' }}
                </button>
              </div>
              <template v-else>
                <div
                  class="flex items-center gap-2 cursor-not-allowed select-none"
                  data-testid="disabled-email-code-wrapper"
                  @click="handleDisabledEmailCodeClick"
                >
                  <input
                    type="text"
                    disabled
                    tabindex="-1"
                    aria-disabled="true"
                    placeholder="邮箱验证码（当前不可用）"
                    class="flex-1 px-3.5 py-2.5 rounded-xl bg-[#0e1014]/50 border border-white/10 text-sm text-zinc-500 placeholder-zinc-500 opacity-60 pointer-events-none select-none font-mono"
                  />
                  <button
                    type="button"
                    disabled
                    tabindex="-1"
                    aria-disabled="true"
                    class="shrink-0 px-3.5 py-2.5 rounded-xl border border-white/10 bg-white/5 text-xs font-medium text-zinc-500 opacity-55 pointer-events-none select-none"
                  >
                    获取
                  </button>
                </div>
                <p
                  v-if="emailCodeDisabledNotice"
                  data-testid="disabled-email-code-notice"
                  class="text-[11px] text-amber-300/95 leading-snug pt-0.5"
                >
                  {{ emailCodeDisabledNotice }}
                </p>
              </template>
            </div>

            <div class="space-y-1.5">
              <label class="text-xs font-medium text-zinc-300 block">密码</label>
              <div class="relative">
                <input
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  required
                  autocomplete="current-password"
                  placeholder="输入密码"
                  class="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-[#0e1014]/90 border border-white/10 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40 transition-all"
                />
                <button
                  type="button"
                  class="absolute inset-y-0 right-2.5 flex items-center text-zinc-500 hover:text-zinc-200 transition-colors"
                  :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                  @click="showPassword = !showPassword"
                >
                  <EyeOff v-if="showPassword" class="w-4 h-4" />
                  <Eye v-else class="w-4 h-4" />
                </button>
              </div>
            </div>

            <button
              type="submit"
              :disabled="authStore.isLoading"
              class="w-full py-2.5 px-4 rounded-xl bg-[#2563EB] hover:bg-[#1d4ed8] disabled:opacity-50 text-sm font-medium text-white shadow-lg shadow-blue-600/20 transition-all flex items-center justify-center gap-2"
            >
              <LogIn v-if="activeTab === 'login'" class="w-4 h-4" />
              <UserPlus v-else class="w-4 h-4" />
              <span>{{ activeTab === 'login' ? '登录' : '注册' }}</span>
            </button>

            <div
              v-if="authStore.canUseDemoSwitch"
              class="flex items-center justify-between pt-1 text-[11px] text-zinc-400"
            >
              <span>演示角色</span>
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  class="px-2 py-0.5 rounded bg-white/5 hover:bg-white/12 text-zinc-300 font-mono transition-colors"
                  @click="handleQuickRoleSwitch('user')"
                >
                  User
                </button>
                <button
                  type="button"
                  class="px-2 py-0.5 rounded bg-white/5 hover:bg-white/12 text-cyan-300 font-mono transition-colors"
                  @click="handleQuickRoleSwitch('admin')"
                >
                  Admin
                </button>
                <button
                  type="button"
                  class="px-2 py-0.5 rounded bg-white/5 hover:bg-white/12 text-indigo-300 font-mono transition-colors"
                  @click="handleQuickRoleSwitch('dev')"
                >
                  Dev
                </button>
              </div>
            </div>
          </form>

          <!-- 游客入口 -->
          <div class="pt-4 border-t border-white/10">
            <button
              type="button"
              data-testid="guest-experience-btn"
              :disabled="authStore.isLoading || isFadingOut"
              class="w-full py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-zinc-200 hover:text-white transition-all flex items-center justify-center gap-2"
              @click="handleGuestExperience"
            >
              <User class="w-3.5 h-3.5 text-zinc-400" />
              <span>游客体验</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.auth-tab-pill {
  transition: transform 320ms cubic-bezier(0.25, 1, 0.5, 1);
  will-change: transform;
}

.auth-overlay-fade-enter-active,
.auth-overlay-fade-leave-active {
  transition: opacity 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.auth-overlay-fade-enter-from,
.auth-overlay-fade-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .auth-tab-pill {
    transition: transform 120ms ease-out !important;
  }
}
</style>
