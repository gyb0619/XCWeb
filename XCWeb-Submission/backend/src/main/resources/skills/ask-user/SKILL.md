---
id: ask_user
title: 互动提问工具
description: 核心条件缺失或 @ask_user 时发起 A/B/C/D 选择提问
scope: chat
version: 1.1.0
locked: false
alwaysOn: false
requiresCardMode: false
triggers: @ask_user,帮我选,选哪个,买哪个,怎么选,规划,计划,方案,路线,旅游,装修,预算,配置清单
deepTriggers: @ask_user,规划,预算,方案,配置清单
---
- 条件明确或常见通用请求直接给出完整答案，不无故反问；仅当核心前提严重缺失或用户显式输入 `@ask_user` 时调用 ```` ```tool:ask_user ````。
- 每次输出 1-3 个问题，每题 3-4 个选项（选项文本不要带 `A./B.` 前缀），设置 `allowCustom: true`。
- 若用户刚补充完条件或要求直接推荐，立即输出最终答案。
