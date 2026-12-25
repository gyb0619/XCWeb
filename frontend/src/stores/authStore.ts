import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  AuthResponse,
  GuestSession,
  MeResponse,
  UserInfo,
  UserRole,
} from '@/types/api'
import { getBrowserFingerprint } from '@/utils/fingerprint'
import { apiRequest } from '@/utils/apiClient'
import {
  canUseQuickDemoRoleSwitch,
  resolveAuthCapabilities,
  resolveUserGreetingName,
  type AuthMode,
  type AuthModeResponse,
} from '@/utils/authMode'
import { useQuotaStore } from '@/stores/quotaStore'
import { useConfigStore } from '@/stores/configStore'
import { useChatStore } from '@/stores/chatStore'

const TOKEN_STORAGE_KEY = 'xcweb_auth_token'
const USER_STORAGE_KEY = 'xcweb_auth_user'
const GUEST_ID_STORAGE_KEY = 'xcweb_guest_id'
const FIRST_LOGIN_TOUR_SESSION_KEY = 'xcweb_ui_studio_first_login_tour_v2'
const ONBOARDING_ACK_PREFIX = 'xcweb_ui_studio_onboarding_v2'

function readSessionFirstLoginTour(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(FIRST_LOGIN_TOUR_SESSION_KEY) === '1'
  } catch {
    return false
  }
}

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string>(localStorage.getItem(TOKEN_STORAGE_KEY) || '')
  const fingerprintHash = ref<string>('')
  const guestId = ref<string>(localStorage.getItem(GUEST_ID_STORAGE_KEY) || '')
  const user = ref<UserInfo | null>(loadStoredUser())
  const pendingFirstLoginTour = ref<boolean>(readSessionFirstLoginTour())
  const isInitialized = ref<boolean>(false)
  const isLoading = ref<boolean>(false)
  const authError = ref<string | null>(null)
  const showAuthOverlay = ref<boolean>(!localStorage.getItem(TOKEN_STORAGE_KEY))
  const authOverlayInitialTab = ref<'login' | 'register' | 'guest'>('login')
  const authMode = ref<AuthMode>('s2s_iam')
  const requiresEmailCode = ref<boolean>(true)
  const allowDemoSwitch = ref<boolean>(false)
  const canUseDemoSwitch = computed<boolean>(() =>
    canUseQuickDemoRoleSwitch({
      authMode: authMode.value,
      requiresEmailCode: requiresEmailCode.value,
      allowDemoSwitch: allowDemoSwitch.value,
    }),
  )

  let isRecoveringAuth = false
  let inFlightGuestLogin: Promise<GuestSession> | null = null

  function markFirstLoginTourPending(userId?: number | null) {
    pendingFirstLoginTour.value = true
    try {
      sessionStorage.setItem(FIRST_LOGIN_TOUR_SESSION_KEY, '1')
    } catch {
      // 忽略受限会话存储写入异常
    }
    try {
      localStorage.removeItem('xcweb_ui_studio_onboarding_v1')
      if (userId != null) {
        localStorage.removeItem(`${ONBOARDING_ACK_PREFIX}:user:${userId}`)
      }
    } catch {
      // 忽略存储清理异常
    }
  }

  function consumeFirstLoginTour() {
    pendingFirstLoginTour.value = false
    try {
      sessionStorage.removeItem(FIRST_LOGIN_TOUR_SESSION_KEY)
    } catch {
      // 忽略受限会话存储移除异常
    }
  }

  function loadStoredUser(): UserInfo | null {
    try {
      const raw = localStorage.getItem(USER_STORAGE_KEY)
      if (!raw) return null
      return JSON.parse(raw) as UserInfo
    } catch {
      return null
    }
  }

  const role = computed<UserRole>(() => {
    return user.value?.role ?? 'guest'
  })

  const isLoggedIn = computed<boolean>(() => {
    return role.value !== 'guest' && Boolean(token.value)
  })

  const isGuest = computed<boolean>(() => role.value === 'guest')
  const isAdmin = computed<boolean>(() => role.value === 'admin')
  const isDev = computed<boolean>(() => role.value === 'dev')

  const displayName = computed<string>(() => {
    const preferredName = resolveUserGreetingName(user.value)
    if (preferredName) return preferredName
    if (guestId.value) return `游客 #${guestId.value.slice(-4)}`
    return '匿名访客'
  })

  function persistAuthState(newToken: string, newUser: UserInfo | null, newGuestId?: string) {
    token.value = newToken
    user.value = newUser
    if (newGuestId !== undefined) {
      guestId.value = newGuestId
    }
    try {
      if (newToken) {
        localStorage.setItem(TOKEN_STORAGE_KEY, newToken)
      } else {
        localStorage.removeItem(TOKEN_STORAGE_KEY)
      }

      if (newUser) {
        localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(newUser))
      } else {
        localStorage.removeItem(USER_STORAGE_KEY)
      }

      if (newGuestId) {
        localStorage.setItem(GUEST_ID_STORAGE_KEY, newGuestId)
      }
    } catch {
      // ignore storage quota errors
    }
  }

  async function fetchAuthMode(): Promise<void> {
    try {
      const modeRes = await apiRequest<AuthModeResponse>('/api/auth/mode')
      const resolved = resolveAuthCapabilities(modeRes)
      authMode.value = resolved.authMode
      requiresEmailCode.value = resolved.requiresEmailCode
      allowDemoSwitch.value = resolved.allowDemoSwitch
    } catch {
      // 探测失败保持 fail-closed，绝不在异常时误开快捷切换
      allowDemoSwitch.value = false
    }
  }

  async function initAuth(): Promise<void> {
    if (isInitialized.value) return
    isLoading.value = true
    authError.value = null

    try {
      await fetchAuthMode()
      fingerprintHash.value = await getBrowserFingerprint()

      if (!canUseDemoSwitch.value && token.value.startsWith('demo_jwt_')) {
        persistAuthState('', null)
      }

      if (token.value && !token.value.startsWith('guest_offline_')) {
        try {
          const me = await apiRequest<MeResponse>('/api/auth/me')
          if (me.user.role === 'guest') {
            const restoredGuestId =
              (me.user as unknown as { guestId?: string }).guestId ||
              guestId.value ||
              `guest_${fingerprintHash.value.slice(0, 12)}`
            persistAuthState(token.value, null, restoredGuestId)
          } else {
            const mergedUser: UserInfo = {
              ...me.user,
              loginCount: me.user.loginCount ?? user.value?.loginCount ?? null,
            }
            persistAuthState(token.value, mergedUser)
          }
          const quotaStore = useQuotaStore()
          quotaStore.applyQuotaStatus(me.quota)
        } catch {
          persistAuthState('', null)
          await loginAsGuest(true)
        }
      } else {
        await loginAsGuest(true)
      }
    } finally {
      isInitialized.value = true
      isLoading.value = false
    }
  }

  async function loginAsGuest(silent = false): Promise<GuestSession> {
    if (inFlightGuestLogin) {
      return inFlightGuestLogin
    }

    inFlightGuestLogin = (async () => {
      isLoading.value = true
      authError.value = null
      try {
        if (!fingerprintHash.value) {
          fingerprintHash.value = await getBrowserFingerprint()
        }

        let session: GuestSession | null = null
        let isFallback = false
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            session = await apiRequest<GuestSession>('/api/auth/guest', {
              method: 'POST',
              body: JSON.stringify({ fingerprintHash: fingerprintHash.value }),
            })
            break
          } catch (err) {
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 1200))
            }
          }
        }
        if (!session) {
          // 离线或后端未启动时的本地兜底匿名会话
          isFallback = true
          const fallbackId =
            guestId.value || `guest_${fingerprintHash.value.slice(0, 12)}`
          session = {
            token: `guest_offline_${fingerprintHash.value.slice(0, 24)}`,
            guestId: fallbackId,
            fingerprintHash: fingerprintHash.value,
            role: 'guest',
            expiresAt: Date.now() + 30 * 24 * 3600 * 1000,
          }
        }

        persistAuthState(session.token, null, session.guestId)

        const configStore = useConfigStore()
        if (configStore.theme === 'incognito') {
          configStore.setTheme('dark')
        }

        const quotaStore = useQuotaStore()
        if (isFallback) {
          quotaStore.applyRoleDefaults('guest')
        } else {
          try {
            await quotaStore.fetchQuotaStatus()
          } catch {
            quotaStore.applyRoleDefaults('guest')
          }
        }

        const chatStore = useChatStore()
        chatStore.setIncognito(false)
        try {
          await chatStore.loadConversations()
        } catch {
          // offline conversations ignore
        }

        if (!silent) {
          showAuthOverlay.value = false
        }
        return session
      } finally {
        isLoading.value = false
        inFlightGuestLogin = null
      }
    })()

    return inFlightGuestLogin
  }

  async function login(username: string, password: string): Promise<UserInfo> {
    isLoading.value = true
    authError.value = null
    try {
      const res = await apiRequest<AuthResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      })

      persistAuthState(res.token, res.user)
      if (typeof res.user?.loginCount === 'number' && res.user.loginCount <= 1) {
        markFirstLoginTourPending(res.user.id)
      } else {
        consumeFirstLoginTour()
      }
      showAuthOverlay.value = false

      const quotaStore = useQuotaStore()
      quotaStore.dismissModals()
      await quotaStore.fetchQuotaStatus()

      const configStore = useConfigStore()
      await configStore.pullCloudSettings()

      const chatStore = useChatStore()
      await chatStore.loadConversations()
      await chatStore.syncConversationsWithCloud()

      return res.user
    } catch (err) {
      const msg = err instanceof Error ? err.message : '登录失败，请检查账号或密码'
      authError.value = msg
      throw err
    } finally {
      isLoading.value = false
    }
  }

  async function sendEmailCode(
    email: string,
    type: 'register' | 'reset_password' | 'bind_email' = 'register',
  ): Promise<void> {
    authError.value = null
    try {
      await apiRequest<{ message?: string }>('/api/auth/send-code', {
        method: 'POST',
        body: JSON.stringify({ email, type }),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : '验证码发送失败，请稍后重试'
      authError.value = msg
      throw err
    }
  }

  async function register(
    username: string,
    email: string,
    password: string,
    code?: string,
  ): Promise<UserInfo> {
    isLoading.value = true
    authError.value = null
    try {
      const res = await apiRequest<AuthResponse>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username,
          email,
          password,
          ...(code ? { code } : {}),
        }),
      })

      persistAuthState(res.token, res.user)
      markFirstLoginTourPending(res.user?.id)
      showAuthOverlay.value = false

      const quotaStore = useQuotaStore()
      quotaStore.dismissModals()
      await quotaStore.fetchQuotaStatus()

      const configStore = useConfigStore()
      await configStore.pushCloudSettings()

      const chatStore = useChatStore()
      await chatStore.loadConversations()
      await chatStore.syncConversationsWithCloud()

      return res.user
    } catch (err) {
      const msg = err instanceof Error ? err.message : '注册失败，请检查输入信息'
      authError.value = msg
      throw err
    } finally {
      isLoading.value = false
    }
  }

  async function logout(): Promise<void> {
    consumeFirstLoginTour()
    persistAuthState('', null)
    const configStore = useConfigStore()
    if (configStore.theme === 'incognito') {
      configStore.setTheme('dark')
    }
    const chatStore = useChatStore()
    chatStore.setIncognito(false)
    await loginAsGuest(true)
  }

  /**
   * 演示与测试用快捷角色切换辅助方法
   * 支持在 Guest / User / Admin / Dev 四级角色间一键切换体验权限与配额策略
   */
  async function switchDemoRole(targetRole: UserRole): Promise<void> {
    const quotaStore = useQuotaStore()
    const chatStore = useChatStore()
    const configStore = useConfigStore()

    quotaStore.dismissModals()

    if (targetRole === 'guest') {
      await logout()
      return
    }

    // 公网 s2s_iam 或禁用快捷切换时严禁客户端伪造 demo_jwt_ 或执行快捷提权
    if (!canUseDemoSwitch.value) {
      authError.value = '公网统一认证部署已关闭快捷角色切换，请通过 Login.Server 登录'
      openAuthOverlay('login')
      return
    }

    try {
      const res = await apiRequest<AuthResponse>('/api/auth/demo-switch', {
        method: 'POST',
        body: JSON.stringify({ role: targetRole }),
      })
      persistAuthState(res.token, res.user)
    } catch (err) {
      // 严禁客户端伪造未签名的 demo_jwt_ 令牌，切换失败时引导重新登录
      authError.value =
        err instanceof Error ? err.message : '当前环境无法切换演示角色，请使用账号密码登录'
      openAuthOverlay('login')
      return
    }

    quotaStore.applyRoleDefaults(targetRole)
    await quotaStore.fetchQuotaStatus()
    await configStore.fetchModels()
    await chatStore.loadConversations()
    await Promise.all([
      chatStore.syncConversationsWithCloud(),
      configStore.pullCloudSettings(),
    ])
  }

  function openAuthOverlay(tab: 'login' | 'register' | 'guest' = 'login') {
    authOverlayInitialTab.value = tab
    authError.value = null
    showAuthOverlay.value = true
    void fetchAuthMode()
  }

  function closeAuthOverlay() {
    showAuthOverlay.value = false
    authError.value = null
  }

  function handleUnauthorized(reason?: string) {
    if (isRecoveringAuth) return
    isRecoveringAuth = true
    authError.value = reason || '登录状态已失效，正在自动重新获取会话'

    persistAuthState('', null)

    void loginAsGuest(true).finally(() => {
      setTimeout(() => {
        isRecoveringAuth = false
      }, 2000)
    })
  }

  return {
    token,
    fingerprintHash,
    guestId,
    user,
    role,
    isLoggedIn,
    isGuest,
    isAdmin,
    isDev,
    displayName,
    isInitialized,
    isLoading,
    authError,
    showAuthOverlay,
    authOverlayInitialTab,
    authMode,
    requiresEmailCode,
    allowDemoSwitch,
    canUseDemoSwitch,
    pendingFirstLoginTour,
    markFirstLoginTourPending,
    consumeFirstLoginTour,
    fetchAuthMode,
    sendEmailCode,
    initAuth,
    loginAsGuest,
    login,
    register,
    logout,
    switchDemoRole,
    openAuthOverlay,
    closeAuthOverlay,
    handleUnauthorized,
  }
})
