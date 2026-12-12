import { requireAdminPage } from "@/lib/page-guard";
import Link from "next/link";
import { MapPin, Database, Bot, KeyRound } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCityStatus } from "@/services/city-status";
import { CitySwitcher } from "@/components/layout/city-switcher";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { SupplyChart } from "@/features/dashboard/supply-chart";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const cityStatus = await getCityStatus(cityKey);
  const env = getServerEnv();
  const jsapi = await getAmapJsapiSetting();
  // V2.2：所有指标按当前城市过滤，绝不混入其他城市数据
  const [poiCount, charging, candidates, scored, snapshot, modelCount] = await Promise.all([
    prisma.poi.count({ where: { cityKey } }),
    prisma.poi.count({ where: { cityKey, category: "charging_station" } }),
    prisma.candidate.count({ where: { cityKey } }),
    prisma.decisionScore
      .findMany({ where: { candidate: { cityKey } }, select: { candidateId: true }, distinct: ["candidateId"] })
      .then((r) => r.length),
    prisma.supplySnapshot.findFirst({ where: { cityKey }, orderBy: { collectedAt: "desc" } }),
    prisma.modelConfig.count({ where: { enabled: true } }),
  ]);

  const kpis = [
    { label: "库内 POI", value: poiCount, href: "/business-analysis" },
    { label: "充电站样本", value: charging, href: "/competitor-analysis" },
    { label: "选址候选", value: candidates, href: "/site-selection" },
    { label: "已评分候选", value: scored, href: "/decision-reports" },
  ];
  const configs = [
    { label: "数据库", ok: true, hint: "PostgreSQL 已连接（页面数据即来自库内）", icon: Database },
    { label: "Web 服务取数", ok: Boolean(env.AMAP_WEBSERVICE_KEY), hint: env.AMAP_WEBSERVICE_KEY ? "已配置" : "未配置 AMAP_WEBSERVICE_KEY", icon: KeyRound },
    { label: "JSAPI 地图", ok: jsapi.source !== "none", hint: jsapi.source === "db" ? "已配置（设置页）" : jsapi.source === "env" ? "已配置（环境变量）" : "未配置：可在设置页填写 Web端 JS API Key", icon: MapPin },
    { label: "AI 模型", ok: modelCount > 0, hint: modelCount > 0 ? `${modelCount} 个启用配置` : "未配置（不会发起模型调用）", icon: Bot },
  ];

  return (
    <div className="space-y-4 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <CitySwitcher currentKey={cityKey} cityName={cityStatus.cityName} />
        <span className="text-xs text-ink-muted">
          当前城市：{cityStatus.cityName}（adcode {cityStatus.adcode}
          {cityStatus.centerVerified ? "" : "，中心为示意坐标"}）· 全部指标仅统计本城数据
        </span>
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

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {kpis.map((k) => (
          <Link key={k.label} href={k.href}>
            <Card className="transition-shadow hover:shadow-pop">
              <CardContent className="pt-4">
                <div className="text-xs text-ink-muted">{k.label}</div>
                <div className="mt-1 text-3xl font-bold text-primary-deep">{k.value}</div>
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
    </div>
  );
}