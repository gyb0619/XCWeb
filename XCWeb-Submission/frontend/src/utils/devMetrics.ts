import type { DevMetrics, RequestLogItem } from '../types/api'

interface RawDevMetricsSummary {
  totalRequests?: number
  avgLatencyMs?: number
  mockFallbackRate?: number
}

interface RawModelStat {
  model?: string
  count?: number
  requests?: number
  tokens?: number
  totalTokens?: number
}

export interface RawDevMetricsPayload {
  summary?: RawDevMetricsSummary
  totalRequests?: number
  avgLatencyMs?: number
  mockFallbackRate?: number
  throughputSeries?: DevMetrics['throughputSeries']
  tokenHeatmap?: Array<[number, number, number]>
  modelDistribution?: RawModelStat[]
}

function toFiniteNumber(val: unknown, fallback = 0): number {
  const num = Number(val)
  return Number.isFinite(num) ? num : fallback
}

/**
 * 将最近请求日志按小时聚合成吞吐序列，确保后端未单独下发 throughputSeries 时仍可真实可视化。
 */
function buildThroughputFromLogs(
  logs: RequestLogItem[],
  fallbackSeries: DevMetrics['throughputSeries'],
): DevMetrics['throughputSeries'] {
  if (!Array.isArray(logs) || logs.length === 0) {
    return fallbackSeries
  }

  const buckets = new Map<string, { requestsPerMin: number; tokensPerMin: number; order: number }>()
  for (const item of logs) {
    const rawTs = toFiniteNumber(item.createdAt, 0)
    if (rawTs <= 0) continue
    const dt = new Date(rawTs)
    const hourKey = `${String(dt.getHours()).padStart(2, '0')}:00`
    const tokens =
      toFiniteNumber(item.totalTokens, -1) >= 0
        ? toFiniteNumber(item.totalTokens, 0)
        : toFiniteNumber(item.promptTokens, 0) + toFiniteNumber(item.completionTokens, 0)
    const prev = buckets.get(hourKey)
    if (prev) {
      prev.requestsPerMin += 1
      prev.tokensPerMin += tokens
    } else {
      buckets.set(hourKey, {
        requestsPerMin: 1,
        tokensPerMin: tokens,
        order: dt.getTime(),
      })
    }
  }

  if (buckets.size === 0) {
    return fallbackSeries
  }

  return Array.from(buckets.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .slice(-12)
    .map(([timestamp, stats]) => ({
      timestamp,
      requestsPerMin: stats.requestsPerMin,
      tokensPerMin: stats.tokensPerMin,
    }))
}

/**
 * 统一归一化后端 `/api/dev/metrics` 响应（嵌套 summary + requests/totalTokens 字段）
 * 与前端预设平铺结构，防止字段缺省触发 `toLocaleString` 运行时异常。
 */
export function normalizeDevMetrics(
  raw: RawDevMetricsPayload | null | undefined,
  requestLogs: RequestLogItem[],
  fallback: DevMetrics,
): DevMetrics {
  if (!raw || typeof raw !== 'object') {
    return fallback
  }

  const summary = raw.summary && typeof raw.summary === 'object' ? raw.summary : undefined
  const totalRequests = toFiniteNumber(
    summary?.totalRequests ?? raw.totalRequests,
    fallback.totalRequests,
  )
  const avgLatencyMs = toFiniteNumber(
    summary?.avgLatencyMs ?? raw.avgLatencyMs,
    fallback.avgLatencyMs,
  )

  let mockFallbackRate = fallback.mockFallbackRate
  if (summary && summary.mockFallbackRate !== undefined) {
    // 后端 summary.mockFallbackRate 范围为 0~100（百分比数值），前端模板按 0~1 比例乘以 100 渲染
    mockFallbackRate = Math.max(0, Math.min(1, toFiniteNumber(summary.mockFallbackRate, 0) / 100))
  } else if (raw.mockFallbackRate !== undefined) {
    const flatRate = toFiniteNumber(raw.mockFallbackRate, fallback.mockFallbackRate)
    mockFallbackRate = flatRate > 1 ? Math.min(1, flatRate / 100) : Math.max(0, flatRate)
  }

  const rawDistribution = Array.isArray(raw.modelDistribution) ? raw.modelDistribution : null
  const modelDistribution = rawDistribution
    ? rawDistribution.map((item) => ({
        model: String(item.model || 'unknown'),
        count: toFiniteNumber(item.count ?? item.requests, 0),
        tokens: toFiniteNumber(item.tokens ?? item.totalTokens, 0),
      }))
    : fallback.modelDistribution

  const tokenHeatmap =
    Array.isArray(raw.tokenHeatmap) && raw.tokenHeatmap.length > 10
      ? raw.tokenHeatmap
      : fallback.tokenHeatmap

  const throughputSeries =
    Array.isArray(raw.throughputSeries) && raw.throughputSeries.length > 0
      ? raw.throughputSeries
      : buildThroughputFromLogs(requestLogs, fallback.throughputSeries)

  return {
    totalRequests,
    avgLatencyMs,
    mockFallbackRate,
    throughputSeries,
    tokenHeatmap,
    modelDistribution,
  }
}
