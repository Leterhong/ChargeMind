import { requireAdminPage } from "@/lib/page-guard";
import Link from "next/link";
import { MapPin, Database, Bot, KeyRound } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCityStatus } from "@/services/city-status";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { SupplyChart } from "@/features/dashboard/supply-chart";
import { getDataset } from "@/services/city-dataset";
import { assessDataQuality } from "@/services/data-quality";
import { listInvestigations } from "@/services/investigation";
import { currentVisitorId } from "@/lib/visitor";
import { isAdminSession, ownerScope } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  const session = await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const visitorId = await currentVisitorId();
  const cityStatus = await getCityStatus(cityKey);
  const env = getServerEnv();
  const jsapi = await getAmapJsapiSetting();
  // V2.2：所有指标按当前城市过滤，绝不混入其他城市数据
  const [poiCount, charging, demandPoi, candidates, scored, snapshot, modelCount, dataset, quality, investigations, recentReports] = await Promise.all([
    prisma.poi.count({ where: { cityKey } }),
    prisma.poi.count({ where: { cityKey, category: "charging_station" } }),
    prisma.poi.count({ where: { cityKey, category: { not: "charging_station" } } }),
    prisma.candidate.count({ where: { cityKey } }),
    prisma.decisionScore
      .findMany({ where: { candidate: { cityKey } }, select: { candidateId: true }, distinct: ["candidateId"] })
      .then((r) => r.length),
    prisma.supplySnapshot.findFirst({ where: { cityKey }, orderBy: { collectedAt: "desc" } }),
    prisma.modelConfig.count({ where: { enabled: true, visitorId: visitorId ?? "__none__", scope: "visitor" } }),
    getDataset(cityKey),
    assessDataQuality(cityKey),
    listInvestigations(cityKey, 3, 0, visitorId, isAdminSession(session)),
    prisma.report.findMany({ where: { cityKey, taskId: { not: null }, ...ownerScope(session, visitorId) }, orderBy: { createdAt: "desc" }, take: 3, select: { id: true, title: true, createdAt: true } }),
  ]);

  const kpis = [
    { label: "库内 POI", value: poiCount, href: "/business-analysis", hint: "仅当前城市" },
    { label: "充电站样本", value: charging, href: "/competitor-analysis", hint: "POI 口径，非枪数" },
    { label: "需求 POI（代理）", value: demandPoi, href: "/business-analysis", hint: "不是真实车辆需求" },
    { label: "选址候选", value: candidates, href: "/site-selection", hint: "库内候选点" },
    { label: "已评分候选", value: scored, href: "/decision-reports", hint: "确定性评分" },
    { label: "类别完整度", value: `${Math.round((dataset?.completeness ?? 0) * 100)}%`, href: "/settings", hint: "非空间覆盖率" },
  ];
  const configs = [
    { label: "数据库", ok: true, hint: "PostgreSQL 已连接（页面数据即来自库内）", icon: Database },
    { label: "Web 服务取数", ok: Boolean(env.AMAP_WEBSERVICE_KEY), hint: env.AMAP_WEBSERVICE_KEY ? "已配置" : "未配置 AMAP_WEBSERVICE_KEY", icon: KeyRound },
    { label: "JSAPI 地图", ok: jsapi.source !== "none", hint: jsapi.source === "db" ? "已配置（设置页）" : jsapi.source === "env" ? "已配置（环境变量）" : "未配置：可在设置页填写 Web端 JS API Key", icon: MapPin },
    { label: "AI 模型", ok: modelCount > 0, hint: modelCount > 0 ? `${modelCount} 个启用配置` : "未配置（不会发起模型调用）", icon: Bot },
  ];

  return (
    <div className="mx-auto max-w-[1680px] space-y-4 p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-primary-deep">城市投资态势</h1>
          <p className="mt-1 text-xs text-ink-muted">
            {cityStatus.cityName}（adcode {cityStatus.adcode}{cityStatus.centerVerified ? "" : "，中心为示意坐标"}） · 全部指标仅统计本城数据 · 数据非收益/ROI
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={quality.level === "high" ? "teal" : quality.level === "medium" ? "blue" : "amber"}>数据代表性 {quality.level}</Badge>
          <Badge tone="gray">采集 {dataset?.lastCollectedAt ? new Date(dataset.lastCollectedAt).toLocaleDateString("zh-CN") : "无"}</Badge>
        </div>
      </div>

      {!cityStatus.hasData && (
        <div className="rounded-card border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-warning">
          <div className="font-semibold">{cityStatus.cityName}尚未建立数据，本页指标为 0 属正常现象（不会用其他城市数据代替）</div>
          <ul className="mt-1 list-disc pl-4">
            {cityStatus.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {kpis.map((k) => (
          <Link key={k.label} href={k.href}>
            <Card className="h-full transition-shadow hover:shadow-pop">
              <CardContent className="p-4">
                <div className="text-xs text-ink-muted">{k.label}</div>
                <div className="mt-1 text-2xl font-bold text-primary-deep">{k.value}</div>
                <div className="mt-1 text-[10px] text-ink-muted">{k.hint}</div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>供给盘点 · {snapshot?.areaName ?? "暂无快照"}</CardTitle>
            <CardDescription>
              {snapshot
                ? `阶段0真实统计（${snapshot.collectedAt.toISOString().slice(0, 10)}），POI 记录口径，非枪数`
                : "请先运行数据种子或配置取数"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {snapshot ? (
              <SupplyChart counts={snapshot.categoryCounts as Record<string, number>} />
            ) : (
              <div className="py-8 text-center text-sm text-ink-muted">暂无供给快照数据</div>
            )}
            {snapshot?.note && <p className="mt-2 text-xs text-ink-muted">{snapshot.note}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>系统配置状态</CardTitle>
            <CardDescription>未配置项不影响其他功能，按提示补齐即可</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {configs.map((c) => {
              const Icon = c.icon;
              return (
                <div key={c.label} className="flex items-center gap-2.5 text-sm">
                  <Icon size={16} className="shrink-0 text-ink-muted" />
                  <span className="font-medium">{c.label}</span>
                  <Badge tone={c.ok ? "teal" : "amber"} className="ml-auto">
                    {c.ok ? "就绪" : "待配置"}
                  </Badge>
                  <span className="hidden text-xs text-ink-muted xl:inline">{c.hint}</span>
                </div>
              );
            })}
            <p className="border-t border-surface-border pt-3 text-xs leading-relaxed text-ink-muted">
              数据合规：业务数据仅经高德开放平台 API 获取；平台内分析数据不外带。
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>数据质量与代表性</CardTitle>
            <CardDescription>需求 POI 是代理指标，不等于真实需求</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-md bg-surface-muted p-2">
                <div className="text-[11px] text-ink-muted">500m 格网占用</div>
                <div className="mt-0.5 text-lg font-semibold text-primary-deep">{(quality.occupancy500m * 100).toFixed(1)}%</div>
              </div>
              <div className="rounded-md bg-surface-muted p-2">
                <div className="text-[11px] text-ink-muted">头部 5% 集中度</div>
                <div className="mt-0.5 text-lg font-semibold text-primary-deep">{(quality.topGridShare * 100).toFixed(0)}%</div>
              </div>
              <div className="rounded-md bg-surface-muted p-2">
                <div className="text-[11px] text-ink-muted">覆盖区县</div>
                <div className="mt-0.5 text-lg font-semibold text-primary-deep">{quality.districtsCovered}</div>
              </div>
              <div className="rounded-md bg-surface-muted p-2">
                <div className="text-[11px] text-ink-muted">需求 POI</div>
                <div className="mt-0.5 text-lg font-semibold text-primary-deep">{quality.demandPoiCount}</div>
              </div>
            </div>
            <p className="rounded-md bg-amber-50 p-2 leading-relaxed text-amber-800">
              {quality.notes[0] ?? "数据代表性需结合覆盖范围判断。"}
            </p>
            <Link href="/ai-agent" className="inline-flex items-center gap-1 text-primary hover:underline">
              进入 AI 投资调查 <span aria-hidden>→</span>
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>最近调查</CardTitle>
            <CardDescription>同一投资问题的版本链</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {investigations.length === 0 ? (
              <p className="text-ink-muted">暂无调查，可到 AI 助手创建。</p>
            ) : (
              investigations.map((inv) => (
                <Link key={inv.id} href="/ai-agent" className="block rounded-md border border-surface-border px-2 py-1.5 hover:bg-surface-muted">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-ink">{inv.title}</span>
                    <Badge tone="blue">V{inv.currentRevision}</Badge>
                  </div>
                  <div className="mt-0.5 text-[11px] text-ink-muted">{inv.taskCount} 个版本 · {new Date(inv.updatedAt).toLocaleDateString("zh-CN")}</div>
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>最近决策报告</CardTitle>
            <CardDescription>仅列出已归属任务的报告</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {recentReports.length === 0 ? (
              <p className="text-ink-muted">暂无报告。</p>
            ) : (
              recentReports.map((r) => (
                <a key={r.id} href={`/api/reports/${r.id}/export`} target="_blank" rel="noreferrer" className="block rounded-md border border-surface-border px-2 py-1.5 text-ink hover:bg-surface-muted">
                  <div className="truncate font-medium">{r.title}</div>
                  <div className="mt-0.5 text-[11px] text-ink-muted">{new Date(r.createdAt).toLocaleString("zh-CN")}</div>
                </a>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
