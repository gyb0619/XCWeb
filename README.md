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
| **代码仓库** | https://github.com/gyb0619/XCWeb.git （当前完整代码位于 `master` 分支） |
| **公网在线演示** | `xcweb.caypt.com`（评审测试账号：`ChuanZhiBei_Account_2026@caypt.com` / 密码详见提交压缩包或评审材料，**该账号将于 2027 年 3 月 1 日失效**） |
| **参赛院校与团队** | 河南应用技术职业学院 · 队伍名称：`XCWeb` · 成员：盖艺博（`CaYPt`，前端）、倪钰淦（`Xiude`，后端） · 指导教师：杨方圆、苏丽娟 |

## 目录

1. [项目详情及使用方式](#一项目详情及使用方式)
2. [项目的亮点](#二项目的亮点)
3. [AI 测试技术落地使用情况概述](#三ai-测试技术落地使用情况概述)
4. [项目中涉及的关键技术](#四项目中涉及的关键技术)
5. [项目相关的图片/照片](#五项目相关的图片照片)
6. [项目之前是否发表过或获奖说明](#六项目之前是否发表过或获奖说明)
7. [项目在原项目基础上的优化说明](#七项目在原项目基础上的优化说明)
8. [文档索引与团队信息](#八文档索引与团队信息)

---

## 一、项目详情及使用方式

### 1.1 项目背景与核心定位

XCWeb 面向高校教学、科研探索与前端工程实践，围绕“**工程闭环、高保真微动效、可视化 UI 改页、端侧隐私优先、多租户纵深隔离、开箱即用**”解决传统大模型 Web 套壳应用普遍存在的五类痛点：

1. **交互扁平与反馈割裂**：面对复杂需求时 AI 只能输出大段反问文字，用户打字成本高；推理思维链与正文混杂、代码仅作静态展示。
2. **缺乏可视化前端改页闭环**：生成 HTML/Vue 页面后仍需下载到本地 IDE 反复微调边距、字号与文案，缺乏“所见即所得 + AI 局部补丁”的工程工具。
3. **多租户安全与密钥管理薄弱**：浏览器端直存 API Key 易泄露；多用户共享同一张模型/工具表容易带来越权篡改、明文落盘与 SSRF 风险。
4. **技能与提示词耦合臃肿**：将全部规则硬编码进单一全局 System Prompt，浪费上下文 Token 且难以按场景启停扩展。
5. **部署与复现门槛高**：强依赖外部数据库、缓存与多节点服务，难以在评审环境中快速开箱复现。

### 1.2 系统总体架构

XCWeb `v2.0.0` 采用前后端解耦、单体自包含打包架构：前端静态包内嵌于 Spring Boot JAR（`static/assets` 仅保留现役 `7` 个分包文件，整包约 `63.3 MB`），复现包可随附 `jlink` 裁剪的 OpenJDK `21.0.9` 运行时实现免装 JDK 启动。

```mermaid
graph TD
    subgraph Client["XCWeb Frontend (Vue 3.5 + TS + Pinia + Vite 6)"]
        AuthUI["AuthOverlay + NeuralCanvas 神经突触粒子场"]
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

### 1.3 四级角色权限与配额矩阵

按 `Asia/Shanghai` 自然日 `00:00` 原子重置每日配额：

| 角色级别 | 鉴权与身份来源 | 每日调用上限 | 单次上下文上限 | 核心权限与隔离边界 |
| :--- | :--- | :--- | :--- | :--- |
| **游客 (`guest`)** | 匿名 HMAC 令牌 + `X-Fingerprint` + IP 三重绑定 | `10 次 / 日`（同 IP `30`） | `4,000 Tokens` | 免注册试用基础对话、思考抽屉、端侧 RAG、UI 工坊；禁止新增/修改/删除模型、工具与轮播文案；会话存 IndexedDB。 |
| **普通用户 (`user`)** | 账号密码注册/登录（7 天 JWT） | `50 次 / 日` | `16,000 Tokens` | 无痕会话、SQLite 云端双向同步、本人私有模型与私有工具管理；上交版默认允许授权读取宿主机环境变量并仅写入本人私有模型。 |
| **管理员 (`admin`)** | 环境变量初始化或统一认证中心授权 | 不限 | 不限 | 全局管控看板、公共模型管理与预设恢复、环境变量导入、共享工具管理。 |
| **开发者 (`dev`)** | 环境变量初始化或统一认证中心授权 | 不限 | 不限 | Dev Console 脱敏 API 请求审计、7x24h Token 热力图、吞吐序列与 JSON 快照导出。 |

### 1.4 双版本形态与部署边界说明

| 对比维度 | 主工程公网版（根目录 `backend/` + `frontend/`） | 独立上交版（`XCWeb-Submission/`） |
| :--- | :--- | :--- |
| **默认监听端口** | `8080` | `18888`（归档复现包默认 `8080`） |
| **默认认证模式** | `s2s_iam`（对接独立统一认证中心，禁用快捷切角色） | `local`（本地 SQLite + BCrypt + JWT，注册页免邮箱验证码提示） |
| **ICP 备案页脚** | 包含（`豫ICP备2026009387号-1` / `豫公网安备41078102000307号`） | 不包含（已移除 `IcpFooter.vue` 组件及挂载） |
| **环境变量路由优先级** | 默认保留 Proxy-API 网关路由 | 优先使用宿主环境变量直连（不落盘至全局 `model_states`） |
| **普通用户导入环境变量** | `XCWEB_ALLOW_USER_ENV_IMPORT` 默认 `false` | `XCWEB_ALLOW_USER_ENV_IMPORT` 默认 `true`（仅写本人私有模型） |

### 1.5 使用方式

#### 方式一：公网在线演示
- 访问地址：`xcweb.caypt.com`（公网 `s2s_iam` 登录鉴权版，含合规 ICP 备案，禁用快捷切角色）。
- 评审测试账号：`ChuanZhiBei_Account_2026@caypt.com` / 密码详见提交压缩包或评审材料（**该账号将于 2027 年 3 月 1 日失效**）。

#### 方式二：复现包一键启动（免装 JDK）
1. 进入交付压缩包内 `2_复现性声明与10分钟极速重现/` 目录（随附裁剪版 OpenJDK `21.0.9` `jre/`、`xcweb-2.0.0.jar` 与纯净零密钥 `xcweb.db`）；
2. 双击 **`start.bat`**（UTF-8 环境并自动透传宿主环境变量），就绪后访问 `http://localhost:8080`；
3. 体验完成后双击 **`stop.bat`** 释放端口。

#### 方式三：从源码构建、测试与运行
1. 复制 [`.env.example`](.env.example) 为 `.env` 或在终端导出环境变量（如 `PROXY_TOKEN_SECRET`、`XCWEB_JWT_SECRET`、`XCWEB_DATA_KEY`、`XCWEB_ADMIN_PASSWORD`、`XCWEB_DEV_PASSWORD`）；未配置上游密钥时自动平滑降级至内置 `Built-in Cognitive Mock Core`。
2. 前端构建与单元测试：
   ```powershell
   cd frontend
   npm ci
   npm run build      # vue-tsc -b && vite build
   npm test           # node --test tests/core.test.mjs tests/uiStudio.test.mjs
   ```
3. 后端测试与打包：
   ```powershell
   cd backend
   .\mvnw.cmd clean package
   ```
4. 在项目运行目录（确保 `xcweb.db` 与当前工作目录一致）启动生成的 JAR：
   ```powershell
   java -Dfile.encoding=UTF-8 -jar target\xcweb-backend-2.0.0.jar
   ```

---

## 二、项目的亮点

### 2.1 Electric Cyber Blue 视觉系统与全新登录 / 模型交互
- **神经突触粒子场（`NeuralCanvas.vue` + `AuthOverlay.vue`）**：延迟初始化 Canvas 2D 粒子引力场并适配 `prefers-reduced-motion` 自动降级；`v2.0.0` 重新设计登录门户，去除冗余描述与侧边栏演示切换（公网 `s2s_iam` 版强制禁用快捷角色切换，上交版注册页提供清晰的免邮箱验证码提示）。
- **丝滑模型切换与精简「AI 模型管理」**：修复 `fetchModels()` 静默回退与编辑抢切模型问题；`TopBar` 下拉补齐点击外部与 `Escape` 关闭、`私有`/`默认`/`思考`/`Mock`/`未配 Key` 状态标签及 `1.6s`「已切换」反馈；管理弹窗去除全部重复描述，新增卡片级 **「使用 / 使用中」** 一键切换、编辑态「清空已存 Key」、「测试连通性」与「添加后立即使用」。

### 2.2 四大 60FPS 桌面级微动效引擎
1. **135 度对角线扫屏切换主题（`ThemeSweepOverlay.vue`）**：基于 View Transitions API 与 GPU 合成 `clip-path`，降低切换卡顿与闪烁。
2. **无损历史重试飞移（`useLosslessRetry.ts`）**：保留后续上下文并生成多版本回答分支。
3. **视差阻尼版本切换（`VersionSwitcher.vue`）**：工具栏就地更新，避免整块 DOM 重建。
4. **自适应内联编辑（`useInlineEdit.ts`）**：平滑展开与收拢编辑框，请求失败时静默无损回滚。

### 2.3 深度思考自动折叠、`tool:ask_user` 多步提问与 DeepSeek Vision
- **`ThinkingBlock.vue` 自动折叠**：实时拆分 `<think>` / `reasoning_content` 至独立抽屉，思考完成后自动收起，配合 `0.1s` 精度计时器与正文滑升过渡。
- **`tool:ask_user` + `AskUserDock.vue`**：将 AI 追问结构化为底部悬浮分页问卷（`Q1 -> ... -> QN -> 确认提交`），支持暂收与状态卡片一键重开。
- **DeepSeek Vision 多模态图像理解（`vision.ts` + `InputArea.vue`）**：支持拖拽、粘贴与上传 `JPEG / PNG / GIF / WebP` 图片，执行魔数识别、安全 `data URL` 过滤、`detail` 精度档位调节与图像 Token 预估。

### 2.4 XCWeb UI Studio 可视化改页工坊（`#/ui-studio`）
左侧栏「新建对话」上方提供 `UI 工坊 <-> 对话` 一键切换，并与主工作区统一采用灰阶配色与单行 `44px` TopBar 工具栏：
- **四态依赖解析与 Vue 3 SFC 浏览器离线编译**：支持 HTML/CSS/JS 多文件目录导入、对话代码块一键导入与 3 套内置模板；按需懒加载 `vendor-vue-browser-compiler`（不膨胀主包）。
- **场景 / 模态框切换与接口调用分析**：识别复杂前端工程的多页面与弹窗视图并支持一键切换；选中元素后可分析其关联接口调用，支持**保图标改字**。
- **隔离画布与防打架 AI Patch**：预览 `iframe` 严禁开启 `allow-same-origin` 并强校验 `event.source` 与 `bridgeToken`；结合 `srcdocRevision` 重建隔离合成层（避免窄屏黑屏裁切、白屏与旧模板残影，拖拽盒模型时保持零重载热更新）；支持 6 类原子操作 `xc-ui-patch`、Unified Diff 对比、40 步 Undo/Redo 栈、非模态高亮引导与纯净源码导出。

### 2.5 独立 Skills 注册体系与三层偏好隔离
服务端 `backend/src/main/resources/skills/*/SKILL.md` 独立维护 6 个技能模块，按作用域通过 `GET /api/skills` 暴露：
- 对话作用域（`chat`）：`markdown_format`、`code_block_protocol`（显式 `:code` 标注可编辑运行代码，避免把普通 `text` 误判为可编辑代码）、`html_card`、`html_page`、`ask_user`。
- 工坊作用域（`ui_studio`）：`ui_studio_patch`。
前端设置弹窗分离展示「个性化附加指令」与「独立 Skills 目录」，减少无关上下文 Token 消耗。

### 2.6 三层纵深隔离沙箱与原位编辑保存
- **前端无感交互沙盒（`CodeSandboxArtifact.vue`）**：严格禁用 `allow-same-origin` 并校验 `postMessage` 来源；可运行代码支持铅笔按钮展开原位编辑，点击「运行并保存」实时预览并云端同步；对话下方统一升级为纵向全宽文件列表卡片并附带复制/重新生成操作栏。
- **自定义 JS 工具隔离沙箱（`sandboxWorker.ts`）**：Blob `Web Worker` 隔离执行，遮蔽危险网络/存储 API，2 秒超时强杀并需人工确认。
- **后端 C++ 进程隔离编译沙箱（`CppSandboxService.java`）**：独立临时目录编译执行，编译阶段 `stripEnv=true`，限制并发、源码/输出 `64KB` 与 `8s` 编译 / `3s` 运行超时。

### 2.7 端侧隐私轻量 RAG 与多租户纵深安全防线
- **端侧 RAG（`clientRag.ts`）**：`380` 字符滑窗分块（`64` 字符重叠）+ BM25/余弦混合检索，原文全程零上传后端，支持点击引用徽章定位高亮。
- **多租户隔离与加密落盘**：
  - 模型与自定义工具均按 `owner_user_id` 隔离（私有模型存储键 `u<userId>__<rawId>` 防冲突，游客禁止增删改）。
  - 模型 API Key 采用 `ENC_DB_V1:` AES-GCM 静态加密落盘（独立环境变量 `XCWEB_DATA_KEY`，未配置时基于 `jwt-secret` 域分离派生）。
  - `POST /api/models/test` 禁重定向、`5s` 超时并执行 DNS 解析拦截回环/私网/云元数据 SSRF。
  - `XCWEB_ALLOW_USER_ENV_IMPORT` 分策略门控普通用户读取宿主机环境变量，`ENC_ENV:` 令牌强制校验官方域名或 `<PREFIX>_BASE_URL`（含未知服务商防外带拦截）。
  - 移除 `guest_offline_` 与裸 `demo_jwt_*` 绕过，严格区分 `401` 与 `403`，登录/注册统一 `LOWER()` 去重，500 响应隐藏内部异常堆栈。

---

## 三、AI 测试技术落地使用情况概述

XCWeb 将 AI 工程化审计、对抗式边界测试与实机浏览器复核贯穿研发闭环：

1. **契约与安全红线审查**：持续比对前端 `types/api.ts`、`apiClient.ts` 与后端 11 个控制器，排查伪造令牌、SSRF、XSS、环境变量外带及跨租户越权隐患。
2. **对抗式边界用例固化**：覆盖游客三重防刷（`401` / `403` / `429`）、上下文 `413` 预检不扣次、私有模型/工具隔离、`ENC_DB_V1:` 密文校验、未知服务商 `ENC_ENV:` 防外带、`iframe` / `Worker` 沙箱隔离、`xc-ui-patch` XSS 注入阻断、模型切换去重以及 UI 工坊窄屏防裁切与 `srcdocRevision` 合成层重建回归。
3. **无头浏览器端到端实机复核**：通过浏览器自动化巡检 `18888` 与 `8080` 实机渲染、控制台错误、HTTP `401/403` 与多视口布局（含 `800x900` 窄屏与 `1440x900` 深色模式模板切换），实际发现并根治了弹窗底部旧文案、模型编辑抢切、`Dev Console` 嵌套指标解析异常、窄屏侧栏独占高度黑屏及 `iframe` 原地覆写残影等问题。

### 现行 `v2.0.0` 自动化测试实测矩阵

| 测试层次 | 执行命令 / 测试类 | 实测结果 |
| :--- | :--- | :--- |
| **前端类型检查与构建** | `vue-tsc -b && vite build` | **0 errors**（双端 `static/assets` 各精简保留 `7` 个文件） |
| **前端核心与 UI 工坊单测** | `node --test tests/core.test.mjs tests/uiStudio.test.mjs` | **42/42 PASS**（0 fail, 0 skipped） |
| **后端 `ProxyGatewayTests`** | 动态令牌、直连优先级、`deepseek-flash` 错误透传 | 主工程 **9/9 PASS** · 上交版 **10/10 PASS** |
| **后端 `S2sIamAuthServiceTests`** | S2S 签名与双模能力单测 | **5/5 PASS** |
| **后端 `S2sIamWhiteBoxIntegrationTests`** | S2S 鉴权白盒集成测试 | **5/5 PASS** |
| **后端 `XcWebBackendIntegrationTests`** | 三重防刷、`413`/`429`、私有隔离、AES-GCM 落盘、SSRF、环境变量分策略防外带、大小写去重、同步冲突与脱敏审计 | **8/8 PASS** |
| **后端测试汇总** | `.\mvnw.cmd clean package` | 主工程 **27/27 PASS** · 上交版 **28/28 PASS**（`Failures: 0, Errors: 0`） |

---

## 四、项目中涉及的关键技术

1. **前端核心**：Vue 3.5 `<script setup lang="ts">`、Pinia 状态分层、Vite 6 Rollup 手动分包（主包与 `vendor-vue-browser-compiler` 隔离）、View Transitions 对角线扫屏、流式状态机缓存（`messageParser.ts`）、`DOMPurify` 净化与 `iframe` / `Web Worker` 双沙箱。
2. **UI 工坊编译与协同**：浏览器端 Vue 3 SFC 离线编译（`uiStudioSfcCompiler.ts`）、四态依赖扫描与纯净导出剥离（`uiStudioCompiler.ts`）、`Origin` + `source` + `bridgeToken` 双向桥接、`srcdocRevision` 隔离合成层重建、原子级 `xc-ui-patch` 补丁校验与 Unified Diff、独立 IndexedDB `xcweb_ui_studio_db` 40 步历史栈。
3. **后端与存储**：JDK 21 虚拟线程、Spring Boot `4.1.1`、WebFlux `WebClient` 非阻塞 SSE 代理、SQLite `WAL` + `busy_timeout=30000` + 动态列嗅探幂等热迁移、`jlink` 裁剪 OpenJDK `21.0.9` 独立运行时。
4. **安全与协议**：`ENC_DB_V1:` AES-GCM 静态加密、`ENC_ENV:` 临时加密令牌与域名白名单防外带、Proxy-API HMAC-SHA256 动态令牌（±300s 窗口）、`Redirect.NEVER` + DNS SSRF 拦截、独立 `SKILL.md` 注册中心与 C++ 编译 `stripEnv=true` 进程隔离。

---

## 五、项目相关的图片/照片

以下图片均为项目真实运行界面截图（存放于 [`docs/screenshots/`](docs/screenshots/)）：

### 图 1：全新登录门户（`v2.0.0`）
![全新登录门户](docs/screenshots/01_login_dialog.png)  
*说明：重设计玻璃拟态登录页叠合神经突触粒子场（上图为独立上交版 `local` 模式，无 ICP 备案并保留评审演示角色切换；主工程公网 `s2s_iam` 版已禁用快捷切角色并展示合规 ICP 备案）。*

### 图 2：AI 对话工作台主界面（`v2.0.0`）
![AI 对话工作台主界面](docs/screenshots/02_chat_workspace.png)  
*说明：左侧新建对话上方集成 `UI 工坊` 一键切换，顶部为精简「切换模型」触发器，底部输入栏支持思考、Agent、图片（Vision）与文档（RAG）。*

### 图 3：顶部「切换模型」下拉面板（`v2.0.0`）
![顶部切换模型下拉面板](docs/screenshots/15_model_switcher_dropdown.png)  
*说明：支持点击外部与 `Escape` 关闭，清晰区分公共与 `私有` 模型标签、当前选中勾标与「管理模型」快捷入口。*

### 图 4：精简「AI 模型管理」弹窗（`v2.0.0`）
![精简 AI 模型管理弹窗](docs/screenshots/08_model_config.png)  
*说明：去重后的模型管理页展示单行权限提示、「系统环境变量」读取卡片、卡片级「使用 / 使用中」切换按钮、`deepseek-flash` 实时日用量与 `私有` 模型表单。*

### 图 5：设置与独立 Skills 目录（`v2.0.0`）
![设置与独立 Skills 目录](docs/screenshots/14_settings_skills.png)  
*说明：三层偏好隔离界面，分离展示用户个性化附加指令与服务端 `skills/*/SKILL.md` 注册目录。*

### 图 6：XCWeb UI Studio 可视化改页工坊（`v2.0.0`）
![XCWeb UI Studio 可视化改页工坊](docs/screenshots/13_ui_studio_workspace.png)  
*说明：灰阶工作台整合单行 `44px` TopBar 工具栏、虚拟工程与页面/弹窗场景切换、严格隔离预览画布及流式盒模型编辑面板。*

### 图 7：`<think>` 深度思考推理抽屉与流式响应
![深度思考推理抽屉与流式响应](docs/screenshots/03_thinking_and_chat.png)  
*说明：实时拆分推理模型的 `<think>` / `reasoning_content` 至可折叠抽屉（`v2.0.0` 已升级思考完成后自动折叠）。*

### 图 8：结构化多步交互提问（`tool:ask_user` Dock 与状态卡片）
![结构化多步交互提问](docs/screenshots/12_ask_user_dock.png)  
*说明：明亮主题下模型自动唤起底部多步分页提问 Dock（`Q1 -> Q2 -> Q3 -> 确认`），支持暂收后一键重开。*

### 图 9：结构化多维对比表格与无感排版渲染
![结构化多维对比表格与排版渲染](docs/screenshots/04_generative_ui_table.png)  
*说明：自动将回答中的 Markdown 对比表格渲染为高可读性微光表格并支持筛选、排序与图表切换。*

### 图 10：无感交互代码沙盒（默认效果演示态）
![无感交互代码沙盒](docs/screenshots/09_code_sandbox_artifact.png)  
*说明：对话内嵌禁用同源权限的隔离沙盒直接运行交互式番茄钟与任务清单卡片（`v2.0.0` 新增铅笔展开原位编辑与「运行并保存」云端同步）。*

### 图 11：无感沙盒源码查看弹窗与代码高亮模式
![无感沙盒源码查看](docs/screenshots/10_code_sandbox_source.png)  
*说明：支持 Highlight.js 语法高亮、一键复制与文件下载。*

### 图 12：管理员全局管控看板
![管理员全局管控看板](docs/screenshots/06_admin_dashboard.png)  
*说明：管理员可审阅全站总调用次数、Token 消耗总览、活跃会话数以及四级角色配额分布。*

### 图 13：开发者调试工作台与 ECharts 可观测性图表
![开发者调试工作台](docs/screenshots/07_dev_console.png)  
*说明：面向开发者提供脱敏原始 API 请求审计、响应耗时与 JSON 快照导出。*

![可观测性看板 ECharts 图表](docs/screenshots/05_generative_ui_chart.png)  
*说明：ECharts 5 科技深邃蓝 `7 天 x 24 小时` Token 消耗热力图与吞吐双轴监控图表。*

---

## 六、项目之前是否发表过或获奖说明

1. **学术发表与知识产权声明**：未在任何学术期刊或会议发表过论文，未申请专利或软件著作权登记，属于 Xiude 与 CaYPt 独立研发演进的原创全栈作品。
2. **过往竞赛参与与阶段评审情况**：此前未参加其他科技创新竞赛且无外部获奖记录。在前期“传智杯”阶段评审中，早期原型《CaxPtt编程助手》获得 **81 分**，评审专家提出建议：**“建议增加代码运行演示功能。”** 团队据此全面重构升级至集成前端/Worker/C++ 三层隔离沙盒、UI Studio 可视化改页工坊、多模态视觉理解与多租户安全防线的 **XCWeb `v2.0.0`**。

---

## 七、项目在原项目基础上的优化说明

本项目在早期探索原型 **《CaxPtt编程助手》（`llm-xc-gui`）** 基础上进行了全栈架构重构与深度演进：

| 对比维度 | 原探索原型（`llm-xc-gui`） | 本次交付版本（`XCWeb v2.0.0`） | 核心成效 |
| :--- | :--- | :--- | :--- |
| **架构与复现** | 静态脚本拼接，依赖手工配置 | **Vue 3.5 + TS + Spring Boot 4.1.1 + SQLite WAL + 裁剪 OpenJDK 21 `jre/`** | 10 分钟开箱一键复现，JAR 瘦身至约 `63.3 MB` |
| **代码运行与改页** | 静态黑底代码块，无法预览或改页 | **三层隔离沙盒（原位编辑运行保存）+ UI Studio 可视化改页工坊（Vue SFC 离线编译 + AI Patch + 窄屏/合成层修复）** | 响应评审建议，形成“生成 -> 预览 -> 改页 -> 导出”完整闭环 |
| **AI 原生能力** | 单纯文字流式问答 | **`ThinkingBlock` 自动折叠 + `tool:ask_user` + DeepSeek Vision + 端侧 RAG + 6 个独立 `SKILL.md`** | 交互效率与上下文利用显著提升 |
| **安全与多租户** | API Key 明文存 `localStorage` | **`owner_user_id` 私有隔离 + `ENC_DB_V1:` AES-GCM + `ENC_ENV:` 防外带 + SSRF 拦截 + 编译 `stripEnv`** | 降低密钥泄露、越权与伪造令牌风险 |
| **质量与验证** | 无自动化测试与兜底 | **前端 `42/42` 单测 + 后端 `27/27`（主）/ `28/28`（上交）集成测试 + 实机浏览器巡检 + Mock Core 兜底** | 关键安全与交互路径均可回归验证 |

> 说明：本轮文档更新未重新录制演示视频，旧版 `v1.0.0` 视频已按要求移除，待需要时可依据最新讲解脚本重新录制。

---

## 八、文档索引与团队信息

- [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md)：前后端接口契约规范 `v2.0`
- [`docs/PRD.md`](docs/PRD.md)：初始产品需求基线
- [`docs/PROMPTS.md`](docs/PROMPTS.md) / [`docs/XCWeb_Prompts.md`](docs/XCWeb_Prompts.md)：多智能体协同提示词基线
- [`.env.example`](.env.example)：环境变量配置模板（零明文密钥）
- [`docs/screenshots/`](docs/screenshots/)：`v2.0.0` 实机界面截图集（14 张 PNG）

**参赛院校**：河南应用技术职业学院  
**队伍名称**：XCWeb  
**团队成员**：盖艺博（`CaYPt`，前端与交互动效）、倪钰淦（`Xiude`，后端与网关服务）  
**指导教师**：杨方圆、苏丽娟
