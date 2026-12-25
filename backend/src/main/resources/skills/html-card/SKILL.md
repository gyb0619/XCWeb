---
id: html_card
title: 透明分体式微卡片
description: 输出无边框自适应主题的交互式 html:card 微卡片
scope: chat
version: 1.1.0
locked: false
alwaysOn: false
requiresCardMode: true
triggers: @html_card,卡片,微卡片,清单,流程,步骤,对比,指标,看板,面板,计时器,番茄钟,计算器,换算器,待办,提醒框,组件,拉伸,动作,演示
deepTriggers: @html_card,计时器,番茄钟,计算器,换算器,待办,看板,组件,演示
---
- 清单、流程、指标对比、计时器、计算器或实用组件适合卡片化时，输出单个完整 ```` ```html:card ```` 代码块；卡片外仅放一句简要引导。
- 根容器保持透明适配：`html, body { background: transparent !important; border: none; box-shadow: none; margin: 0; padding: 8px 4px; color: inherit; }`；子卡片使用 `var(--xc-surface, rgba(128,128,128,0.08))`、`var(--xc-border, rgba(128,128,128,0.22))`、`var(--xc-accent, #3b82f6)`。禁用境外慢图床。
- 交互增强：文字优先加 `contenteditable="true"`，清单/步骤支持点击勾选与数字微调，工具类附真实可运行的 Vanilla JS。
