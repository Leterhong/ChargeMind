import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { resolveCity } from "@/lib/city";
import { getAmapJsapiSettingForOwner } from "@/services/user-amap-settings";
import { listInvestigations } from "@/services/investigation";
import { InvestmentWorkbench } from "@/features/ai-agent/investment-workbench";
import { currentOwnerKey } from "@/lib/visitor";
import { isAdminSession, ownerScope } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export default async function AiAgentPage({ searchParams }: { searchParams?: Promise<{ task?: string | string[] }> }) {
  const session = await requireAdminPage();
  const sp = searchParams ? await searchParams : {};
  const requestedTaskId = typeof sp.task === "string" ? sp.task : null;
  const cityKey = await getCurrentCityKey();
  // 行政区划未初始化（例如首次启动未配置 AMAP_WEBSERVICE_KEY）时不能让整页 500：
  // 回退为展示城市码，数据区域由空态/提示承担。
  const city = (await resolveCity(cityKey)) ?? { adcode: cityKey, name: cityKey };
  const ownerKey = await currentOwnerKey();
  const requestedTask = requestedTaskId
    ? (await prisma.agentTask.findFirst({ where: { id: requestedTaskId, cityAdcode: cityKey, ...ownerScope(session, ownerKey) }, select: { id: true } }))?.id ?? null
    : null;
  const [investigations, legacyTasks, unlinkedReports, models, amap] = await Promise.all([
    listInvestigations(cityKey, 10, 0, ownerKey, isAdminSession(session)),
    prisma.agentTask.findMany({
      where: { cityAdcode: cityKey, investigationId: null, ...ownerScope(session, ownerKey) },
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
      where: { cityKey, taskId: null, ...ownerScope(session, ownerKey) },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, title: true, version: true, createdAt: true },
    }),
    prisma.modelConfig.findMany({
      where: { enabled: true, visitorId: ownerKey ?? "__none__", scope: "visitor" },
      orderBy: { createdAt: "asc" },
      select: { id: true, displayName: true, modelName: true, enabled: true, toolCallingSupported: true, capabilities: true, lastProbeAt: true },
    }),
    getAmapJsapiSettingForOwner(ownerKey),
  ]);
  // Open the newest completed investigation so the evidence map is the first thing
  // a returning user sees instead of an empty workspace. An explicit ?task= still wins.
  const latestInvestigationTaskId =
    investigations.flatMap((inv) => inv.versions).find((version) => version.status === "succeeded")?.taskId ?? null;
  const latestLegacyTaskId = legacyTasks.find((task) => task.status === "succeeded")?.id ?? null;
  const initialTaskId = requestedTask ?? latestInvestigationTaskId ?? latestLegacyTaskId;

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
