import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireCity } from "@/lib/city";
import { getAmapJsapiSetting } from "@/services/app-settings";
import { listInvestigations } from "@/services/investigation";
import { InvestmentWorkbench } from "@/features/ai-agent/investment-workbench";
import { currentVisitorId } from "@/lib/visitor";

export const dynamic = "force-dynamic";

export default async function AiAgentPage({ searchParams }: { searchParams?: Promise<{ task?: string | string[] }> }) {
  await requireAdminPage();
  const sp = searchParams ? await searchParams : {};
  const requestedTaskId = typeof sp.task === "string" ? sp.task : null;
  const cityKey = await getCurrentCityKey();
  const city = await requireCity(cityKey);
  const visitorId = await currentVisitorId();
  const initialTaskId = requestedTaskId
    ? (await prisma.agentTask.findFirst({ where: { id: requestedTaskId, cityAdcode: cityKey }, select: { id: true } }))?.id ?? null
    : null;
  const [investigations, legacyTasks, unlinkedReports, models, amap] = await Promise.all([
    listInvestigations(cityKey, 10, 0),
    prisma.agentTask.findMany({
      where: { cityAdcode: cityKey, investigationId: null },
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
    prisma.report.findMany({
      where: { cityKey, taskId: null },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, title: true, version: true, createdAt: true },
    }),
    prisma.modelConfig.findMany({
      where: { enabled: true, visitorId: visitorId ?? "__none__", scope: "visitor" },
      orderBy: { createdAt: "asc" },
      select: { id: true, displayName: true, modelName: true, enabled: true, toolCallingSupported: true, capabilities: true, lastProbeAt: true },
    }),
    getAmapJsapiSetting(),
  ]);

  return (
    <InvestmentWorkbench
      city={{ adcode: city.adcode, name: city.name }}
      models={models.map((m) => ({ ...m, capabilities: (m.capabilities ?? null) as never, lastProbeAt: m.lastProbeAt?.toISOString() ?? null }))}
      initialInvestigations={investigations}
      initialTasks={legacyTasks.map((t) => ({
        id: t.id,
        status: t.status,
        progress: t.progress,
        requirement: t.requirement as never,
        summary: t.summary,
        reportId: t.reportId,
        candidateCount: t._count.candidates,
        createdAt: t.createdAt.toISOString(),
      }))}
      unlinkedReports={unlinkedReports.map((r) => ({ id: r.id, title: r.title, version: r.version, createdAt: r.createdAt.toISOString() }))}
      initialTaskId={initialTaskId}
      jsapiKey={amap.key}
      securityCode={amap.securityCode}
    />
  );
}
