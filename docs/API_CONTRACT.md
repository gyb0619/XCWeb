# XCWeb 前后端架构与接口契约规范（v2.0.0）

> 本契约依据现行 `backend/src/main/java/com/xcweb/controller/` 与 `XCWeb-Submission/` 全部 11 个控制器及 `frontend/src/types/api.ts` 同步校准（历史 `v1.0` 冻结版另存归档于 `XCWeb/1_代码仓库与演进记录/1.2_AI对话历史与Prompt快照/03-frozen-api-contract.md`）。

---

## 1. 工程与端口约定

- **主工程（公网版）**：后端 `backend/`（Spring Boot `4.1.1`，JDK `21`，默认端口 `8080`，`XCWEB_AUTH_MODE=s2s_iam`，含 ICP 备案页脚）；前端开发端口 `5173`（Vite 代理 `/api`）。
- **独立上交版（`XCWeb-Submission/`）**：默认 `XCWEB_AUTH_MODE=local`，联调端口 `18888`（独立复现包 `start.bat` 为 `8080`），不含 ICP 备案页脚，默认开启 `XCWEB_ALLOW_USER_ENV_IMPORT=true`。
- **数据库**：SQLite 嵌入式（`WAL` 模式 + `busy_timeout=30000` + 启动自动幂等热迁移）。

---

## 2. 鉴权请求头与角色矩阵

| 请求头 | 适用角色 | 说明 |
| :--- | :--- | :--- |
| `Authorization` | 全部已鉴权请求 | `Bearer <token>`（正式账号 7 天 JWT；游客 30 天 HMAC 匿名令牌；严禁 `guest_offline_` 与裸 `demo_jwt_*` 伪造令牌） |
| `X-Fingerprint` | 游客必传 | 浏览器指纹 SHA-256 哈希，与匿名令牌内嵌指纹绑定校验 |

四级角色：`guest`（10 次/日、同 IP 30 次/日、4K 上下文）、`user`（50 次/日、16K 上下文）、`admin`（不限额）、`dev`（不限额）。注册接口强制分配 `user` 角色，用户名/邮箱采用 `LOWER()` 大小写不敏感去重。

---

## 3. RESTful API 控制器全量契约

### 3.1 认证接口（`AuthController` · `/api/auth`）

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/mode` | 公开 | 返回 `authMode`（`local` / `s2s_iam`）、`requiresEmailCode`、`allowDemoSwitch` |
| `POST` | `/api/auth/guest` | 公开 | 上报 `fingerprintHash` 签发匿名令牌（同指纹/IP 日签发上限 `5`，超限 `429 TOKEN_ISSUE_LIMIT_EXCEEDED`） |
| `POST` | `/api/auth/register` | 公开 | 注册普通用户（`local` 免验证码；`s2s_iam` 需邮箱验证码） |
| `POST` | `/api/auth/login` | 公开 | 用户名或邮箱登录，返回 `{ token, user }` |
| `POST` | `/api/auth/send-code` | 公开 | `s2s_iam` 模式发送邮箱验证码（`local` 返回 `400 UNSUPPORTED_IN_LOCAL_MODE`） |
| `POST` | `/api/auth/reset-password` | 公开 | `s2s_iam` 模式通过验证码重置密码 |
| `POST` | `/api/auth/refresh-token` | 公开 | `s2s_iam` 模式续期访问令牌 |
| `POST` | `/api/auth/demo-switch` | 公开 | 仅 `local` 且 `allow-demo-switch=true` 时签发真实演示角色 JWT；公网 `s2s_iam` 强制禁用 |
| `GET` | `/api/auth/me` | 已鉴权 | 返回当前用户与配额信息 |

### 3.2 配额接口（`QuotaController` · `/api/quota`）

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/quota/status` | 全部角色 | 返回今日已用次数、上限、`tokensUsedToday`、`contextTokenLimit`、重置时间及游客三维度明细 |

超限错误：`429 QUOTA_EXCEEDED`、`413 CONTEXT_TOO_LONG`（预检拦截，不扣除当日调用次数）。

### 3.3 模型管理接口（`ModelController` · `/api/models`）

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/models` | 公开 | 返回当前可见已启用模型（含本人私有模型，**不返回 `apiKey` 字段**）、`defaultModel`、`allExternalKeysMissing`、`allowUserEnvImport` |
| `GET` | `/api/models/proxy-usage` | 公开/已鉴权 | 查询 Proxy-API 网关 `/v1/usage` 实时日用量与剩余 Token |
| `GET` | `/api/models/manage` | `USER/ADMIN/DEV` | 返回公共模型与本人私有模型（管理员见全部，仅可管理者返回脱敏 `apiKey` 与 `baseUrl`） |
| `POST` | `/api/models` | `USER/ADMIN/DEV` | 新增模型；普通用户强制落盘为私有（`owner_user_id = userId`，存储键 `u<userId>__<rawId>`），管理员新增公共模型；支持 `ENC_ENV:` 令牌（非管理员强制校验官方域名或 `<PREFIX>_BASE_URL`）；DB 内以 `ENC_DB_V1:` AES-GCM 加密存储 |
| `POST` | `/api/models/test` | `USER/ADMIN/DEV` | 连通性探测（`Redirect.NEVER`、5s 超时、DNS 解析拦截回环/私网/云元数据 SSRF，受 `XCWEB_ALLOW_PRIVATE_MODEL_URLS` 控制） |
| `PUT` | `/api/models` & `/api/models/{*modelId}` | `USER/ADMIN/DEV` | 修改本人私有模型（管理员可改公共模型），支持 `clearApiKey: true` 清空已存密钥；非管理员改 `isDefault` 不生效 |
| `DELETE` | `/api/models` & `/api/models/{*modelId}` | `USER/ADMIN/DEV` | 删除本人私有模型（管理员可删公共模型） |
| `POST` | `/api/models/restore-presets` | `ADMIN` | 恢复系统内置预设模型 |
| `GET` | `/api/models/env-keys` | `USER/ADMIN/DEV` | 获取内存中已授权暂存的 `ENC_ENV:` 密钥列表（当 `allowUserEnvImport=false` 时非管理员返回 `403`） |
| `POST` | `/api/models/import-env` | `USER/ADMIN/DEV` | 入参 `{ consent: true }`（否则 `400 CONSENT_REQUIRED`）；非管理员仅返回 `encryptedEnvKeys` 且 `updatedCount=0`，不修改全局 `model_states` 或全局 `ProviderConfig` |

### 3.4 核心流式对话接口（`ChatController` · `/api/chat`）

- **`POST /api/chat/completions`**（全部角色，`text/event-stream;charset=UTF-8`）
  - 入参支持 `conversationId`、`model`（严格校验私有模型归属权，无权返回 `403` 并自动将 `upstreamModelId` 发往上游）、`messages`（支持纯文本与 DeepSeek Vision 多模态 `image_url` 内容块）、`enableThinking`、`enableAgent`、`enableCardMode`、`disabledSkills`、`ragContext`、`temperature`。
  - SSE 事件：`meta`、`agent_step`、`thinking`、`content`、`usage`、`error`、`done`（如实透传 `finishReason: "length"` 或断流 `interrupted` 供前端一键续写）。
  - 私有/自定义模型支持读取 `ENC_DB_V1:` 解密密钥直连；无密钥或上游不可达时降级至 `Built-in Cognitive Mock Core`（`mock: true`）。

### 3.5 云端同步接口（`SyncController` · `/api/sync`，限正式用户）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/sync/conversations?since=0` | 按 `updated_at > since` 增量拉取本人会话与消息 |
| `POST` | `/api/sync/conversations` | 上报/更新会话（`updatedAt` 时间戳冲突仲裁：`synced` / `server_newer`） |
| `DELETE` | `/api/sync/conversations/{id}` | 删除本人云端会话 |
| `GET` / `PUT` | `/api/sync/settings` | 获取/更新本人偏好（含 `systemPrompt` 用户附加指令、`theme`、`defaultModel`、`enableThinking`、`enableAgent`、`enableCardMode`、`disabledSkills`） |

### 3.6 自定义工具工坊接口（`CustomToolController` · `/api/tools`）

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/tools` | 已鉴权 | 按可见性返回共享工具（含历史旧数据）与本人私有工具，附带 `isPublic`、`canManage` |
| `POST` | `/api/tools` | `USER/ADMIN/DEV` | 新增/更新工具，默认 `isPublic: false`（仅自己可见），禁止游客写入 |
| `DELETE` | `/api/tools/{id}` | `USER/ADMIN/DEV` | 仅工具创建者或管理员可删除 |

### 3.7 每日灵感轮播接口（`SuggestionController` · `/api/suggestions`）

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/suggestions` | 公开/已鉴权 | 获取共享自定义灵感列表 |
| `POST` | `/api/suggestions` | `USER/ADMIN/DEV` | 添加灵感文案（游客 `403`，未登录 `401`） |
| `DELETE` | `/api/suggestions/{id}` | `USER/ADMIN/DEV` | 删除灵感文案（游客 `403`） |

### 3.8 独立 Skills 目录接口（`SkillController` · `/api/skills`）

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/skills` | 公开/已鉴权 | 返回 `skills/*/SKILL.md` 注册目录（含 `id`、`title`、`description`、`scope`、`version`、`locked`、`alwaysOn`、`triggers`、`referenceNames`） |
| `GET` | `/api/skills/{id}` | 公开/已鉴权 | 返回指定 Skill 完整正文与 `references/*.md` 内容 |

### 3.9 C++ 编译执行沙箱接口（`SandboxController` · `/api/sandbox/cpp`）

| 方法 | 路径 | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/sandbox/cpp/status` | 已鉴权 | 查询编译器/容器可用状态与限额 |
| `POST` | `/api/sandbox/cpp/run` | 已鉴权 | 隔离临时目录编译并运行 C++ 代码（编译阶段 `stripEnv=true`、并发限流、源码/输出 64KB 上限、8s 编译 / 3s 运行超时） |

### 3.10 管理员与开发者接口

- **`AdminController` (`/api/admin`，限 `ADMIN`)**：`GET /api/admin/models`、`PUT /api/admin/models`、`PUT /api/admin/models/{*modelId}`、`GET /api/admin/quota/overview`。
- **`DevController` (`/api/dev`，限 `DEV`)**：`GET /api/dev/metrics`（7x24h 热力图、吞吐曲线、延迟与 Mock 率）、`GET /api/dev/requests?limit=50`（脱敏审计日志）。

---

## 4. 统一错误语义

- `400`：`CONSENT_REQUIRED`、`INVALID_BASE_URL`、`INVALID_ENV_TOKEN`、`UNSUPPORTED_IN_LOCAL_MODE`
- `401`：`INVALID_TOKEN` / 未携带有效凭据（前端严格区分 `401` 与 `403`，避免无权操作误将正式用户降级为游客）
- `403`：`FORBIDDEN`、`FINGERPRINT_MISMATCH`、`MODEL_OWNERSHIP_ERROR`
- `409`：`USER_ALREADY_EXISTS`、`MODEL_ALREADY_EXISTS`
- `413`：`CONTEXT_TOO_LONG`（不扣配额）
- `429`：`QUOTA_EXCEEDED`、`TOKEN_ISSUE_LIMIT_EXCEEDED`
- `500`：通用脱敏错误体，不回显 `ex.getMessage()` 与堆栈信息
