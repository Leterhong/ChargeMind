import { prisma } from "@/lib/prisma";
import { probeChat } from "@/lib/ai-agent/llm";
import { MODEL_TOOLS } from "@/lib/ai-agent/model-tools";
import { modelHttpError } from "@/lib/ai-agent/model-errors";

export type CapabilityStatus = "ok" | "unsupported" | "failed" | "unknown";

export interface CapabilityItem {
  status: CapabilityStatus;
  latencyMs?: number;
  note: string;
  checkedAt: string;
}

export interface ModelCapabilities {
  chat: CapabilityItem;
  stream: CapabilityItem;
  tools: CapabilityItem;
  toolResult: CapabilityItem;
  multiTurn: CapabilityItem;
  json: CapabilityItem;
  /** 工具链是否可用于模型自主决策 */
  toolsUsable: boolean;
  checkedAt: string;
}

interface ProbeTool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

const PROBE_TOOL: ProbeTool = {
  type: "function",
  function: {
    name: "probe_capability",
    description: "No-op diagnostic tool. Call it with an empty object.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
};

function nowIso() {
  return new Date().toISOString();
}

function parseContent(bodyText: string): { content: string; toolCalls: Array<{ name: string; arguments: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number } } | null {
  try {
    const b = JSON.parse(bodyText) as {
      choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ function?: { name?: string; arguments?: string } }> } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const m = b.choices?.[0]?.message;
    return {
      content: m?.content ?? "",
      toolCalls: (m?.tool_calls ?? []).map((c) => ({ name: c.function?.name ?? "", arguments: c.function?.arguments ?? "{}" })),
      usage: b.usage,
    };
  } catch {
    return null;
  }
}

/**
 * 完整能力探测（用户主动触发；不得在页面加载/后台自动调用）。
 * 每一项都来自真实 HTTP 请求；不支持/失败如实记录，不做“兼容层假装支持”。
 */
export async function probeModelCapabilities(configId: string): Promise<ModelCapabilities> {
  const checkedAt = nowIso();
  const result: ModelCapabilities = {
    chat: { status: "unknown", note: "未检测", checkedAt },
    stream: { status: "unknown", note: "未检测", checkedAt },
    tools: { status: "unknown", note: "未检测", checkedAt },
    toolResult: { status: "unknown", note: "未检测", checkedAt },
    multiTurn: { status: "unknown", note: "未检测", checkedAt },
    json: { status: "unknown", note: "未检测", checkedAt },
    toolsUsable: false,
    checkedAt,
  };

  // 1) 基础对话
  try {
    const r = await probeChat(configId, { messages: [{ role: "user", content: "Reply with OK only." }], max_tokens: 16 });
    const parsed = r.status >= 200 && r.status < 300 ? parseContent(r.bodyText) : null;
    if (parsed && parsed.content.trim().length > 0) {
      result.chat = { status: "ok", latencyMs: r.latencyMs, note: `回复 ${parsed.content.slice(0, 40)}`, checkedAt };
    } else {
      result.chat = { status: "failed", latencyMs: r.latencyMs, note: `HTTP ${r.status}：${modelHttpError(r.status).message}`, checkedAt };
    }
  } catch (e) {
    result.chat = { status: "failed", note: e instanceof Error ? e.message.slice(0, 120) : "请求失败", checkedAt };
  }

  // 2) 流式输出
  try {
    const r = await probeChat(configId, {
      stream: true,
      messages: [{ role: "user", content: "Say OK." }],
      max_tokens: 16,
    });
    const isStream = r.status >= 200 && r.status < 300 && /data:\s*\{/.test(r.bodyText);
    result.stream = {
      status: isStream ? "ok" : "unsupported",
      latencyMs: r.latencyMs,
      note: isStream ? "返回 SSE data 分片" : `HTTP ${r.status}，未检测到 SSE 分片`,
      checkedAt,
    };
  } catch (e) {
    result.stream = { status: "failed", note: e instanceof Error ? e.message.slice(0, 120) : "请求失败", checkedAt };
  }

  // 3) Tool Calling
  let toolCallId: string | null = null;
  try {
    const r = await probeChat(configId, {
      messages: [{ role: "user", content: "Call the probe_capability tool with an empty object. Do not answer in text." }],
      tools: [PROBE_TOOL],
      tool_choice: "auto",
      max_tokens: 64,
    });
    const parsed = r.status >= 200 && r.status < 300 ? parseContent(r.bodyText) : null;
    const call = parsed?.toolCalls.find((c) => c.name === "probe_capability");
    if (call) {
      toolCallId = "probe_call_1";
      result.tools = { status: "ok", latencyMs: r.latencyMs, note: `返回 tool_calls（${call.name}）`, checkedAt };
    } else {
      result.tools = { status: "unsupported", latencyMs: r.latencyMs, note: `HTTP ${r.status}，未返回 tool_calls`, checkedAt };
    }
  } catch (e) {
    result.tools = { status: "failed", note: e instanceof Error ? e.message.slice(0, 120) : "请求失败", checkedAt };
  }

  // 4) 工具结果回传（role=tool）+ 5) 多轮
  if (result.tools.status === "ok" && toolCallId) {
    try {
      const r = await probeChat(configId, {
        messages: [
          { role: "user", content: "Call the probe_capability tool with an empty object." },
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: toolCallId, type: "function", function: { name: "probe_capability", arguments: "{}" } }],
          },
          { role: "tool", tool_call_id: toolCallId, content: JSON.stringify({ ok: true, note: "probe result" }) },
        ],
        tools: [PROBE_TOOL],
        max_tokens: 64,
      });
      const parsed = r.status >= 200 && r.status < 300 ? parseContent(r.bodyText) : null;
      if (parsed && (parsed.content.trim().length > 0 || parsed.toolCalls.length > 0)) {
        result.toolResult = { status: "ok", latencyMs: r.latencyMs, note: "接受 role=tool 结果并继续", checkedAt };
        result.multiTurn = { status: "ok", latencyMs: r.latencyMs, note: "工具结果后可继续生成/再调用", checkedAt };
      } else {
        result.toolResult = { status: "unsupported", latencyMs: r.latencyMs, note: `HTTP ${r.status}，未接受工具结果`, checkedAt };
        result.multiTurn = { status: "unsupported", latencyMs: r.latencyMs, note: "未通过工具结果回传，无法多轮", checkedAt };
      }
    } catch (e) {
      result.toolResult = { status: "failed", note: e instanceof Error ? e.message.slice(0, 120) : "请求失败", checkedAt };
      result.multiTurn = { status: "failed", note: "工具结果回传失败", checkedAt };
    }
  } else {
    result.toolResult = { status: "unsupported", note: "Tool Calling 未通过，跳过", checkedAt };
    result.multiTurn = { status: "unsupported", note: "Tool Calling 未通过，跳过", checkedAt };
  }

  // 6) JSON 结构化输出
  try {
    const r = await probeChat(configId, {
      messages: [{ role: "user", content: 'Return JSON only: {"ok":true}' }],
      response_format: { type: "json_object" },
      max_tokens: 32,
    });
    const parsed = r.status >= 200 && r.status < 300 ? parseContent(r.bodyText) : null;
    let jsonOk = false;
    if (parsed?.content) {
      try {
        JSON.parse(parsed.content);
        jsonOk = true;
      } catch {
        jsonOk = false;
      }
    }
    result.json = {
      status: jsonOk ? "ok" : "unsupported",
      latencyMs: r.latencyMs,
      note: jsonOk ? "返回合法 JSON" : `HTTP ${r.status}，未返回合法 JSON`,
      checkedAt,
    };
  } catch (e) {
    result.json = { status: "unsupported", note: e instanceof Error ? e.message.slice(0, 120) : "不支持 JSON 模式", checkedAt };
  }

  result.toolsUsable = result.tools.status === "ok" && result.toolResult.status === "ok";
  await prisma.modelConfig.update({
    where: { id: configId },
    data: {
      capabilities: result as unknown as object,
      lastProbeAt: new Date(),
      toolCallingCheckedAt: new Date(),
      toolCallingSupported: result.toolsUsable ? "supported" : result.tools.status === "unsupported" ? "unsupported" : "unknown",
    },
  });
  return result;
}

/** 判断某模型配置是否具备模型自主工具调用条件（服务端最终裁决）。 */
export function capabilitiesAllowTools(caps: unknown): boolean {
  if (!caps || typeof caps !== "object") return false;
  const c = caps as Partial<ModelCapabilities>;
  return Boolean(c.toolsUsable && c.tools?.status === "ok" && c.toolResult?.status === "ok");
}

export { MODEL_TOOLS };
