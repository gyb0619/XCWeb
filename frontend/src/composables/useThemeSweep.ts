import { nextTick, readonly, ref } from 'vue'
import type { ThemeMode } from '@/types/api'

interface ViewTransitionLike {
  ready: Promise<void>
  finished: Promise<void>
  skipTransition?: () => void
}

const SWEEP_DURATION_MS = 420
const REDUCED_DURATION_MS = 160

const isFallbackActive = ref<boolean>(false)
const toTheme = ref<ThemeMode>('light')

let sweepEpoch = 0
let activeViewTransition: ViewTransitionLike | null = null
let activeClipAnimation: Animation | null = null
let fallbackTimerId: number | null = null
let fallbackResolve: (() => void) | null = null

export function checkReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 构造 135° 对角线 GPU ViewTransition 裁切关键帧，供单元测试与动画调用共用。
 */
export function buildSweepKeyframes(reducedMotion: boolean): Keyframe[] | PropertyIndexedKeyframes {
  if (reducedMotion) {
    return {
      opacity: [0, 1],
    }
  }
  return {
    clipPath: [
      'polygon(0% 0%, 0% 0%, 0% 0%)',
      'polygon(0% 0%, 200% 0%, 0% 200%)',
    ],
  }
}

/**
 * 135° 对角线切换主题调度器：
 * 优先使用浏览器原生 View Transitions API，在动画前一次性提交状态与 DOM 主题，
 * 随后全程由 GPU 合成线程驱动双贴图裁切揭示，消除中途全页面样式重算卡顿。
 */
export function useThemeSweep() {
  function cancelActiveSweep() {
    sweepEpoch += 1
    if (typeof document !== 'undefined') {
      document.documentElement.classList.remove('xc-theme-capture')
    }
    if (activeClipAnimation) {
      try {
        activeClipAnimation.cancel()
      } catch {
        // 忽略已结束动画取消异常
      }
      activeClipAnimation = null
    }
    if (activeViewTransition?.skipTransition) {
      try {
        activeViewTransition.skipTransition()
      } catch {
        // 忽略已结束过渡跳过异常
      }
      activeViewTransition = null
    }
    if (fallbackTimerId !== null && typeof window !== 'undefined') {
      window.clearTimeout(fallbackTimerId)
      fallbackTimerId = null
    }
    isFallbackActive.value = false
    if (fallbackResolve) {
      const res = fallbackResolve
      fallbackResolve = null
      res()
    }
  }

  async function triggerThemeSweep(
    targetTheme: ThemeMode,
    commitTheme: () => void,
  ): Promise<void> {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      commitTheme()
      return
    }

    cancelActiveSweep()
    const currentEpoch = sweepEpoch
    toTheme.value = targetTheme
    const reduced = checkReducedMotion()

    const docWithVt = document as Document & {
      startViewTransition?: (cb: () => Promise<void> | void) => ViewTransitionLike
    }

    // 主路径：原生 View Transitions API + GPU 合成层 135° 对角裁切动画（零中途 DOM 重排）
    if (typeof docWithVt.startViewTransition === 'function') {
      const rootEl = document.documentElement
      let transition: ViewTransitionLike
      try {
        transition = docWithVt.startViewTransition(async () => {
          rootEl.classList.add('xc-theme-capture')
          commitTheme()
          await nextTick()
        })
      } catch {
        rootEl.classList.remove('xc-theme-capture')
        commitTheme()
        return
      }

      activeViewTransition = transition
      try {
        await transition.ready
      } catch {
        rootEl.classList.remove('xc-theme-capture')
        if (activeViewTransition === transition) {
          activeViewTransition = null
        }
        return
      }

      if (currentEpoch !== sweepEpoch) {
        rootEl.classList.remove('xc-theme-capture')
        return
      }

      try {
        activeClipAnimation = rootEl.animate(buildSweepKeyframes(reduced), {
          duration: reduced ? REDUCED_DURATION_MS : SWEEP_DURATION_MS,
          easing: reduced ? 'ease-out' : 'cubic-bezier(0.25, 1, 0.5, 1)',
          pseudoElement: '::view-transition-new(root)',
        })
      } catch {
        // 个别内置 WebView 不支持 pseudoElement animate 时安全退回静态完成
      }

      try {
        await transition.finished
      } catch {
        // 连续快速点击被 skipTransition 中断时静默收尾
      } finally {
        rootEl.classList.remove('xc-theme-capture')
        if (activeViewTransition === transition) {
          activeViewTransition = null
        }
        activeClipAnimation = null
      }
      return
    }

    // 兜底路径：不支持 View Transitions 的浏览器立即提交新主题，并用纯 transform 扫光丝带过渡
    const rootEl = document.documentElement
    rootEl.classList.add('xc-theme-capture')
    commitTheme()
    await nextTick()
    window.requestAnimationFrame(() => {
      rootEl.classList.remove('xc-theme-capture')
    })

    if (reduced) {
      return
    }

    isFallbackActive.value = true
    await new Promise<void>((resolve) => {
      fallbackResolve = resolve
      fallbackTimerId = window.setTimeout(() => {
        isFallbackActive.value = false
        fallbackTimerId = null
        fallbackResolve = null
        resolve()
      }, SWEEP_DURATION_MS)
    })
  }

  return {
    isFallbackActive: readonly(isFallbackActive),
    toTheme: readonly(toTheme),
    triggerThemeSweep,
    cancelActiveSweep,
  }
}
