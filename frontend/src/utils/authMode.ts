export type AuthMode = 'local' | 's2s_iam'

export interface AuthModeResponse {
  authMode?: string
  requiresEmailCode?: boolean
  allowDemoSwitch?: boolean
}

export interface ResolvedAuthCapabilities {
  authMode: AuthMode
  requiresEmailCode: boolean
  allowDemoSwitch: boolean
}

/**
 * 统一解析后端认证能力开关；
 * 公网 s2s_iam 模式下或响应未明确放行时始终强制关闭快捷角色切换（Fail-Closed）。
 */
export function resolveAuthCapabilities(res?: AuthModeResponse | null): ResolvedAuthCapabilities {
  const authMode: AuthMode = res?.authMode === 's2s_iam' ? 's2s_iam' : 'local'
  const requiresEmailCode = Boolean(res?.requiresEmailCode || authMode === 's2s_iam')
  const allowDemoSwitch = authMode !== 's2s_iam' && res?.allowDemoSwitch === true
  return {
    authMode,
    requiresEmailCode,
    allowDemoSwitch,
  }
}

/**
 * 判断当前前端状态是否允许执行演示角色一键切换。
 */
export function canUseQuickDemoRoleSwitch(capabilities: ResolvedAuthCapabilities): boolean {
  return capabilities.authMode !== 's2s_iam' && capabilities.allowDemoSwitch
}

/**
 * 统一解析前端展示名称：已登录用户优先显示 nickname，未设置时回退 username。
 */
export function resolveUserGreetingName(user?: { username?: string; nickname?: string | null } | null): string | undefined {
  const nick = user?.nickname?.trim()
  if (nick) return nick
  const uname = user?.username?.trim()
  return uname || undefined
}
