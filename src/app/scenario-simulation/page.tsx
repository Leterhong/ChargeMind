import { prisma } from "@/lib/prisma";
import { DecisionWorkbench } from "@/features/decision/workbench";
import { DIMENSIONS, DEFAULT_WEIGHTS } from "@/services/decision-engine";

export const dynamic = "force-dynamic";

export default async function ScenarioSimulationPage() {
  const candidates = await prisma.candidate.findMany({
    orderBy: { createdAt: "asc" },
    include: { feasibility: true, metricsSnapshot: { select: { computedAt: true } } },
  });
  return (
    <DecisionWorkbench
      candidates={candidates.map((c) => ({
        id: c.id,
        name: c.name,
        hasMetrics: Boolean(c.metricsSnapshot),
        feasibility: c.feasibility
          ? { powerCapacityOk: c.feasibility.powerCapacityOk, landLeaseYears: c.feasibility.landLeaseYears, fireCompliant: c.feasibility.fireCompliant }
          : null,
      }))}
      dimensions={DIMENSIONS.map((d) => ({ key: d.key, label: d.label }))}
      defaultWeights={DEFAULT_WEIGHTS}
    />
  );
}