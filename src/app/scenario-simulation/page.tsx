import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { SimulationPanel } from "@/features/scenario-simulation/panel";
import { SCENARIO_PRESETS } from "@/services/scenario";
import { getCurrentCityKey } from "@/lib/city-context";
import { CityDataNotice } from "@/components/city-data-notice";
import { dedupeCandidatesForDisplay } from "@/services/candidate-display";

export const dynamic = "force-dynamic";

/**
 * 多方案情景模拟页（V2.1）。
 * 服务端只提供"真实输入"：库内候选、库内竞品样本、预设权重定义；
 * 计算全部在 /api/decision/scenario 内按 six_dim_v2 确定性完成。
 */
export default async function ScenarioSimulationPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const [candidateRows, stations] = await Promise.all([
    prisma.candidate.findMany({
      where: { cityKey },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, lng: true, lat: true, createdAt: true, metricsSnapshot: { select: { id: true } } },
    }),
    prisma.poi.findMany({
      where: { cityKey, category: "charging_station" },
      orderBy: { name: "asc" },
      take: 60,
      select: { id: true, name: true },
    }),
  ]);
  const candidates = dedupeCandidatesForDisplay(candidateRows).items;

  return (
    <div className="space-y-4 p-5">
      <CityDataNotice cityKey={cityKey} />
      <SimulationPanel
        candidates={candidates.map((c) => ({ id: c.id, name: c.displayName, hasMetrics: Boolean(c.metricsSnapshot) }))}
        stations={stations.map((s) => ({ id: s.id, name: s.name }))}
        presets={SCENARIO_PRESETS.map((p) => ({ key: p.key, name: p.name, intent: p.intent, weights: p.weights }))}
      />
    </div>
  );
}
