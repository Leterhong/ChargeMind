import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireCity } from "@/lib/city";
import { getAmapJsapiSetting } from "@/services/app-settings";
import { InvestmentWorkbench } from "@/features/ai-agent/investment-workbench";

export const dynamic = "force-dynamic";

export default async function AiAgentPage() {
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const city = await requireCity(cityKey);
  const [tasks, models, amap] = await Promise.all([
    prisma.agentTask.findMany({
      where: { cityAdcode: cityKey },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        status: true,
        progress: true,
        requirement: true,
        summary: true,
        reportId: true,
        createdAt: true,
        _count: { select: { candidates: true } },
      },
    }),
    prisma.modelConfig.findMany({
      where: { enabled: true },
      orderBy: { createdAt: "asc" },
      select: { id: true, displayName: true, modelName: true, enabled: true, toolCallingSupported: true, capabilities: true, lastProbeAt: true },
    }),
    getAmapJsapiSetting(),
  ]);

  return (
    <InvestmentWorkbench
      city={{ adcode: city.adcode, name: city.name }}
      models={models.map((m) => ({ ...m, capabilities: (m.capabilities ?? null) as never, lastProbeAt: m.lastProbeAt?.toISOString() ?? null }))}
      initialTasks={tasks.map((t) => ({
        id: t.id,
        status: t.status,
        progress: t.progress,
        requirement: t.requirement as never,
        summary: t.summary,
        reportId: t.reportId,
        candidateCount: t._count.candidates,
        createdAt: t.createdAt.toISOString(),
      }))}
      jsapiKey={amap.key}
      securityCode={amap.securityCode}
    />
  );
}
