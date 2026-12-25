interface DissolveParticle {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  alpha: number
  delayMs: number
  lifeMs: number
  maxLifeMs: number
  phase: number
  accentRatio: number
}

interface TextRgbColor {
  r: number
  g: number
  b: number
}

function parseCssColor(cssColor: string): TextRgbColor {
  const match = cssColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i)
  if (!match) {
    return { r: 226, g: 232, b: 240 }
  }
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
  }
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const lines: string[] = []
  let current = ''
  for (const ch of text) {
    if (ch === '\n') {
      lines.push(current)
      current = ''
      continue
    }
    const candidate = current + ch
    if (current && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current)
      current = ch
    } else {
      current = candidate
    }
  }
  if (current) {
    lines.push(current)
  }
  return lines.length > 0 ? lines : [text]
}

/**
 * 灵感卡片文本向右上方消散的 Canvas 2D 粒子动画管理器。
 */
export function useSuggestionParticles() {
  let rafId: number | null = null
  const particles: DissolveParticle[] = []
  let baseRgb: TextRgbColor = { r: 226, g: 232, b: 240 }
  let activeCanvas: HTMLCanvasElement | null = null
  let lastFrameTs = 0

  function stopParticles() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
    particles.length = 0
    if (activeCanvas) {
      const ctx = activeCanvas.getContext('2d')
      ctx?.clearRect(0, 0, activeCanvas.width, activeCanvas.height)
    }
  }

  function emitDissolveFromElement(
    cardEl: HTMLElement | null,
    canvasEl: HTMLCanvasElement | null,
    textEl: HTMLElement | null,
  ) {
    if (!cardEl || !canvasEl || !textEl) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return

    const rawText = (textEl.textContent || '').trim()
    if (!rawText) return

    const cardRect = cardEl.getBoundingClientRect()
    const textRect = textEl.getBoundingClientRect()
    if (cardRect.width <= 0 || cardRect.height <= 0 || textRect.width <= 0 || textRect.height <= 0) {
      return
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvasEl.width = Math.max(1, Math.round(cardRect.width * dpr))
    canvasEl.height = Math.max(1, Math.round(cardRect.height * dpr))
    activeCanvas = canvasEl

    const computed = window.getComputedStyle(textEl)
    baseRgb = parseCssColor(computed.color)

    const offscreen = document.createElement('canvas')
    const sampleW = Math.max(1, Math.ceil(textRect.width))
    const sampleH = Math.max(1, Math.ceil(textRect.height))
    offscreen.width = sampleW
    offscreen.height = sampleH
    const offCtx = offscreen.getContext('2d')
    if (!offCtx) return

    const fontSizePx = parseFloat(computed.fontSize) || 14
    const lineHeightPx = parseFloat(computed.lineHeight) || fontSizePx * 1.625
    offCtx.font = `${computed.fontWeight} ${computed.fontSize} ${computed.fontFamily}`
    offCtx.fillStyle = '#ffffff'
    offCtx.textBaseline = 'top'

    const lines = wrapTextLines(offCtx, rawText, sampleW)
    const verticalPad = Math.max(0, (lineHeightPx - fontSizePx) * 0.45)
    lines.forEach((line, idx) => {
      offCtx.fillText(line, 0, verticalPad + idx * lineHeightPx)
    })

    const imgData = offCtx.getImageData(0, 0, sampleW, sampleH).data
    const offsetX = textRect.left - cardRect.left
    const offsetY = textRect.top - cardRect.top
    const rawCoords: Array<{ x: number; y: number; rx: number }> = []

    // 按固定步长采样非透明文字像素，保证粒子轮廓贴合原文本
    const step = 2
    for (let y = 0; y < sampleH; y += step) {
      for (let x = 0; x < sampleW; x += step) {
        const alpha = imgData[(y * sampleW + x) * 4 + 3]
        if (alpha > 48) {
          rawCoords.push({
            x: offsetX + x,
            y: offsetY + y,
            rx: x / Math.max(1, sampleW),
          })
        }
      }
    }

    if (rawCoords.length === 0) return

    // 上限控制，避免长文本在低性能设备掉帧
    const maxParticles = 420
    const stride = rawCoords.length > maxParticles ? rawCoords.length / maxParticles : 1
    particles.length = 0
    for (let i = 0; i < rawCoords.length; i += stride) {
      const pt = rawCoords[Math.floor(i)]
      const speedScale = 0.85 + Math.random() * 0.7
      particles.push({
        x: pt.x + (Math.random() - 0.5) * 1.1,
        y: pt.y + (Math.random() - 0.5) * 1.1,
        // 向右上方消散：vx > 0，vy < 0
        vx: (68 + Math.random() * 115) * speedScale,
        vy: -(38 + Math.random() * 88) * speedScale,
        size: 1.15 + Math.random() * 1.15,
        alpha: 0.92,
        delayMs: pt.rx * 75 + Math.random() * 35,
        lifeMs: 0,
        maxLifeMs: 420 + Math.random() * 240,
        phase: Math.random() * Math.PI * 2,
        accentRatio: 0.25 + Math.random() * 0.75,
      })
    }

    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
    }
    lastFrameTs = performance.now()
    const ctx = canvasEl.getContext('2d')
    if (!ctx) return

    const stepLoop = (now: number) => {
      const dtMs = Math.min(34, Math.max(4, now - lastFrameTs))
      const dtSec = dtMs / 1000
      lastFrameTs = now

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, cardRect.width, cardRect.height)

      let alive = 0
      for (const p of particles) {
        if (p.delayMs > 0) {
          p.delayMs -= dtMs
          ctx.fillStyle = `rgba(${baseRgb.r}, ${baseRgb.g}, ${baseRgb.b}, ${p.alpha.toFixed(3)})`
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.size * 0.75, 0, Math.PI * 2)
          ctx.fill()
          alive += 1
          continue
        }

        p.lifeMs += dtMs
        if (p.lifeMs >= p.maxLifeMs) continue
        alive += 1

        const progress = p.lifeMs / p.maxLifeMs
        // 渐强向右上方加速漂移与微湍流
        p.vx += 42 * dtSec
        p.vy -= 26 * dtSec
        p.x += p.vx * dtSec
        p.y += p.vy * dtSec + Math.sin(progress * 10 + p.phase) * 0.25

        const fade = Math.pow(1 - progress, 1.45)
        const radius = Math.max(0.25, p.size * (1 - progress * 0.65))
        const mix = Math.min(1, progress * 1.2 * p.accentRatio)
        // 从当前主题文字色平滑过渡为科技青蓝微光 (#38BDF8 / #06B6D4)
        const r = Math.round(baseRgb.r + (6 - baseRgb.r) * mix)
        const g = Math.round(baseRgb.g + (182 - baseRgb.g) * mix)
        const b = Math.round(baseRgb.b + (212 - baseRgb.b) * mix)

        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${(p.alpha * fade).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
        ctx.fill()
      }

      if (alive > 0) {
        rafId = window.requestAnimationFrame(stepLoop)
      } else {
        ctx.clearRect(0, 0, cardRect.width, cardRect.height)
        rafId = null
      }
    }

    rafId = window.requestAnimationFrame(stepLoop)
  }

  return {
    emitDissolveFromElement,
    stopParticles,
  }
}
