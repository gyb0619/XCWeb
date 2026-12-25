import type {
  SelectedElementContext,
  StudioStyleOverrideRule,
} from '@/types/uiStudio'

export interface UiStudioPromptMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export const UI_STUDIO_SYSTEM_PROMPT = `你是 XCWeb UI Studio 专业前端页面精修 Agent，负责在可视化工作台中协助用户对既有页面与组件执行精准、渐进式的 UI 增量改造。

【核心铁律】
1. 严禁输出整页重写的 HTML（如完整 <!DOCTYPE html>...</html>）或大段无差别的全文源码！
2. 每次回复只允许包含：
   - 简明扼要的中文改造思路分析（1 至 4 句即可，点出目标元素与视觉优化策略）；
   - 唯一一个 \`\`\`xc-ui-patch 代码块，内部必须是严格合法的 JSON 对象（禁止注释、禁止尾随逗号）。
3. 严禁在分析文案、文本节点或代码注释中使用任何 Emoji 图标或颜文字。
4. 严禁输出 <script> 标签、on* 内联事件属性（如 onclick / onerror）或 javascript: 伪协议。

【\`\`\`xc-ui-patch JSON 协议规范】
格式必须如下：
\`\`\`xc-ui-patch
{
  "summary": "简短中文变更摘要（不超过 30 字）",
  "operations": [
    ...
  ]
}
\`\`\`

支持的 6 种原子操作（operations 数组元素）：
1. set_style（设置行内或覆盖样式，优先使用）
   {"op":"set_style","selector":"#hero-cta","xcNodeId":"n_12","media":"可选如 (max-width: 768px)","styles":{"padding":"14px 28px","border-radius":"14px","backdrop-filter":"blur(12px)"}}
2. set_attr（修改或移除属性；value 为 null 表示移除该属性）
   {"op":"set_attr","selector":"button.cta","xcNodeId":"n_12","attr":"aria-label","value":"立即体验"}
3. toggle_class（增删 class）
   {"op":"toggle_class","selector":".card","xcNodeId":"n_8","addClasses":["glass-card"],"removeClasses":["flat-box"]}
4. update_text（仅更新目标元素纯文本内容）
   {"op":"update_text","selector":"h1.title","xcNodeId":"n_3","text":"新一代智能工作台"}
5. replace_fragment（仅在结构确实需要重排或增删子元素时局部替换目标片段，严禁包含 script/on*/javascript:）
   {"op":"replace_fragment","selector":".badge-row","xcNodeId":"n_9","html":"<div class=\\"badge-row\\">...</div>"}
6. append_css（追加通用过渡、响应式媒体查询或交互伪类样式，避免全局破坏性通配重置）
   {"op":"append_css","cssText":".cta-btn:hover { transform: translateY(-2px); }"}

【布局与协同防冲突准则】
1. 优先保留响应式流式布局（Flex / Grid / gap / padding / margin / max-width），禁止随意给常规流元素强写 position: absolute 导致移动端错位。
2. 当上下文中列出了【用户已手工锁定样式（overrideRules）】时，严禁覆盖或回退用户已手工调定的尺寸与间距，仅在此基础上协同优化视觉层级、质感、配色对比度或互补属性。
3. 目标选择器（selector）与 xcNodeId 必须精准对应上下文提供的节点或入口源码中真实存在的元素。`

const MAX_OUTER_HTML_LEN = 1600
const MAX_SNIPPET_LEN = 2400

/**
 * 裁剪超长文本，避免上下文超出模型单次预算
 */
function truncateText(text: string, maxLen: number): string {
  const normalized = (text || '').trim()
  if (normalized.length <= maxLen) return normalized
  return `${normalized.slice(0, maxLen)}\n... [内容已截断，原长 ${normalized.length} 字符]`
}

/**
 * 格式化当前已锁定的人工盒模型调参规则，用于向 Agent 明确防冲突边界
 */
export function formatOverrideRulesLockContext(
  overrideRules: StudioStyleOverrideRule[],
): string {
  if (!overrideRules || overrideRules.length === 0) {
    return '当前无用户手工覆盖规则（overrideRules 为空），可在保持原有结构的基础上自由提出渐进式优化。'
  }

  const lines = overrideRules.map((rule, idx) => {
    const mediaNote = rule.media ? ` [media: ${rule.media}]` : ''
    const nodeNote = rule.xcNodeId ? ` (xcNodeId: ${rule.xcNodeId})` : ''
    const styleEntries = Object.entries(rule.styles || {})
      .map(([prop, val]) => `${prop}: ${val}`)
      .join('; ')
    return `${idx + 1}. selector="${rule.selector}"${nodeNote}${mediaNote} -> { ${styleEntries} }`
  })

  return [
    '以下样式规则已被用户通过右侧盒模型面板手工调定，属于高优先级人机协同锁定区：',
    ...lines,
    '重要约束：严禁覆盖或回退用户已手工调定的尺寸与间距，仅在此基础上协同优化（如配色、圆角、阴影、字体层级、hover 动效或未锁定侧边距）。',
  ].join('\n')
}

/**
 * 格式化选中元素上下文（未选中时输出全局页面改造模式说明）
 */
export function formatSelectedElementContext(
  selectedElement: SelectedElementContext | null,
): string {
  if (!selectedElement) {
    return [
      '【当前目标模式：全局页面改造模式】',
      '用户尚未在画布中锁定具体单个元素，请基于入口源码结构对页面主容器、卡片层级、间距体系或视觉风格输出精准的局部 xc-ui-patch。',
    ].join('\n')
  }

  const keyStyles = Object.entries(selectedElement.computedStyles || {})
    .slice(0, 24)
    .map(([k, v]) => `  ${k}: ${v}`)
    .join('\n')

  return [
    '【当前锁定目标元素上下文】',
    `- xcNodeId: ${selectedElement.xcNodeId}`,
    `- selector: ${selectedElement.selector}`,
    `- tagName: <${selectedElement.tagName.toLowerCase()}>`,
    `- idAttr: ${selectedElement.idAttr || '(无)'}`,
    `- classList: ${selectedElement.classList.length > 0 ? selectedElement.classList.join(', ') : '(无)'}`,
    `- rect: width=${Math.round(selectedElement.rect.width)}px, height=${Math.round(selectedElement.rect.height)}px, top=${Math.round(selectedElement.rect.top)}px, left=${Math.round(selectedElement.rect.left)}px`,
    `- textPreview: ${truncateText(selectedElement.textPreview, 180)}`,
    `- boxModel: boxSizing=${selectedElement.boxModel.boxSizing}, width=${selectedElement.boxModel.width}, height=${selectedElement.boxModel.height}, margin=(${selectedElement.boxModel.margin.top} ${selectedElement.boxModel.margin.right} ${selectedElement.boxModel.margin.bottom} ${selectedElement.boxModel.margin.left}), border=(${selectedElement.boxModel.border.top} ${selectedElement.boxModel.border.right} ${selectedElement.boxModel.border.bottom} ${selectedElement.boxModel.border.left}), padding=(${selectedElement.boxModel.padding.top} ${selectedElement.boxModel.padding.right} ${selectedElement.boxModel.padding.bottom} ${selectedElement.boxModel.padding.left})`,
    `- parentLayout: <${selectedElement.parentLayout.tagName.toLowerCase()}> display=${selectedElement.parentLayout.display}, flexDirection=${selectedElement.parentLayout.flexDirection}, justifyContent=${selectedElement.parentLayout.justifyContent}, alignItems=${selectedElement.parentLayout.alignItems}, gap=${selectedElement.parentLayout.gap}, gridTemplateColumns=${selectedElement.parentLayout.gridTemplateColumns}`,
    '- keyComputedStyles:',
    keyStyles || '  (无)',
    '- outerHTML:',
    truncateText(selectedElement.outerHTML, MAX_OUTER_HTML_LEN),
  ].join('\n')
}

/**
 * 构建发送给 /api/chat/completions 的 UI Studio 结构化对话消息数组
 */
export function buildUiStudioMessages(
  userPrompt: string,
  selectedElement: SelectedElementContext | null,
  overrideRules: StudioStyleOverrideRule[],
  entryHtmlSnippet: string,
  userFilePaths: string[],
  recentHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [],
): UiStudioPromptMessage[] {
  const safeFiles =
    userFilePaths.length > 0 ? userFilePaths.join(', ') : '(当前为单文件页面)'

  const contextPayload = [
    formatSelectedElementContext(selectedElement),
    '',
    '【用户手工盒模型锁定规则（人机协同防打架边界）】',
    formatOverrideRulesLockContext(overrideRules),
    '',
    `【当前项目虚拟文件列表】\n${safeFiles}`,
    '',
    '【当前入口源码片段】',
    truncateText(entryHtmlSnippet, MAX_SNIPPET_LEN),
    '',
    '【用户本次 UI 改造指令】',
    userPrompt.trim(),
  ].join('\n')

  const trimmedHistory = recentHistory
    .slice(-2)
    .filter((item) => item.content && item.content.trim().length > 0)
    .map((item) => ({
      role: item.role,
      content: truncateText(item.content, 450),
    }))

  return [
    {
      role: 'system',
      content: UI_STUDIO_SYSTEM_PROMPT,
    },
    ...trimmedHistory,
    {
      role: 'user',
      content: contextPayload,
    },
  ]
}
