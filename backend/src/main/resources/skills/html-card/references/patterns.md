### 微卡片交互与变量参考模式（Level 3 按需加载）
- 布局采用分体式 Grid：`display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px;`，避免单一大底框包裹。
- 卡片模板：`background: var(--xc-surface, rgba(128,128,128,0.08)); border: 1px solid var(--xc-border, rgba(128,128,128,0.22)); border-radius: 14px; padding: 14px; backdrop-filter: blur(10px); color: inherit;`。
- 计时/计算器控件绑定原生 `addEventListener`，数值输入使用无边框 `<input type="number">` 实时联动；清单项提供点击完成切换与「+ 新增」按钮。
- 禁止硬编码 `#000`/`#fff`/`white` 导致深浅主题不可读，图标统一使用内联 SVG 或简单几何标记。
