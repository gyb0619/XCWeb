/**
 * 流式异常终止或配额截断时的前端统一提示生成器（严禁包含任何 Emoji）：
 * 1. buildMissingAnswerNotice: 仅返回思考或未返回正文时的占位提示；
 * 2. buildTruncatedAnswerNotice: 正文已部分生成但中途因 length/interrupted 截断时的续写提示。
 */
export function buildMissingAnswerNotice(finishReason: string): string {
  if (finishReason === 'length') {
    return '> **提示**：本次模型推理过程已达到单次输出长度上限（`length`），正文尚未输出完成。请点击上方提问气泡旁的 **无损重试**，或回复「请直接给出正文答案」继续获取完整结果。'
  }
  if (finishReason === 'interrupted') {
    return '> **提示**：上游流式连接中途异常中断（`interrupted`），尚未收到完整正文。请点击上方提问气泡旁的 **无损重试** 重新获取回答。'
  }
  return '> **提示**：本次响应仅收到思考过程，未收到正文内容。请点击上方提问气泡旁的 **无损重试** 重新获取回答。'
}

export function buildTruncatedAnswerNotice(finishReason: string): string | null {
  const normalized = (finishReason || '').trim().toLowerCase()
  if (normalized === 'length') {
    return '本次回答已达到单次输出长度上限（length），末尾内容或代码块可能尚未输出完整，可点击右侧「继续生成」无缝续写。'
  }
  if (normalized === 'interrupted') {
    return '上游流式连接在回答中途意外中断（interrupted），当前呈现内容可能不完整，可点击右侧「继续生成」尝试续接。'
  }
  return null
}
