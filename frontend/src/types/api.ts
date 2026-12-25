/**
 * XCWeb 前后端架构与接口契约强类型定义 (Frozen Contract v1.0)
 * 严格对齐 docs/API_CONTRACT.md 与 docs/PRD.md，严禁使用 any。
 */

export type UserRole = 'guest' | 'user' | 'admin' | 'dev'

export type ThemeMode = 'dark' | 'light' | 'incognito'

export type MessageRole = 'user' | 'assistant' | 'system'

export interface UserInfo {
  id: number
  username: string
  nickname?: string | null
  email?: string | null
  role: UserRole
  loginCount?: number | null
  createdAt?: string
}

export interface GuestSession {
  token: string
  guestId: string
  fingerprintHash: string
  role: 'guest'
  expiresAt: number
}

export interface AuthResponse {
  token: string
  user: UserInfo
}

export interface QuotaDimensions {
  guestUsed: number
  guestLimit: number
  fingerprintUsed: number
  fingerprintLimit: number
  ipUsed: number
  ipLimit: number
}

export interface QuotaStatus {
  role: UserRole
  used: number
  limit: number
  unlimited: boolean
  tokensUsedToday: number
  contextTokenLimit: number
  resetAt: string
  resetInSeconds: number
  dimensions?: QuotaDimensions
}

export type Quota = QuotaStatus

export interface MeResponse {
  user: UserInfo
  quota: QuotaStatus
}

export interface QuotaExceededError {
  code: 'QUOTA_EXCEEDED'
  role: UserRole
  used: number
  limit: number
  resetAt: string
  message: string
}

export interface ContextTooLongError {
  code: 'CONTEXT_TOO_LONG'
  role: UserRole
  estimatedTokens: number
  limit: number
  message: string
}

export interface ModelInfo {
  id: string
  upstreamModelId?: string
  name: string
  provider: string
  description: string
  supportsThinking: boolean
  enabled: boolean
  isDefault: boolean
  isMock: boolean
  isPrivate?: boolean
  isOwner?: boolean
  canManage?: boolean
  ownerUserId?: number | null
  keyConfigured?: boolean
  baseUrl?: string
  apiKey?: string
  hasApiKey?: boolean
}

export interface ModelConnectivityTestResult {
  ok: boolean
  statusCode: number
  latencyMs: number
  message: string
}

export interface AdminModelInfo extends ModelInfo {
  keyConfigured: boolean
}

export interface EncryptedEnvKeyItem {
  varName: string
  provider: string
  baseUrl: string
  maskedKey: string
  encryptedToken: string
  cipherPreview: string
}

export interface ImportEnvResponse {
  success: boolean
  consentGranted: boolean
  detectedVariables: string[]
  encryptedEnvKeys?: EncryptedEnvKeyItem[]
  updatedCount: number
  message: string
  models: AdminModelInfo[]
}

export interface ModelUpdatePayload {
  modelId?: string
  id?: string
  name?: string
  provider?: string
  baseUrl?: string
  apiKey?: string
  description?: string
  supportsThinking?: boolean
  enabled?: boolean
  isDefault?: boolean
  clearApiKey?: boolean
}

export interface ModelsListResponse {
  defaultModel: string
  allExternalKeysMissing: boolean
  allowUserEnvImport?: boolean
  models: ModelInfo[]
}

export interface AdminModelUpdatePayload {
  modelId: string
  enabled: boolean
  isDefault: boolean
}

export type AgentPhase = 'plan' | 'tool' | 'observation' | 'synthesis'

export interface AgentStep {
  stepId: string
  phase: AgentPhase
  title: string
  toolName: string
  status: 'running' | 'completed' | 'error'
  input: string
  output: string
  durationMs: number
}

export interface RagChunk {
  index: number
  docName: string
  chunkId: string
  content: string
  score: number
  startOffset?: number
  endOffset?: number
}

export type ImageDetailLevel = 'auto' | 'low' | 'high' | 'original'

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: ImageDetailLevel } }
  | { type: 'file'; file_id: string }

export type ChatMessageContent = string | ContentBlock[]

export interface Attachment {
  id: string
  name: string
  size: number
  type: string
  content?: string
  chunksCount?: number
  isImage?: boolean
  dataUrl?: string
  detail?: ImageDetailLevel
  width?: number
  height?: number
}

export interface SSEMetaEvent {
  requestId: string
  model: string
  provider: string
  mock: boolean
  fallbackReason?: string | null
}

export interface SSEDeltaEvent {
  delta: string
}

export interface SSEUsageEvent {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimated: boolean
  mock: boolean
}

export interface SSEErrorEvent {
  code: string
  message: string
}

export interface SSEDoneEvent {
  finishReason: string
  latencyMs: number
}

export interface MessageVersion {
  versionId: string
  content: string
  thinkingContent?: string | null
  thinkingDurationMs?: number
  agentSteps?: AgentStep[]
  ragCitations?: RagChunk[]
  model?: string
  isMock?: boolean
  fallbackReason?: string | null
  finishReason?: string
  usage?: SSEUsageEvent
  createdAt: number
}

export interface Message {
  id: string
  conversationId: string
  role: MessageRole
  kind?: 'ask_reply'
  content: string
  thinkingContent?: string | null
  thinkingDurationMs?: number
  isThinking?: boolean
  isStreaming?: boolean
  isRetrying?: boolean
  attachments?: Attachment[]
  attachmentsJson?: string
  versions?: MessageVersion[]
  versionsJson?: string
  currentVersionIndex?: number
  agentSteps?: AgentStep[]
  ragCitations?: RagChunk[]
  model?: string
  isMock?: boolean
  fallbackReason?: string | null
  finishReason?: string
  usage?: SSEUsageEvent
  createdAt: number
}

export interface Conversation {
  id: string
  title: string
  model: string
  createdAt: number
  updatedAt: number
  isIncognito?: boolean
  messages: Message[]
}

export interface UserSettings {
  systemPrompt: string
  theme: ThemeMode
  defaultModel: string
  enableThinking: boolean
  enableAgent: boolean
  enableCardMode?: boolean
  disabledSkills?: string[]
  updatedAt?: number
}

export type SkillScope = 'chat' | 'ui_studio'

export interface SkillCatalogItem {
  id: string
  title: string
  description: string
  scope: SkillScope
  version: string
  locked: boolean
  alwaysOn: boolean
  requiresCardMode: boolean
  triggers: string[]
  deepTriggers: string[]
  referenceNames: string[]
}

export interface SkillDetailResponse extends SkillCatalogItem {
  body: string
  references: Record<string, string>
}

export interface SyncSettingsResponse {
  settingsJson: string
  updatedAt: number
}

export interface SyncConversationResponse {
  status: 'synced' | 'server_newer'
  conversation?: Conversation
}

export interface QuotaOverview {
  totalCallsToday: number
  totalTokensToday: number
  activeUsersToday: number
  activeGuestsToday: number
  roleDistribution: Array<{
    role: UserRole
    calls: number
    tokens: number
  }>
  topIdentifiers: Array<{
    identifier: string
    role: UserRole
    calls: number
    tokens: number
  }>
  dailyTrend: Array<{
    date: string
    calls: number
    tokens: number
  }>
}

export interface DevMetrics {
  totalRequests: number
  avgLatencyMs: number
  mockFallbackRate: number
  throughputSeries: Array<{
    timestamp: string
    requestsPerMin: number
    tokensPerMin: number
  }>
  tokenHeatmap: Array<[number, number, number]>
  modelDistribution: Array<{
    model: string
    count: number
    tokens: number
  }>
}

export interface RequestLogItem {
  id: number
  identifier: string
  model: string
  isMock: boolean
  promptTokens: number
  completionTokens: number
  totalTokens?: number
  latencyMs: number
  status: string
  createdAt: number
}

export interface CustomTool {
  id: string
  name: string
  title: string
  description: string
  paramsHint: string
  handlerCode: string
  enabled: boolean
  isPublic?: boolean
  isOwner?: boolean
  canManage?: boolean
  ownerUserId?: number | null
  createdBy?: string
  createdAt?: number
}

export interface ChatCompletionRequest {
  conversationId: string
  scope?: SkillScope
  disabledSkills?: string[]
  model: string
  messages: Array<{
    role: MessageRole
    content: ChatMessageContent
  }>
  enableThinking: boolean
  enableAgent: boolean
  enableCardMode?: boolean
  ragContext?: RagChunk[]
  customTools?: Array<{
    name: string
    title: string
    description: string
    paramsHint: string
  }>
  temperature?: number
}
