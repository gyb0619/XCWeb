export interface BackdropEventLike {
  target: unknown
  currentTarget: unknown
  button?: number
}

/**
 * 严格防误触的背景遮罩点击关闭控制器：
 * 仅当指针按下与松开点击均落在遮罩容器本身（target === currentTarget）且为主按键左键时关闭模态框，
 * 避免内部文本拖拽选中或滑块操作越界松手触发误关闭。
 */
export function createBackdropCloseGuard(onClose: () => void) {
  let pressedOnBackdrop = false

  function onBackdropMouseDown(event: BackdropEventLike) {
    const isPrimaryButton = event.button === undefined || event.button === 0
    pressedOnBackdrop = isPrimaryButton && event.target === event.currentTarget
  }

  function onBackdropClick(event: BackdropEventLike) {
    const releasedOnBackdrop = event.target === event.currentTarget
    const shouldClose = pressedOnBackdrop && releasedOnBackdrop
    pressedOnBackdrop = false
    if (shouldClose) {
      onClose()
    }
  }

  return {
    onBackdropMouseDown,
    onBackdropClick,
  }
}

/**
 * 在 Vue 组件中使用的模态框遮罩防误触关闭 Hook。
 */
export function useBackdropClose(onClose: () => void) {
  return createBackdropCloseGuard(onClose)
}
