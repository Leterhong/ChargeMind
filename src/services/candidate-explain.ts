import { prisma } from "@/lib/prisma";
import { chatWithUserModel } from "@/services/model-client";
import type { CandidateComparison } from "@/services/candidate-lifecycle";

/**
 * V2.7 Phase 3：AI 候选变化解释。
 * 模型只读结构化变化，不写库、不改身份/生命周期/评分；失败回退确定性摘要。
 */
export async function explainCandidateComparison(opts: {
  comparison: CandidateComparison;
  modelConfigId?: string | null;
}): Promise<{
  summary: string;
  causes: Array<{ candidateKey: string; cause: string; explanation: string }>;
  caveats: string[];
  source: "model" | "deterministic";
  model: { configId: string; displayName: string; modelId: string } | null;
}> {
  const { comparison } = opts;
  const counts = comparison.summary;
  const deterministicSummary = `本次对比 V${comparison.fromTask?.revision ?? "?"} → V${comparison.toTask.revision}：新增 ${counts.new ?? 0}、持续 ${counts.active ?? 0}、变化 ${counts.changed ?? 0}、淘汰 ${counts.eliminated ?? 0}、重新激活 ${counts.reactivated ?? 0}、待确认 ${counts.pending_review ?? 0}。`;
  const deterministicCauses = comparison.changes.slice(0, 12).map((c) => ({ candidateKey: c.candidateKey, cause: c.cause, explanation: c.summary }));

  if (!opts.modelConfigId) {
    return {
      summary: deterministicSummary + " 未选择模型，未生成模型解释。",
      causes: deterministicCauses,
      caveats: ["变化原因由服务端规则分类；无法确定时为 unknown。"],
      source: "deterministic",
      model: null,
    };
  }
  const cfg = await prisma.modelConfig.findUnique({ where: { id: opts.modelConfigId } });
  if (!cfg || !cfg.enabled) {
    return {
      summary: deterministicSummary + " 模型未配置或已停用，使用确定性摘要。",
      causes: deterministicCauses,
      caveats: ["模型不可用；未编造原因。"],
      source: "deterministic",
      model: null,
    };
  }

  try {
    const system = `你是 ChargeMind 的候选变化解释助手。只能解释用户提供的结构化变化，不得修改候选身份/生命周期/评分，不得编造车流、订单、成本、收益、ROI 或回本周期。
只输出 JSON：{"summary":"总体变化","causes":[{"candidateKey":"...","cause":"requirement|data|algorithm|model|quality|mixed|unknown","explanation":"..."}],"caveats":["..."]}。
如果数据不足，cause 必须为 unknown 并在 caveats 说明。`;
    const payload = {
      fromRevision: comparison.fromTask?.revision ?? null,
      toRevision: comparison.toTask.revision,
      summary: comparison.summary,
      changes: comparison.changes.slice(0, 20).map((c) => ({
        candidateKey: c.candidateKey,
        changeType: c.changeType,
        fields: c.fields,
        cause: c.cause,
        causeConfidence: c.causeConfidence,
        summary: c.summary,
        decisionImpact: c.decisionImpact,
      })),
    };
    const content = await chatWithUserModel(cfg.id, [
      { role: "system", content: system },
      { role: "user", content: JSON.stringify(payload) },
    ]);
    const jsonText = content.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    const raw = JSON.parse(jsonText.slice(jsonText.indexOf("{"), jsonText.lastIndexOf("}") + 1)) as {
      summary?: unknown;
      causes?: unknown;
      caveats?: unknown;
    };
    const causes = Array.isArray(raw.causes)
      ? raw.causes
          .filter((x): x is { candidateKey: string; cause: string; explanation: string } =>
            Boolean(x && typeof x === "object" && "candidateKey" in x && "explanation" in x))
          .slice(0, 20)
      : [];
    return {
      summary: typeof raw.summary === "string" && raw.summary.length > 0 ? raw.summary.slice(0, 2000) : deterministicSummary,
      causes,
      caveats: Array.isArray(raw.caveats) ? raw.caveats.filter((x): x is string => typeof x === "string").slice(0, 10) : [],
      source: "model",
      model: { configId: cfg.id, displayName: cfg.displayName, modelId: cfg.modelId },
    };
  } catch {
    return {
      summary: deterministicSummary + " 模型解释失败，已回退确定性摘要。",
      causes: deterministicCauses,
      caveats: ["模型输出不可用；未编造原因。"],
      source: "deterministic",
      model: null,
    };
  }
}
