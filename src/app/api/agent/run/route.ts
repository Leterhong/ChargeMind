import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { chatWithUserModel, type ChatMessage } from "@/services/model-client";
import { scoreCandidate } from "@/services/scoring";
import { logger } from "@/lib/logger";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { assertOwnedModelConfig } from "@/lib/model-config-access";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const runSchema = z.object({
  task: z.enum(["site_review", "supply_summary"]),
  candidateId: z.string().optional(),
  configId: z.string().optional(), // 需要 AI 解读时必填；纯数据任务不调用模型
  withAiInterpretation: z.boolean().default(false),
});

/**
 * Agent 编排：确定性取数与计算在服务端完成；
 * 仅当 withAiInterpretation=true 且用户已选择模型配置时才调用模型。
 * 未配置模型时绝不自动发起模型调用。
 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = runSchema.parse(await req.json());
    const cityKey = await getCurrentCityKey();
    const steps: Array<{ step: string; status: "done" | "skipped"; summary: string }> = [];

    // 步骤1：取数（数据库内真实 POI，仅当前城市）
    const competitors = await prisma.poi.findMany({ where: { category: "charging_station", cityKey } });
    steps.push({ step: "取数", status: "done", summary: `读取本城（${cityKey}）竞品充电站样本 ${competitors.length} 站（库内真实 POI）` });

    // 步骤2：确定性计算
    let analysis: Record<string, unknown> = {};
    if (body.task === "site_review") {
      if (!body.candidateId) throw Errors.invalid("site_review 任务需要 candidateId");
      const candidate = await prisma.candidate.findUnique({ where: { id: body.candidateId } });
      if (!candidate) throw Errors.notFound("候选点");
      if (candidate.cityKey !== cityKey) throw Errors.invalid("候选不属于当前城市，请先切换城市");
      const result = scoreCandidate(candidate, competitors);
      analysis = { candidate: { id: candidate.id, name: candidate.name }, ...result };
      steps.push({ step: "评分计算", status: "done", summary: `演示口径 ${result.caliber} 总分 ${result.total}` });
    } else {
      const snapshot = await prisma.supplySnapshot.findFirst({ where: { cityKey }, orderBy: { collectedAt: "desc" } });
      if (!snapshot) throw Errors.notFound("供给快照");
      analysis = {
        areaName: snapshot.areaName,
        radiusM: snapshot.radiusM,
        categoryCounts: snapshot.categoryCounts,
        subjectCounts: snapshot.subjectCounts,
        note: snapshot.note,
      };
      steps.push({ step: "供给汇总", status: "done", summary: `读取快照「${snapshot.areaName}」` });
    }

    // 步骤3：AI 解读（可选，用户配置驱动）
    let aiInterpretation: string | null = null;
    if (body.withAiInterpretation) {
      if (!body.configId) throw Errors.notConfigured("AI 解读（请先在设置中选择模型配置）");
      // 公共部署 BYOK 边界：只能使用当前浏览器自己的模型配置
      const owned = await assertOwnedModelConfig(req, body.configId);
      if (!owned) throw Errors.notConfigured("AI 解读（请先在设置中选择模型配置）");
      const messages: ChatMessage[] = [
        {
          role: "system",
          content:
            "你是充电设施选址分析助手。基于给定的真实数据 JSON 输出简明业务解读（3-5 条要点）。" +
            "不得编造数据中不存在的数字；演示口径必须提示未经业务验证。",
        },
        { role: "user", content: JSON.stringify(analysis) },
      ];
      aiInterpretation = await chatWithUserModel(body.configId, messages);
      steps.push({ step: "AI 解读", status: "done", summary: "已按用户配置模型生成解读" });
    } else {
      steps.push({ step: "AI 解读", status: "skipped", summary: "未启用（未配置或未勾选，不发起模型调用）" });
    }

    logger.info("agent_run", { task: body.task, ai: body.withAiInterpretation });
    return ok({ task: body.task, steps, analysis, aiInterpretation });
  } catch (e) {
    return handleApiError(e, "agent.run");
  }
}
