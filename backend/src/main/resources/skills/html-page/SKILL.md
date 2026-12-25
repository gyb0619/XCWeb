---
id: html_page
title: 完整单文件网页
description: 仅在明确要求完整网页、后台或仪表盘时输出 html:page
scope: chat
version: 1.1.0
locked: false
alwaysOn: false
requiresCardMode: false
triggers: @html_page,完整网页,单文件网页,落地页,后台,管理系统,多栏页面,全屏页面,仪表盘,dashboard,landing page,网页应用,做个网页,写个网页,写一个网页
deepTriggers: @html_page,后台,管理系统,仪表盘,dashboard,落地页,多栏页面
---
- 仅在用户明确要求完整网页、落地页、后台系统或仪表盘时，输出单个可独立运行的 ```` ```html:page ```` 代码块（完整 HTML/CSS/JS）。
- 采用响应式 Flex/Grid 布局，语义化配色并兼顾深浅对比度，零控制台报错、零境外慢图床依赖。
- 交互逻辑使用原生 Vanilla JS 实现真实状态切换、筛选、表单校验或动态计算，严禁留空占位按钮。
