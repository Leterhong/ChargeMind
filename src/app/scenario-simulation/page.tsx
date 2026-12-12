import { prisma } from "@/lib/prisma";
import { SimulationPanel } from "@/features/scenario-simulation/panel";
import { SCENARIO_PRESETS } from "@/services/scenario";

export const dynamic = "force-dynamic";

/**
 * 多方案情景模拟页（V2.1）。
 * 服务端只提供"真实输入"：库内候选、库内竞品样本、预设权重定义；
 * 计算全部在 /api/decision/scenario 内按 six_dim_v2 确定性完成。
 */
export default async function ScenarioSimulationPage() {
  const [candidates, stations] = await Promise.all([
    prisma.candidate.findMany({
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, metricsSnapshot: { select: { id: true } } },
    }),
    prisma.poi.findMany({
      where: { category: "charging_station" },
      orderBy: { name: "asc" },
      take: 60,
      select: { id: true, name: true },
    }),
  ]);

  return (
    <SimulationPanel
      candidates={candidates.map((c) => ({ id: c.id, name: c.name, hasMetrics: Boolean(c.metricsSnapshot) }))}
      stations={stations.map((s) => ({ id: s.id, name: s.name }))}
      presets={SCENARIO_PRESETS.map((p) => ({ key: p.key, name: p.name, intent: p.intent, weights: p.weights }))}
    />
  );
}
