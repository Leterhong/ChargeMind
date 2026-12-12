import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { competitionDistance } from "@/services/spatial-analysis";
import type { DimensionResult, MetricsSnapshot } from "@/services/decision-engine";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";

export const dynamic = "force-dynamic";

const schema = z.object({ candidateIds: z.array(z.string().min(1)).min(2).max(4) });

/** 多方案对比：综合评分/周边设施/竞争/可达性/数据完整度/优势/风险，七项全部来自库内记录。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = schema.parse(await req.json());
    // V2.2：对比必须发生在同一城市内（跨城对比的"竞争/覆盖"没有可比性）
    const scopeRows = await prisma.candidate.findMany({
      where: { id: { in: body.candidateIds } },
      select: { id: true, cityKey: true },
    });
    const cities = [...new Set(scopeRows.map((r) => r.cityKey))];
    if (cities.length > 1) throw Errors.invalid(`所选候选跨城市（${cities.join("、")}），不能对比`);
    const currentCity = await getCurrentCityKey();
    if (cities[0] && cities[0] !== currentCity) {
      throw Errors.invalid(`候选所属城市（${cities[0]}）与当前城市（${currentCity}）不一致，请先切换城市`);
    }

    const columns = [];
    for (const cid of body.candidateIds) {
      const candidate = await prisma.candidate.findUnique({
        where: { id: cid },
        include: {
          metricsSnapshot: true,
          feasibility: true,
          decisionScores: { orderBy: { createdAt: "desc" }, take: 1 },
        },
      });
      if (!candidate) throw Errors.notFound(`候选 ${cid}`);
      const latest = candidate.decisionScores[0] ?? null;
      const dims = latest ? (latest.dimensions as unknown as DimensionResult[]) : [];
      const snapshot = candidate.metricsSnapshot ? (candidate.metricsSnapshot.metrics as unknown as MetricsSnapshot) : null;
      const comp = await competitionDistance(cid);

      // 优势/风险：由维度得分与缺失项确定性推导（非 AI 生成）
      const advantages: string[] = [];
      const risks: string[] = [];
      for (const d of dims) {
        if (d.evaluable && d.normalized !== null) {
          if (d.normalized >= 70) advantages.push(`${d.label} ${d.normalized} 分（${d.evidence.slice(0, 60)}…）`);
          if (d.normalized <= 30) risks.push(`${d.label}仅 ${d.normalized} 分`);
        } else {
          risks.push(`${d.label}不可评估：${d.missingReason ?? "数据缺失"}`);
        }
      }
      if (comp.within500 >= 3) risks.push(`500m 内已有 ${comp.within500} 个充电站样本，直接竞争激烈`);
      if (candidate.feasibility && (candidate.feasibility.powerCapacityOk === false || candidate.feasibility.fireCompliant === false)) {
        risks.push("硬约束不满足（电力/消防），一票否决项");
      }

      columns.push({
        candidateId: cid,
        name: candidate.name,
        total: latest?.total ?? null,
        rank: latest?.rank ?? null,
        evaluableWeight: latest?.evaluableWeight ?? null,
        dimensions: dims.map((d) => ({ key: d.key, label: d.label, normalized: d.normalized, evaluable: d.evaluable, evidence: d.evidence, missingReason: d.missingReason ?? null })),
        facilities1km: snapshot?.rings1km ?? null,
        competition: { nearestM: comp.nearestM, within500: comp.within500, within1000: comp.within1000, caliber: comp.meta.caliber },
        accessibility: dims.find((d) => d.key === "accessibility")?.evidence ?? "未实测",
        completeness: latest?.evaluableWeight ?? 0,
        advantages,
        risks,
      });
    }
    return ok({
      columns,
      caliberNote: "对比数据来自各候选最近一次 six_dim_v2 评分与指标快照；缺失维度显示不可评估，不以满分填充；竞品与覆盖仅取本城数据；优势/风险由规则推导，AI 仅可在助手页另行解读",
    });
  } catch (e) {
    return handleApiError(e, "decision.compare");
  }
}