/**
 * AI 策略顾问输出解析/诊断（纯函数，便于单测）。
 * 模型偶尔会用完 maxTokens 被截断；此时不能再笼统地说“不是合法 JSON”，
 * 必须把“输出达到上限被截断”和真正的格式错误区分开。
 */

export function extractJsonObject(text: string): unknown | null {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export interface AdvisorOutputFailure {
  code: "truncated" | "invalid_json";
  message: string;
}

/** parsed 为 null 时给出具体失败原因；解析成功则返回 null。 */
export function advisorJsonFailure(input: {
  finishReason?: string | null;
  outputTokens?: number;
  maxTokens: number;
  parsed: unknown | null;
}): AdvisorOutputFailure | null {
  if (input.parsed !== null) return null;
  const reason = (input.finishReason ?? "").toLowerCase();
  const outputTokens = input.outputTokens ?? 0;
  const hitTokenLimit =
    reason === "length" ||
    reason === "max_tokens" ||
    (input.maxTokens > 0 && outputTokens > 0 && outputTokens >= input.maxTokens);
  if (hitTokenLimit) {
    return {
      code: "truncated",
      message: `模型输出达到上限（${input.maxTokens} tokens）被截断，JSON 不完整。请在「设置 → 模型配置」提高最大输出 Token 后重试。`,
    };
  }
  return { code: "invalid_json", message: "模型输出不是合法 JSON" };
}
