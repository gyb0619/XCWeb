import type {
  StudioFileKind,
  StudioTemplateId,
  StudioTemplatePreset,
  StudioVirtualFile,
} from '../types/uiStudio.ts'

/**
 * 规范化虚拟文件系统路径（统一正斜杠、去除前导 ./ 与 /）
 */
export function normalizeStudioPath(rawPath: string): string {
  const normalized = (rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/{2,}/g, '/')
    .trim()
  return normalized || 'index.html'
}

/**
 * 根据文件扩展名推断虚拟文件类型
 */
export function inferStudioFileKind(path: string): StudioFileKind {
  const lower = normalizeStudioPath(path).toLowerCase()
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html'
  if (lower.endsWith('.css')) return 'css'
  if (
    lower.endsWith('.js') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.cjs') ||
    lower.endsWith('.ts')
  ) {
    return 'js'
  }
  if (lower.endsWith('.vue')) return 'vue'
  if (lower.endsWith('.json')) return 'json'
  if (
    lower.endsWith('.svg') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.ico')
  ) {
    return 'asset'
  }
  return 'other'
}

const SAAS_LANDING_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NebulaFlow - 智能研发协同工作台</title>
  <link rel="stylesheet" href="styles/main.css" />
</head>
<body>
  <div id="page-shell" class="page-shell">
    <header id="landing-header" class="site-header">
      <div id="brand-logo" class="brand-logo">
        <span class="brand-mark" aria-hidden="true"></span>
        <span class="brand-name">NebulaFlow</span>
      </div>
      <nav id="top-nav" class="top-nav" aria-label="主导航">
        <a href="#feature-grid" class="nav-link">核心能力</a>
        <a href="#workflow-preview" class="nav-link">架构优势</a>
        <button id="nav-demo-btn" type="button" class="btn-outline">预约演示</button>
      </nav>
    </header>

    <main id="landing-main" class="landing-main">
      <section id="hero-section" class="hero-section">
        <span id="hero-badge" class="hero-badge">v2.4 新一代端云研发引擎</span>
        <h1 id="hero-title" class="hero-title">让每一行前端界面修改<br />都在毫秒级实时可见</h1>
        <p id="hero-subtitle" class="hero-subtitle">
          结合可视化盒模型精密控制与结构化 AI Patch 补丁引擎，零破坏原有目录与样式层级，支持多文件即时内联与纯净源码导出。
        </p>
        <div id="hero-actions" class="hero-actions">
          <button id="primary-cta" type="button" class="btn-primary">立即开启工作台</button>
          <button id="secondary-cta" type="button" class="btn-secondary">切换性能对比模式</button>
        </div>
        <p id="cta-status" class="cta-status" role="status">当前状态：标准多文件内联预览模式已就绪</p>
      </section>

      <section id="feature-grid" class="feature-grid" aria-label="产品特性">
        <article id="feature-fast" class="feature-card">
          <span class="card-index">01</span>
          <h2 class="card-title">毫秒级零刷新热更新</h2>
          <p class="card-desc">调整外边距、圆角、字体与排版上下文时直接写入隔离样式覆盖层，保留当前交互状态。</p>
        </article>
        <article id="feature-safe" class="feature-card">
          <span class="card-index">02</span>
          <h2 class="card-title">三层纵深沙箱安全</h2>
          <p class="card-desc">严格禁用同源授权，采用令牌与 Origin 钉扎校验隔离消息信道，阻断危险脚本注入。</p>
        </article>
        <article id="feature-ai" class="feature-card">
          <span class="card-index">03</span>
          <h2 class="card-title">人机防打架协同</h2>
          <p class="card-desc">AI 自动读取用户已手调的盒模型覆盖规则并保持尊重，绝不盲目覆写已定尺寸。</p>
        </article>
      </section>

      <section id="workflow-preview" class="workflow-panel">
        <div class="workflow-copy">
          <h2 id="workflow-heading" class="workflow-heading">从局部选中到纯净导出</h2>
          <p class="workflow-text">导出阶段自动剥离所有探测编号与调试覆层，还原高可读的标准 HTML 与 CSS。</p>
        </div>
        <div class="workflow-metrics">
          <div class="metric-pill">
            <span class="metric-label">热更新延迟</span>
            <strong id="metric-latency" class="metric-value">12 ms</strong>
          </div>
          <div class="metric-pill">
            <span class="metric-label">补丁校验率</span>
            <strong id="metric-accuracy" class="metric-value">100%</strong>
          </div>
        </div>
      </section>
    </main>

    <footer id="landing-footer" class="site-footer">
      <span>NebulaFlow UI Architecture</span>
      <span>支持多文件相对依赖解析与离线预览</span>
    </footer>
  </div>

  <script src="scripts/app.js" defer></script>
</body>
</html>
`

const SAAS_LANDING_TOKENS_CSS = `:root {
  --nf-bg: #0b1120;
  --nf-surface: rgba(30, 41, 59, 0.72);
  --nf-border: rgba(148, 163, 184, 0.22);
  --nf-text: #f8fafc;
  --nf-muted: #94a3b8;
  --nf-accent: #38bdf8;
  --nf-accent-strong: #0284c7;
  --nf-radius-lg: 16px;
}
`

const SAAS_LANDING_MAIN_CSS = `@import './tokens.css';

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  background: radial-gradient(circle at 20% 0%, rgba(56, 189, 248, 0.16), transparent 45%), var(--nf-bg);
  color: var(--nf-text);
  line-height: 1.6;
}

.page-shell {
  max-width: 1080px;
  margin: 0 auto;
  padding: 28px 24px 48px;
}

.site-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 20px;
  background: var(--nf-surface);
  border: 1px solid var(--nf-border);
  border-radius: 14px;
}

.brand-logo {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-weight: 700;
  font-size: 16px;
}

.brand-mark {
  width: 12px;
  height: 12px;
  border-radius: 4px;
  background: linear-gradient(135deg, #38bdf8, #818cf8);
  display: inline-block;
}

.top-nav {
  display: flex;
  align-items: center;
  gap: 18px;
}

.nav-link {
  color: var(--nf-muted);
  text-decoration: none;
  font-size: 14px;
}

.nav-link:hover {
  color: var(--nf-text);
}

.hero-section {
  text-align: center;
  padding: 56px 24px 40px;
}

.hero-badge {
  display: inline-block;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.35);
  background: rgba(56, 189, 248, 0.12);
  color: var(--nf-accent);
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 18px;
}

.hero-title {
  margin: 0 0 16px;
  font-size: 38px;
  line-height: 1.25;
  letter-spacing: -0.02em;
}

.hero-subtitle {
  max-width: 660px;
  margin: 0 auto 28px;
  color: var(--nf-muted);
  font-size: 15px;
}

.hero-actions {
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: 12px;
}

.btn-primary,
.btn-secondary,
.btn-outline {
  border-radius: 10px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  padding: 10px 20px;
  transition: transform 0.15s ease, background-color 0.2s ease, border-color 0.2s ease;
}

.btn-primary {
  background: linear-gradient(135deg, var(--nf-accent), var(--nf-accent-strong));
  color: #ffffff;
  border: none;
}

.btn-primary:hover {
  transform: translateY(-1px);
}

.btn-secondary,
.btn-outline {
  background: rgba(15, 23, 42, 0.65);
  color: var(--nf-text);
  border: 1px solid var(--nf-border);
}

.btn-outline {
  padding: 7px 14px;
  font-size: 13px;
}

.cta-status {
  margin: 18px auto 0;
  font-size: 13px;
  color: var(--nf-accent);
}

.feature-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  margin-top: 12px;
}

.feature-card {
  background: var(--nf-surface);
  border: 1px solid var(--nf-border);
  border-radius: var(--nf-radius-lg);
  padding: 20px;
  transition: border-color 0.2s ease;
}

.feature-card.is-highlighted {
  border-color: var(--nf-accent);
}

.card-index {
  display: inline-block;
  font-size: 12px;
  font-weight: 700;
  color: var(--nf-accent);
  margin-bottom: 8px;
}

.card-title {
  margin: 0 0 8px;
  font-size: 17px;
}

.card-desc {
  margin: 0;
  font-size: 13px;
  color: var(--nf-muted);
}

.workflow-panel {
  margin-top: 24px;
  padding: 22px 24px;
  border-radius: var(--nf-radius-lg);
  background: var(--nf-surface);
  border: 1px solid var(--nf-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}

.workflow-heading {
  margin: 0 0 6px;
  font-size: 18px;
}

.workflow-text {
  margin: 0;
  font-size: 13px;
  color: var(--nf-muted);
}

.workflow-metrics {
  display: flex;
  gap: 12px;
}

.metric-pill {
  padding: 10px 16px;
  border-radius: 12px;
  border: 1px solid var(--nf-border);
  background: rgba(15, 23, 42, 0.55);
  min-width: 112px;
}

.metric-label {
  display: block;
  font-size: 11px;
  color: var(--nf-muted);
}

.metric-value {
  font-size: 18px;
  color: var(--nf-text);
}

.site-footer {
  margin-top: 32px;
  padding-top: 18px;
  border-top: 1px solid var(--nf-border);
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--nf-muted);
}

@media (max-width: 768px) {
  .feature-grid {
    grid-template-columns: 1fr;
  }
  .workflow-panel {
    flex-direction: column;
    align-items: flex-start;
  }
}
`

const SAAS_LANDING_JS = `document.addEventListener('DOMContentLoaded', () => {
  const statusEl = document.getElementById('cta-status')
  const primaryBtn = document.getElementById('primary-cta')
  const secondaryBtn = document.getElementById('secondary-cta')
  const navDemoBtn = document.getElementById('nav-demo-btn')
  const latencyEl = document.getElementById('metric-latency')
  const cards = Array.from(document.querySelectorAll('.feature-card'))

  let turboMode = false

  if (primaryBtn && statusEl) {
    primaryBtn.addEventListener('click', () => {
      statusEl.textContent = '工作台已激活：可切换至元素拾取模式点选任意区块调优'
    })
  }

  if (secondaryBtn && statusEl && latencyEl) {
    secondaryBtn.addEventListener('click', () => {
      turboMode = !turboMode
      latencyEl.textContent = turboMode ? '4 ms' : '12 ms'
      statusEl.textContent = turboMode
        ? '已切换至极致热注入对比模式（增量样式覆盖）'
        : '已恢复标准全量编译模式'
    })
  }

  if (navDemoBtn && statusEl) {
    navDemoBtn.addEventListener('click', () => {
      statusEl.textContent = '已记录产品演示请求，当前为本地交互沙箱环境'
    })
  }

  cards.forEach((card) => {
    card.addEventListener('click', () => {
      cards.forEach((item) => item.classList.remove('is-highlighted'))
      card.classList.add('is-highlighted')
    })
  })
})
`

const METRICS_DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>实时服务监控与指标看板</title>
  <link rel="stylesheet" href="styles/dashboard.css" />
</head>
<body>
  <div id="dashboard-shell" class="dashboard-shell">
    <header id="dashboard-topbar" class="dashboard-topbar">
      <div>
        <h1 id="dashboard-title" class="dashboard-title">服务观测指标看板</h1>
        <p id="dashboard-subtitle" class="dashboard-subtitle">多维度吞吐量、P95 延迟与流式推理成功率实时概览</p>
      </div>
      <div id="filter-toolbar" class="filter-toolbar" role="group" aria-label="时间窗口筛选">
        <button id="filter-today" type="button" class="filter-chip is-active" data-range="today">今日实时</button>
        <button id="filter-7d" type="button" class="filter-chip" data-range="7d">近 7 天</button>
        <button id="filter-30d" type="button" class="filter-chip" data-range="30d">近 30 天</button>
      </div>
    </header>

    <section id="kpi-grid" class="kpi-grid" aria-label="核心指标卡片">
      <article id="kpi-qps" class="kpi-card">
        <span class="kpi-label">请求总量</span>
        <strong id="val-requests" class="kpi-value">142,860</strong>
        <span class="kpi-delta positive">较上周期 +18.4%</span>
      </article>
      <article id="kpi-latency" class="kpi-card">
        <span class="kpi-label">首字延迟 P95</span>
        <strong id="val-latency" class="kpi-value">238 ms</strong>
        <span class="kpi-delta positive">较上周期 -14.2%</span>
      </article>
      <article id="kpi-success" class="kpi-card">
        <span class="kpi-label">响应成功率</span>
        <strong id="val-success" class="kpi-value">99.84%</strong>
        <span class="kpi-delta">SLA 稳定达标</span>
      </article>
      <article id="kpi-tokens" class="kpi-card">
        <span class="kpi-label">累计处理 Tokens</span>
        <strong id="val-tokens" class="kpi-value">18.6M</strong>
        <span class="kpi-delta">虚拟线程高并发稳态</span>
      </article>
    </section>

    <section id="traffic-panel" class="traffic-panel">
      <div class="panel-header">
        <h2 id="panel-heading" class="panel-heading">模型路由流量分布</h2>
        <span id="panel-range-label" class="panel-range-label">统计区间：今日实时</span>
      </div>
      <div id="bar-chart-list" class="bar-chart-list">
        <div class="bar-row">
          <span class="bar-name">DeepSeek-Flash</span>
          <div class="bar-track"><div class="bar-fill" style="width: 78%;"></div></div>
          <span class="bar-pct">78%</span>
        </div>
        <div class="bar-row">
          <span class="bar-name">DeepSeek-Reasoner</span>
          <div class="bar-track"><div class="bar-fill accent-alt" style="width: 54%;"></div></div>
          <span class="bar-pct">54%</span>
        </div>
        <div class="bar-row">
          <span class="bar-name">端侧隐私 RAG 检索</span>
          <div class="bar-track"><div class="bar-fill accent-green" style="width: 36%;"></div></div>
          <span class="bar-pct">36%</span>
        </div>
      </div>
    </section>
  </div>

  <script>
    (function () {
      const presets = {
        today: { label: '统计区间：今日实时', requests: '142,860', latency: '238 ms', success: '99.84%', tokens: '18.6M' },
        '7d': { label: '统计区间：近 7 天', requests: '964,120', latency: '251 ms', success: '99.79%', tokens: '124.2M' },
        '30d': { label: '统计区间：近 30 天', requests: '4,108,540', latency: '264 ms', success: '99.72%', tokens: '518.9M' }
      }
      const chips = document.querySelectorAll('.filter-chip')
      chips.forEach((chip) => {
        chip.addEventListener('click', () => {
          chips.forEach((item) => item.classList.remove('is-active'))
          chip.classList.add('is-active')
          const key = chip.getAttribute('data-range') || 'today'
          const data = presets[key] || presets.today
          document.getElementById('panel-range-label').textContent = data.label
          document.getElementById('val-requests').textContent = data.requests
          document.getElementById('val-latency').textContent = data.latency
          document.getElementById('val-success').textContent = data.success
          document.getElementById('val-tokens').textContent = data.tokens
        })
      })
    })()
  </script>
</body>
</html>
`

const METRICS_DASHBOARD_CSS = `* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  background: #0f172a;
  color: #f1f5f9;
}

.dashboard-shell {
  max-width: 1120px;
  margin: 0 auto;
  padding: 28px 24px 40px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.dashboard-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  padding: 18px 22px;
  background: rgba(30, 41, 59, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: 16px;
}

.dashboard-title {
  margin: 0 0 4px;
  font-size: 22px;
}

.dashboard-subtitle {
  margin: 0;
  font-size: 13px;
  color: #94a3b8;
}

.filter-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}

.filter-chip {
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(15, 23, 42, 0.6);
  color: #cbd5e1;
  border-radius: 8px;
  padding: 7px 14px;
  font-size: 13px;
  cursor: pointer;
}

.filter-chip.is-active {
  background: #0284c7;
  border-color: #38bdf8;
  color: #ffffff;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

.kpi-card {
  background: rgba(30, 41, 59, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: 14px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.kpi-label {
  font-size: 12px;
  color: #94a3b8;
}

.kpi-value {
  font-size: 26px;
  font-weight: 700;
  color: #f8fafc;
}

.kpi-delta {
  font-size: 12px;
  color: #94a3b8;
}

.kpi-delta.positive {
  color: #34d399;
}

.traffic-panel {
  background: rgba(30, 41, 59, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: 16px;
  padding: 20px 22px;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.panel-heading {
  margin: 0;
  font-size: 16px;
}

.panel-range-label {
  font-size: 12px;
  color: #94a3b8;
}

.bar-chart-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.bar-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.bar-name {
  width: 150px;
  font-size: 13px;
  color: #e2e8f0;
  flex-shrink: 0;
}

.bar-track {
  flex: 1;
  height: 10px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.7);
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #38bdf8, #2563eb);
}

.bar-fill.accent-alt {
  background: linear-gradient(90deg, #818cf8, #6366f1);
}

.bar-fill.accent-green {
  background: linear-gradient(90deg, #34d399, #059669);
}

.bar-pct {
  width: 44px;
  text-align: right;
  font-size: 13px;
  color: #cbd5e1;
}

@media (max-width: 820px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 520px) {
  .kpi-grid {
    grid-template-columns: 1fr;
  }
}
`

const VUE_PRICING_CARD_SFC = `<template>
  <div id="pricing-shell" class="pricing-shell">
    <header id="pricing-header" class="pricing-header">
      <div>
        <span class="badge">Vue 3 SFC 离线热编译演示</span>
        <h1 id="pricing-title" class="pricing-title">灵活透明的团队订阅方案</h1>
        <p class="pricing-subtitle">切换计费周期或增减席位，实时体验浏览器端 Vue 3 单文件组件响应式编译</p>
      </div>
      <div class="controls-bar">
        <button id="billing-toggle" type="button" class="billing-toggle" @click="toggleBilling">
          当前周期：{{ billingCycle === 'yearly' ? '按年计费（省 20%）' : '按月计费' }}
        </button>
        <div id="seat-stepper" class="seat-stepper">
          <button type="button" class="step-btn" @click="decreaseSeats">-</button>
          <span class="seat-label">{{ seatCount }} 席位</span>
          <button type="button" class="step-btn" @click="increaseSeats">+</button>
        </div>
      </div>
    </header>

    <section id="tier-grid" class="tier-grid">
      <article
        v-for="tier in tiers"
        :key="tier.id"
        :id="'tier-' + tier.id"
        class="tier-card"
        :class="{ 'is-selected': selectedTier === tier.id }"
      >
        <div class="tier-top">
          <h2 class="tier-name">{{ tier.name }}</h2>
          <span v-if="tier.tag" class="tier-tag">{{ tier.tag }}</span>
        </div>
        <p class="tier-desc">{{ tier.desc }}</p>
        <div class="tier-price-row">
          <strong class="tier-price">¥{{ calcTotal(tier.monthlyPrice) }}</strong>
          <span class="tier-unit">/ 月（{{ seatCount }} 席）</span>
        </div>
        <ul class="tier-features">
          <li v-for="feat in tier.features" :key="feat">{{ feat }}</li>
        </ul>
        <button type="button" class="cta-btn" @click="choosePlan(tier)">
          {{ selectedTier === tier.id ? '当前已选方案' : '选择此方案' }}
        </button>
      </article>
    </section>

    <p id="selection-banner" class="selection-banner">{{ statusText }}</p>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue'

const billingCycle = ref('yearly')
const seatCount = ref(5)
const selectedTier = ref('pro')
const statusText = ref('提示：点击方案卡片按钮或调节席位数量可验证响应式状态保留')

const tiers = [
  {
    id: 'starter',
    name: '基础协作版',
    tag: '',
    desc: '适合个人开发者与小型原型验证团队',
    monthlyPrice: 49,
    features: ['可视化盒模型即时调控', '最多 20 步快照回溯', '纯净单文件 HTML 导出'],
  },
  {
    id: 'pro',
    name: '专业智能体版',
    tag: '推荐主力',
    desc: '面向高效率全栈工程师与设计协同团队',
    monthlyPrice: 129,
    features: ['AI 结构化 Patch 防覆写协同', 'Vue 3 SFC 离线热编译预览', '无限本地工程与多文件导入'],
  },
  {
    id: 'enterprise',
    name: '企业私有化版',
    tag: 'SLA 保障',
    desc: '提供内网私有化部署与团队级规则审计',
    monthlyPrice: 289,
    features: ['私有模型网关直连', '自定义 CDN 依赖映射白名单', '专属安全与权限治理'],
  },
]

const discountRate = computed(() => (billingCycle.value === 'yearly' ? 0.8 : 1))

function calcTotal(unitPrice) {
  return Math.round(unitPrice * seatCount.value * discountRate.value)
}

function toggleBilling() {
  billingCycle.value = billingCycle.value === 'yearly' ? 'monthly' : 'yearly'
}

function decreaseSeats() {
  if (seatCount.value > 1) {
    seatCount.value -= 1
  }
}

function increaseSeats() {
  if (seatCount.value < 50) {
    seatCount.value += 1
  }
}

function choosePlan(tier) {
  selectedTier.value = tier.id
  const total = calcTotal(tier.monthlyPrice)
  statusText.value = '已选择「' + tier.name + '」，' + seatCount.value + ' 席位折后每月 ¥' + total
}
</script>

<style scoped>
.pricing-shell {
  max-width: 1020px;
  margin: 0 auto;
  padding: 32px 24px 44px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  color: #e2e8f0;
  background: #0b1120;
  min-height: 100vh;
  box-sizing: border-box;
}

.pricing-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 24px;
}

.badge {
  display: inline-block;
  padding: 4px 12px;
  border-radius: 999px;
  font-size: 12px;
  color: #38bdf8;
  background: rgba(56, 189, 248, 0.14);
  border: 1px solid rgba(56, 189, 248, 0.32);
  margin-bottom: 10px;
}

.pricing-title {
  margin: 0 0 6px;
  font-size: 26px;
  color: #f8fafc;
}

.pricing-subtitle {
  margin: 0;
  font-size: 13px;
  color: #94a3b8;
}

.controls-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.billing-toggle {
  padding: 8px 14px;
  border-radius: 10px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 165, 233, 0.15);
  color: #e0f2fe;
  font-size: 13px;
  cursor: pointer;
}

.seat-stepper {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: rgba(30, 41, 59, 0.8);
}

.step-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: rgba(15, 23, 42, 0.8);
  color: #f8fafc;
  cursor: pointer;
}

.seat-label {
  font-size: 13px;
  min-width: 58px;
  text-align: center;
}

.tier-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.tier-card {
  background: rgba(30, 41, 59, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 16px;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tier-card.is-selected {
  border-color: #38bdf8;
  box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.35);
}

.tier-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.tier-name {
  margin: 0;
  font-size: 18px;
  color: #f8fafc;
}

.tier-tag {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.16);
  color: #38bdf8;
}

.tier-desc {
  margin: 0;
  font-size: 13px;
  color: #94a3b8;
}

.tier-price-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.tier-price {
  font-size: 28px;
  color: #f8fafc;
}

.tier-unit {
  font-size: 12px;
  color: #94a3b8;
}

.tier-features {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  color: #cbd5e1;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}

.cta-btn {
  margin-top: 6px;
  padding: 10px 14px;
  border-radius: 10px;
  border: none;
  background: #0284c7;
  color: #ffffff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.selection-banner {
  margin: 20px 0 0;
  padding: 12px 16px;
  border-radius: 10px;
  background: rgba(30, 41, 59, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.22);
  font-size: 13px;
  color: #7dd3fc;
}

@media (max-width: 768px) {
  .tier-grid {
    grid-template-columns: 1fr;
  }
}
</style>
`

export const STUDIO_TEMPLATES: StudioTemplatePreset[] = [
  {
    id: 'saas-landing',
    name: 'SaaS 产品落地页（多文件）',
    description: '包含 index.html、styles/main.css、styles/tokens.css 与 scripts/app.js，演示相对路径依赖内联。',
    entryFile: 'index.html',
    files: [
      { path: 'index.html', content: SAAS_LANDING_HTML, kind: 'html', updatedAt: 0 },
      { path: 'styles/tokens.css', content: SAAS_LANDING_TOKENS_CSS, kind: 'css', updatedAt: 0 },
      { path: 'styles/main.css', content: SAAS_LANDING_MAIN_CSS, kind: 'css', updatedAt: 0 },
      { path: 'scripts/app.js', content: SAAS_LANDING_JS, kind: 'js', updatedAt: 0 },
    ],
  },
  {
    id: 'metrics-dashboard',
    name: '指标监控看板（Flex / Grid）',
    description: '包含响应式栅格卡片与工具栏容器，适合体验父容器流式排版调节与多节点拾取。',
    entryFile: 'index.html',
    files: [
      { path: 'index.html', content: METRICS_DASHBOARD_HTML, kind: 'html', updatedAt: 0 },
      { path: 'styles/dashboard.css', content: METRICS_DASHBOARD_CSS, kind: 'css', updatedAt: 0 },
    ],
  },
  {
    id: 'vue-pricing-card',
    name: 'Vue 3 SFC 定价卡（离线热编译）',
    description: '单文件 app.vue（script setup + template + style scoped），演示离线浏览器端 Vue 编译。',
    entryFile: 'app.vue',
    files: [{ path: 'app.vue', content: VUE_PRICING_CARD_SFC, kind: 'vue', updatedAt: 0 }],
  },
]

export function getStudioTemplateById(id: StudioTemplateId): StudioTemplatePreset {
  return STUDIO_TEMPLATES.find((tpl) => tpl.id === id) ?? STUDIO_TEMPLATES[0]
}

export function cloneTemplateFiles(id: StudioTemplateId): StudioVirtualFile[] {
  const tpl = getStudioTemplateById(id)
  const now = Date.now()
  return tpl.files.map((file) => ({
    ...file,
    updatedAt: now,
  }))
}
