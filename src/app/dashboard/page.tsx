import { requireAdminPage } from "@/lib/page-guard";
import Link from "next/link";
import {
  ArrowUpRight,
  Bot,
  Database,
  KeyRound,
  MapPin,
  Radar,
  ShieldCheck,
} from "lucide-react";
import { prisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { getAmapJsapiSettingForOwner, getUserAmapConfig } from "@/services/user-amap-settings";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCityStatus } from "@/services/city-status";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { SupplyChart } from "@/features/dashboard/supply-chart";
import { getDataset } from "@/services/city-dataset";
import { assessDataQuality } from "@/services/data-quality";
import { listInvestigations } from "@/services/investigation";
import { currentOwnerKey } from "@/lib/visitor";
import { isAdminSession, ownerScope } from "@/lib/access-control";
import { formatDate, formatDay } from "@/lib/utils";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  const session = await requireAdminPage();
  const isAdmin = isAdminSession(session);
  const cityKey = await getCurrentCityKey();
  const ownerKey = await currentOwnerKey();
  const cityStatus = await getCityStatus(cityKey);
  const env = getServerEnv();
  const jsapi = await getAmapJsapiSettingForOwner(ownerKey);
  const ownAmap = await getUserAmapConfig(ownerKey);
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
    prisma.modelConfig.count({ where: { enabled: true, visitorId: ownerKey ?? "__none__", scope: "visitor" } }),
    getDataset(cityKey),
    assessDataQuality(cityKey),
    listInvestigations(cityKey, 3, 0, ownerKey, isAdminSession(session)),
    prisma.report.findMany({ where: { cityKey, taskId: { not: null }, ...ownerScope(session, ownerKey) }, orderBy: { createdAt: "desc" }, take: 3, select: { id: true, title: true, createdAt: true } }),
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
    { label: "Web 服务取数", ok: Boolean(ownAmap.webServiceKey || env.AMAP_WEBSERVICE_KEY), hint: ownAmap.webServiceKey ? "已配置（我的 Key）" : env.AMAP_WEBSERVICE_KEY ? "已配置（平台默认）" : "未配置：可在设置页填写自己的 Web 服务 Key", icon: KeyRound },
    { label: "JSAPI 地图", ok: jsapi.source !== "none", hint: ownAmap.jsapiKey && ownAmap.securityCode ? "已配置（我的 Key）" : jsapi.source === "db" ? "已配置（平台默认）" : jsapi.source === "env" ? "已配置（平台环境变量）" : "未配置：可在设置页填写自己的 JSAPI Key", icon: MapPin },
    { label: "AI 模型", ok: modelCount > 0, hint: modelCount > 0 ? `${modelCount} 个启用配置` : "未配置（不会发起模型调用）", icon: Bot },
  ];
  const myConfigs = [
    { label: "我的 AI 模型", ok: modelCount > 0, hint: modelCount > 0 ? `${modelCount} 个启用配置` : "当前账号未配置：不会发起模型调用", icon: Bot },
    { label: "我的 JSAPI 地图 Key", ok: Boolean(ownAmap.jsapiKey && ownAmap.securityCode), hint: ownAmap.jsapiKey && ownAmap.securityCode ? "已配置（我的 Key）" : "当前账号未配置：地图使用默认底图；可到设置页填写自己的 Key", icon: MapPin },
    { label: "我的 Web 服务 Key", ok: Boolean(ownAmap.webServiceKey), hint: ownAmap.webServiceKey ? "已配置（我的 Key）" : "当前账号未配置：用自己的 Key 采集前需填写", icon: KeyRound },
  ];
  const displayConfigs = isAdmin ? configs : myConfigs;
  const repLabel = quality.level === "high" ? "较高" : quality.level === "medium" ? "中等" : "偏低";
  const repCaveat =
    quality.level === "high"
      ? "代表性较高"
      : quality.level === "medium"
        ? "代表性中等，仍需留意覆盖"
        : "代表性偏低，结论需降级";
  const radarStrong = quality.level === "high" ? "较高" : quality.sufficient ? "可用" : "不足";
  const radarSub = quality.level === "high" ? "数据代表性" : quality.sufficient ? "可用于研判" : "先补数据";
  const collectedLabel = dataset?.lastCollectedAt ? formatDay(dataset.lastCollectedAt) : "无";

  return (
    <div className="cm-dashboard">
      <section className="cm-dash-hero" aria-labelledby="dashboard-title">
        <div className="cm-dash-hero-main">
          <div className="cm-dash-hero-topline">
            <span className="cm-dash-city">
              <MapPin size={14} strokeWidth={1.9} aria-hidden="true" />
              {cityStatus.cityName} · adcode {cityStatus.adcode}
              {!cityStatus.centerVerified && " · 中心为示意坐标"}
            </span>
            <span className="cm-dash-rep">
              <span className="cm-dash-rep-dot" data-level={quality.level} aria-hidden="true" />
              数据{quality.sufficient ? "可用于研判" : "尚不足"} · 代表性{repLabel}
            </span>
          </div>

          <h1 id="dashboard-title">城市投资态势</h1>
          <p className="cm-dash-lede">
            全部指标仅统计本城数据 · 数据非收益/ROI · {repCaveat}。最近采集 {collectedLabel}。
          </p>

          <div className="cm-dash-actions">
            <Link href="/site-selection" className="cm-dash-action-primary">
              进入智能选址 <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
            <Link href="/ai-agent" className="cm-dash-action-ghost">
              <Bot size={15} aria-hidden="true" /> 发起 AI 投资调查
            </Link>
          </div>
        </div>

        <div className="cm-dash-hero-visual">
          <div className="cm-dash-radar">
            <svg viewBox="0 0 200 200" fill="none" aria-hidden="true">
              <defs>
                <radialGradient id="cm-radar-disc" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(100 100) rotate(90) scale(86)">
                  <stop stopColor="#1F4BFF" stopOpacity="0.25" />
                  <stop offset="1" stopColor="#1F4BFF" stopOpacity="0" />
                </radialGradient>
              </defs>
              <circle cx="100" cy="100" r="86" fill="url(#cm-radar-disc)" stroke="rgba(175,201,241,0.32)" />
              <circle cx="100" cy="100" r="62" stroke="rgba(175,201,241,0.24)" strokeDasharray="3 7" />
              <circle cx="100" cy="100" r="38" stroke="rgba(175,201,241,0.23)" />
              <path d="M100 14V186M14 100H186" stroke="rgba(175,201,241,0.17)" />
              <path d="M39.3 39.3L160.7 160.7M160.7 39.3L39.3 160.7" stroke="rgba(175,201,241,0.11)" />
              <g className="cm-radar-sweep">
                <path d="M100 100L100 14A86 86 0 0 1 166 57Z" fill="rgba(200,241,105,0.14)" />
                <path d="M100 100L100 14" stroke="#C8F169" strokeOpacity="0.7" strokeWidth="1.2" />
              </g>
              <circle cx="100" cy="100" r="5" fill="#C8F169" />
              <circle cx="100" cy="100" r="10" stroke="#C8F169" strokeOpacity="0.35" />
              <circle cx="137" cy="72" r="4.5" fill="#FFAD36" />
              <circle cx="137" cy="72" r="9" stroke="#FFAD36" strokeOpacity="0.35" />
              <circle cx="69" cy="133" r="4" fill="#66C7FF" />
              <circle cx="69" cy="133" r="8.5" stroke="#66C7FF" strokeOpacity="0.3" />
              <circle cx="154" cy="137" r="3" fill="#C8F169" fillOpacity="0.7" />
            </svg>
            <div className="cm-dash-radar-copy" data-state={quality.sufficient ? "ready" : "limited"}>
              <strong data-wide="true">{radarStrong}</strong>
              <span>{radarSub}</span>
            </div>
          </div>
          <p className="cm-dash-visual-caption">
            {quality.level === "high" ? "空间分析示意 · 非真实地图" : `代表性${repLabel} · 结论需结合覆盖范围`}
          </p>
        </div>
      </section>

      {!cityStatus.hasData && (
        <div className="cm-dash-banner rounded-card border border-amber-200 bg-[#fff8e9] p-3.5 text-xs leading-relaxed text-warning">
          <div className="font-semibold">{cityStatus.cityName}尚未建立数据，本页指标为 0 属正常现象（不会用其他城市数据代替）</div>
          <ul className="mt-1 list-disc pl-4">
            {cityStatus.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-6 space-y-2.5">
        <div className="cm-dash-section-head">
          <div>
            <h2>城市决策底图</h2>
            <p>由当前城市库内数据汇总，每一项都能进入对应的工作台继续核查。</p>
          </div>
          <Badge tone="gray">采集 {collectedLabel}</Badge>
        </div>
        <div className="cm-metric-board">
          {kpis.map((k) => (
            <Link key={k.label} href={k.href} className="cm-metric-cell">
              <span className="cm-metric-label">
                {k.label}
                <ArrowUpRight size={14} strokeWidth={1.9} aria-hidden="true" />
              </span>
              <span className="cm-metric-value block">{k.value}</span>
              <span className="cm-metric-hint block">{k.hint}</span>
            </Link>
          ))}
        </div>
      </div>

      <div className="cm-dashboard-grid cm-dashboard-grid-main mt-4">
        <Card>
          <CardHeader>
            <CardTitle className="cm-card-title-lg">供给盘点 · {snapshot?.areaName ?? "暂无快照"}</CardTitle>
            <CardDescription>
              {snapshot
                ? `阶段0真实统计（${snapshot.collectedAt.toISOString().slice(0, 10)}），POI 记录口径，非枪数`
                : "该城市尚无供给盘点"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {snapshot ? (
              <SupplyChart counts={snapshot.categoryCounts as Record<string, number>} />
            ) : (
              <div className="flex h-64 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-[#d7e2ef] bg-[#f8fafd] text-center">
                <span className="grid h-11 w-11 place-items-center rounded-full bg-[#eaf0fb] text-[#6683ae]">
                  <Radar size={20} strokeWidth={1.7} aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[13px] font-semibold text-[#3e5572]">暂无供给快照数据</p>
                  <p className="mt-1 text-[11px] text-ink-muted">前往「全国城市」发起采集，完成后这里会显示分类盘点。</p>
                </div>
              </div>
            )}
            {snapshot?.note && <p className="mt-3 text-xs leading-relaxed text-ink-muted">{snapshot.note}</p>}
          </CardContent>
        </Card>

        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle className="cm-card-title-lg">{isAdmin ? "平台系统配置状态（仅管理员可见）" : "我的配置状态"}</CardTitle>
            <CardDescription>
              {isAdmin
                ? "服务器与平台默认配置，以及管理员自己的 Key；普通用户不显示此卡片，个人配置请在设置页查看"
                : "仅显示当前账号自己的配置，不包含服务器、平台默认 Key 或其他访问者的信息"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col">
            <div className="cm-config-list">
              {displayConfigs.map((c) => {
                const Icon = c.icon;
                return (
                  <div key={c.label} className="cm-config-row">
                    <span className="cm-config-icon" data-ok={c.ok}>
                      <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                    </span>
                    <span className="cm-config-text">
                      <strong>{c.label}</strong>
                      <span title={c.hint}>{c.hint}</span>
                    </span>
                    <span className="cm-config-dot" data-ok={c.ok} title={c.ok ? "就绪" : "待配置"} />
                    <span className="sr-only">{c.ok ? "就绪" : "待配置"}</span>
                  </div>
                );
              })}
            </div>
            <p className="mt-auto border-t border-[#e7edf5] pt-3 text-[11px] leading-relaxed text-[#62758e]">
              {isAdmin ? "数据合规：业务数据仅经高德开放平台 API 获取；平台内分析数据不外带。" : <>个人 Key 只属于当前账号。<Link href="/settings" className="font-medium text-primary hover:underline">管理我的配置 →</Link></>}
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="cm-dashboard-grid cm-dashboard-grid-even mt-4">
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle className="cm-card-title-lg">数据质量与代表性</CardTitle>
            <CardDescription>需求 POI 是代理指标，不等于真实需求</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col">
            <div className="cm-quality-grid">
              <div className="cm-quality-cell">
                <span>500m 格网占用</span>
                <strong>{(quality.occupancy500m * 100).toFixed(1)}%</strong>
              </div>
              <div className="cm-quality-cell">
                <span>头部 5% 集中度</span>
                <strong>{(quality.topGridShare * 100).toFixed(0)}%</strong>
              </div>
              <div className="cm-quality-cell">
                <span>覆盖区县</span>
                <strong>{quality.districtsCovered}</strong>
              </div>
              <div className="cm-quality-cell">
                <span>需求 POI</span>
                <strong>{quality.demandPoiCount}</strong>
              </div>
            </div>
            <p className="cm-quality-note">{quality.notes[0] ?? "数据代表性需结合覆盖范围判断。"}</p>
            <p className="cm-quality-thresholds">
              {quality.level === "high" ? "已达到「高」：" : "提升为「高」需同时满足："}市域内 500m 格网占用 ≥35% · 头部 5%
              集中度 ≤60% · 覆盖 ≥3 个区县。当前{" "}
              {(quality.occupancy500m * 100).toFixed(1)}% · {(quality.topGridShare * 100).toFixed(0)}% ·{" "}
              {quality.districtsCovered} 个。
            </p>
            <div className="mt-auto flex flex-wrap gap-x-4 gap-y-2 self-start pt-3.5">
              <Link href="/ai-agent" className="cm-link-arrow">
                进入 AI 投资调查 <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
              <Link href="/cities" className="cm-link-arrow">
                扩容城市数据 <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            </div>
          </CardContent>
        </Card>

        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle className="cm-card-title-lg">最近调查</CardTitle>
            <CardDescription>同一投资问题的版本链</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col">
            {investigations.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[#d7e2ef] bg-[#f8fafd] px-4 py-6 text-center text-xs text-ink-muted">
                暂无调查，可到 AI 助手创建。
              </p>
            ) : (
              <div className="cm-dash-list">
                {investigations.map((inv, index) => (
                  <Link key={inv.id} href="/ai-agent" className="cm-dash-list-item">
                    <span className="cm-dash-list-index">{String(index + 1).padStart(2, "0")}</span>
                    <span className="cm-dash-list-body">
                      <span className="cm-dash-list-title">{inv.title}</span>
                      <span className="cm-dash-list-meta">
                        {inv.taskCount} 个版本 · {formatDay(inv.updatedAt)}
                      </span>
                    </span>
                    <Badge tone="blue" className="mt-0.5 shrink-0">V{inv.currentRevision}</Badge>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle className="cm-card-title-lg">最近决策报告</CardTitle>
            <CardDescription>仅列出已归属任务的报告</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col">
            {recentReports.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[#d7e2ef] bg-[#f8fafd] px-4 py-6 text-center text-xs text-ink-muted">
                暂无报告。
              </p>
            ) : (
              <div className="cm-dash-list">
                {recentReports.map((r) => (
                  <a
                    key={r.id}
                    href={`/api/reports/${r.id}/export`}
                    target="_blank"
                    rel="noreferrer"
                    className="cm-dash-list-item"
                  >
                    <span className="cm-dash-list-index">
                      <ShieldCheck size={14} strokeWidth={1.8} aria-hidden="true" />
                    </span>
                    <span className="cm-dash-list-body">
                      <span className="cm-dash-list-title">{r.title}</span>
                      <span className="cm-dash-list-meta">{formatDate(r.createdAt)}</span>
                    </span>
                    <ArrowUpRight size={15} className="mt-1 shrink-0 text-[#8198b8]" aria-hidden="true" />
                    <span className="sr-only">（在新窗口打开）</span>
                  </a>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
