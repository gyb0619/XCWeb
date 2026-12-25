# XCWeb

> **智启未来 · Xiude & CaYPt 联合研发 AI 对话、可视化 UI 工坊与智能体平台**  
> **Electric Cyber Blue 视觉系统 · UI Studio 可视化改页 · DeepSeek Vision · 独立 Skills 体系 · 多租户安全隔离**

| 维度 | 规格详情 |
| :--- | :--- |
| **产品名称** | XCWeb（`X` = Xiude，`C` = CaYPt，协同共创 AI-Native Web 平台） `v2.0.0` |
| **前端技术栈** | Vue 3.5 (`^3.5.13`) + TypeScript (`~5.6.3`) + Vite 6 (`^6.0.5`) + Tailwind CSS 3.4 + Pinia 2.3 + ECharts 5.5 + Marked 15 + Highlight.js 11.10 |
| **后端技术栈** | Spring Boot `4.1.1` + JDK `21`（Virtual Threads）+ Spring Security + WebFlux (`WebClient`) + Spring JDBC |
| **数据库引擎** | SQLite 嵌入式数据库（`WAL` 高并发日志模式 + `busy_timeout=30000` + 幂等热迁移建表） |
| **视觉设计系统** | 科技深邃蓝（Electric Cyber Blue：`#2563EB` -> `#3B82F6` -> `#06B6D4`），支持暗黑 / 明亮 / 无痕三种主题；UI 工坊独立灰阶画布 |
| **双版本形态** | 主工程公网版（`8080`，默认 `s2s_iam` 登录中心，含合规 ICP 备案页脚）；独立上交版（`18888`，默认 `local` 自包含认证，不含 ICP 备案） |
| **代码仓库** | `https://github.com/gyb0619/XCWeb.git` |
| **公网在线演示** | `xcweb.caypt.com`（评审测试账号：`ChuanZhiBei_Account_2026@caypt.com` / 密码详见提交压缩包或评审材料，**该账号将于 2027 年 3 月 1 日失效**） |

---

## 1. 产品背景与核心定位

XCWeb 面向高校教学、科研探索与前端工程实践，解决传统大模型 Web 套壳应用在**交互扁平、多租户安全、可视化改页、代码可运行验证、技能解耦扩展**与**零依赖开箱复现**等方面的痛点，形成完整的 AI-Native Web 工程闭环。

---

## 2. 系统总体架构

```mermaid
graph TD
    subgraph Client["XCWeb Frontend (Vue 3.5 + TS + Pinia + Vite 6)"]
        AuthUI["AuthOverlay + NeuralCanvas 神经突触粒子场（无快捷切角色）"]
        ChatUI["AI 对话工作台 (ThinkingBlock 自动折叠 / AskUserDock / CodeSandbox 原位编辑)"]
        VisionRAG["DeepSeek Vision 多模态上传 + 端侧轻量 RAG (原文零上传)"]
        UIStudio["XCWeb UI 工坊 (#/ui-studio, 灰阶画布 + SFC 离线编译 + 盒模型 + AI Patch)"]
        Modals["AI 模型管理 / 自定义工具工坊 / 设置与独立 Skills 目录 / Admin / Dev Console"]
        IDB[("IndexedDB + LocalStorage (对话与 UI 工坊快照栈)")]
    end

    subgraph Server["XCWeb Backend (Spring Boot 4.1.1 + JDK 21 Virtual Threads)"]
        Security["JwtAuthenticationFilter + SecurityConfig (拒绝伪造令牌)"]
        ModelSvc["ModelService (私有隔离 / ENC_DB_V1 加密 / ENC_ENV 防外带 / SSRF 探活)"]
        SkillSvc["SkillRegistryService (6 个独立 SKILL.md 动态注册)"]
        StreamSvc["ChatStreamService (SSE 拆分 / Vision / length 续写 / Mock 降级)"]
        QuotaSvc["QuotaService (413 预检不扣次 / 429 多维原子限流)"]
        CppSvc["CppSandboxService (临时目录 + 编译 stripEnv + 超时限额)"]
        SQLite[("SQLite WAL (xcweb.db)")]
    end

    subgraph Upstream["上游网关与可选直连"]
        Proxy["Proxy-API 动态令牌网关 (deepseekaiapi.caypt.com/v1)"]
        Direct["官方直连/用户私有模型端点 (上交版优先读取环境变量直连)"]
        Mock["Built-in Cognitive Mock Core (离线无 Key 自动兜底)"]
    end

    AuthUI --> Security
    ChatUI --> StreamSvc
    UIStudio --> StreamSvc
    Modals --> ModelSvc
    Modals --> SkillSvc
    ChatUI <--> IDB
    UIStudio <--> IDB
    Security --> QuotaSvc --> StreamSvc
    StreamSvc --> Proxy
    StreamSvc --> Direct
    StreamSvc -.-> Mock
    ModelSvc --> SQLite
    QuotaSvc --> SQLite
    CppSvc --> Security
```

---

## 3. v2.0.0 核心新增与升级能力

1. **XCWeb UI Studio 可视化改页工坊（`#/ui-studio`）**：
   - 支持 HTML/CSS/JS 多文件目录导入、对话代码块一键导入与 3 套内置模板；
   - 四态依赖解析（`resolved_local`、`resolved_cdn`、`compiled_sfc`、`missing_external`）与独立分块 Vue 3 SFC 浏览器离线编译（`vendor-vue-browser-compiler`）；
   - 灰阶工作台与单行 TopBar 工具栏、场景/模态框切换、隔离 iframe 检查器（严禁 `allow-same-origin`，强校验 `event.source` 与 `bridgeToken`）、流式盒模型调参、保图标改字、元素接口调用分析；
   - `xc-ui-patch` 原子补丁协同、Unified Diff 行级对比、40 步 Undo/Redo 历史栈、非模态高亮引导与纯净源码导出。
2. **DeepSeek Vision 多模态图像理解**：
   - 支持拖拽、粘贴与上传 `JPEG / PNG / GIF / WebP` 图片，魔数校验、安全 `data URL` 过滤、`detail` 精度选择与图像 Token 预估。
3. **独立 Skills 注册体系与三层偏好隔离**：
   - 服务端 `backend/src/main/resources/skills/` 独立维护 6 个 `SKILL.md`（`markdown_format`、`code_block_protocol`、`html_card`、`html_page`、`ask_user`、`ui_studio_patch`），按 `chat` / `ui_studio` 作用域通过 `GET /api/skills` 暴露，前端设置弹窗展示目录并隔离用户个性化附加指令。
4. **代码沙箱与对话体验增强**：
   - `ThinkingBlock` 思考完成自动折叠；新增 `:code` 程序代码标注协议（非代码文本如 `text` 保持只读）；可运行代码支持铅笔展开原位编辑并「运行并保存」云端同步；对话下方统一纵向文件列表卡片与复制/重新生成操作栏。
5. **模型切换与精简「AI 模型管理」页**：
   - 修复 `fetchModels()` 静默回退与编辑抢切模型问题；`TopBar` 下拉补齐点击外部/`Escape` 关闭、`私有`/`默认`/`思考`/`Mock`/`未配 Key` 状态与切换反馈；弹窗大幅去重，新增卡片级「使用 / 使用中」一键切换、`清空已存 Key`、`测试连通性` 与「添加后立即使用」。
6. **多租户安全隔离与加密加固**：
   - 模型与自定义工具均按 `owner_user_id` 隔离（私有存储键 `u<userId>__<rawId>` 防冲突，游客禁止增删改）；
   - 模型 API Key 采用 `ENC_DB_V1:` AES-GCM 静态加密落盘（独立环境变量 `XCWEB_DATA_KEY`）；
   - `POST /api/models/test` 禁重定向、5s 超时并执行 DNS SSRF 拦截；
   - 新增 `XCWEB_ALLOW_USER_ENV_IMPORT` 分策略开关：独立上交版默认 `true`（正式用户可读取宿主机环境变量并仅写入本人私有模型，强制官方域名或 `<PREFIX>_BASE_URL` 校验防外带），主工程公网版默认 `false`；
   - 移除 `guest_offline_` 绕过与裸 `demo_jwt_*` 提权，登录/注册统一 `LOWER()` 去重，500 响应隐藏内部异常详情，C++ 编译阶段 `stripEnv=true`。

---

## 4. 四级角色权限与配额矩阵

按 `Asia/Shanghai` 自然日 `00:00` 原子重置：

| 角色 | 鉴权方式 | 每日调用上限 | 单次上下文上限 | 核心权限 |
| :--- | :--- | :--- | :--- | :--- |
| **游客 (`guest`)** | 匿名 HMAC 令牌 + `X-Fingerprint` + IP 三重绑定 | `10 次 / 日`（同 IP `30`） | `4,000 Tokens` | 基础对话、思考抽屉、端侧 RAG、UI 工坊；禁止新增/修改模型、工具与轮播文案 |
| **普通用户 (`user`)** | 账号密码注册/登录（7 天 JWT） | `50 次 / 日` | `16,000 Tokens` | 无痕会话、云端双向同步、私有模型与私有工具管理；上交版默认允许通过环境变量添加私有模型 |
| **管理员 (`admin`)** | 环境变量初始化或统一认证中心授权 | 不限 | 不限 | 全局管控看板、公共模型管理与预设恢复、环境变量导入 |
| **开发者 (`dev`)** | 环境变量初始化或统一认证中心授权 | 不限 | 不限 | Dev Console 脱敏审计日志、7x24h Token 热力图、吞吐监控与导出 |

---

## 5. 双版本差异与认证部署说明

| 对比维度 | 主工程公网版（根目录 `backend/` + `frontend/`） | 独立上交版（`XCWeb-Submission/`） |
| :--- | :--- | :--- |
| **默认监听端口** | `8080` | `18888`（归档复现包为 `8080`） |
| **默认认证模式** | `s2s_iam`（对接独立统一认证中心，禁用快捷切角色） | `local`（本地 SQLite + BCrypt + JWT，注册页免邮箱验证码提示） |
| **ICP 备案页脚** | 包含（`豫ICP备2026009387号-1` / `豫公网安备41078102000307号`） | 不包含（已移除 `IcpFooter.vue` 组件及挂载） |
| **环境变量路由优先级** | 默认保留 Proxy-API 网关路由 | 优先使用宿主环境变量直连（不落盘至全局 `model_states`） |
| **普通用户导入环境变量** | `XCWEB_ALLOW_USER_ENV_IMPORT` 默认 `false` | `XCWEB_ALLOW_USER_ENV_IMPORT` 默认 `true`（仅写本人私有模型） |

---

## 6. 快速启动与构建验证

### 6.1 环境变量模板
复制 [`.env.example`](.env.example) 按需配置 `PROXY_TOKEN_SECRET`、`XCWEB_JWT_SECRET`、`XCWEB_DATA_KEY`、`XCWEB_ADMIN_PASSWORD`、`XCWEB_DEV_PASSWORD` 等；未配置上游密钥时自动平滑降级至内置 `Built-in Cognitive Mock Core`。

### 6.2 前端构建与单测
```powershell
cd frontend
npm ci
npm run build      # vue-tsc -b && vite build
npm test           # node --test tests/core.test.mjs tests/uiStudio.test.mjs
```
- 现行实测：**41/41 PASS**（0 fail, 0 skipped），`vue-tsc -b` 0 错误。

### 6.3 后端测试与打包
```powershell
cd backend
.\mvnw.cmd clean package
```
- 现行实测：主工程 **27/27 PASS**（`ProxyGatewayTests` 9 + `S2sIamAuthServiceTests` 5 + `S2sIamWhiteBoxIntegrationTests` 5 + `XcWebBackendIntegrationTests` 8）；独立上交版 **28/28 PASS**（`ProxyGatewayTests` 10 + 5 + 5 + 8）。

---

## 7. 文档索引与团队信息

- [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md)：前后端接口契约规范 `v2.0`
- [`docs/作品介绍文档.md`](docs/作品介绍文档.md) / [`docs/作品介绍文档.pdf`](docs/作品介绍文档.pdf)：完整作品介绍文档（含 13 张实机截图）
- [`docs/PRD.md`](docs/PRD.md)：初始产品需求基线
- [`docs/PROMPTS.md`](docs/PROMPTS.md) / [`docs/XCWeb_Prompts.md`](docs/XCWeb_Prompts.md)：多智能体协同提示词基线
- [`.env.example`](.env.example)：环境变量配置模板（零明文密钥）
- [`WORKLOG.md`](WORKLOG.md)：工程研发与验证留痕日志

**公网在线演示**：`xcweb.caypt.com`  
**评审测试账号**：`ChuanZhiBei_Account_2026@caypt.com` / 密码详见提交压缩包或评审材料（**该账号将于 2027 年 3 月 1 日失效**）

**参赛院校**：河南应用技术职业学院  
**队伍名称**：XCWeb  
**团队成员**：盖艺博（`CaYPt`，前端与交互动效）、倪钰淦（`Xiude`，后端与网关服务）  
**指导教师**：杨方圆、苏丽娟
