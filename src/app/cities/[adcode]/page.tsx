import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight, Database } from "lucide-react";
import { requireAdminPage } from "@/lib/page-guard";
import { getPageConfig } from "@/services/page-data";
import { getRegion, ancestorChain, getBoundary, listChildren } from "@/services/region";
import { resolveCity } from "@/lib/city";
import { computeDatasetStats, getDataset, refreshDataset, DATASET_BUSINESS_TYPE } from "@/services/city-dataset";
import { listTasks } from "@/services/collection";
import { POI_CATEGORIES } from "@/config/poi-categories";
import { Badge } from "@/components/ui/primitives";
import { CityMapInline } from "@/features/cities/city-map-inline";
import { CollectionPanel } from "@/features/cities/collection-panel";
import { formatDate } from "@/lib/utils";
import { currentOwnerKey } from "@/lib/visitor";
import { getUserAmapConfig } from "@/services/user-amap-settings";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  not_started: "未开始",
  collecting: "采集中",
  partial: "部分完成",
  completed: "已完成",
  failed: "采集失败",
};

const CATEGORY_LABEL = new Map(POI_CATEGORIES.map((c) => [c.key, c.label]));

export default async function CityDetailPage({ params }: { params: Promise<{ adcode: string }> }) {
  const session = await requireAdminPage();
  const ownerKey = await currentOwnerKey();
  const { adcode } = await params;

  const region = await getRegion(adcode);
  if (!region) notFound();

  const city = await resolveCity(adcode);
  if (!city) notFound();

  const [chain, stats, dataset, tasks, boundary, cfg, districts, ownAmap, cityPoiRows] = await Promise.all([
    ancestorChain(adcode),
    computeDatasetStats(city.adcode),
    (getDataset(city.adcode) ?? refreshDataset(city.adcode)).catch(() => null),
    listTasks(city.adcode),
    getBoundary(adcode),
    getPageConfig(),
    listChildren(city.adcode, "district"),
    getUserAmapConfig(ownerKey),
    prisma.poi.findMany({
      where: { cityKey: city.adcode },
      orderBy: { id: "asc" },
      select: { id: true, name: true, category: true, lng: true, lat: true, address: true },
    }),
  ]);
  // 地图要给全部已采集类别（充电站、住宅、办公楼、停车场…）；每类均匀抽样约 120 个点，
  // 真正数量仍取 stats.categoryCounts（全量），不让 2.8 万点再次拖慢页面。
  const poiByCategory = new Map<string, typeof cityPoiRows>();
  for (const row of cityPoiRows) {
    const list = poiByCategory.get(row.category);
    if (list) list.push(row);
    else poiByCategory.set(row.category, [row]);
  }
  const cityPoiSample: Array<(typeof cityPoiRows)[number]> = [];
  for (const list of poiByCategory.values()) {
    if (list.length <= 120) {
      cityPoiSample.push(...list);
      continue;
    }
    const step = Math.ceil(list.length / 120);
    for (let i = 0; i < list.length && cityPoiSample.length < (poiByCategory.size * 120); i += step) {
      cityPoiSample.push(list[i]!);
    }
  }

  const status = dataset?.status ?? (stats.recordCount === 0 ? "not_started" : stats.completeness >= 1 ? "completed" : "partial");
  const categoryEntries = POI_CATEGORIES.map((c) => ({ key: c.key, label: c.label, count: stats.categoryCounts[c.key] ?? 0 })).sort((a, b) => b.count - a.count);
  const sourceEntries = Object.entries(stats.sourceSummary).sort((a, b) => b[1] - a[1]);

  return (
    <div className="space-y-4 p-5">
      {/* 面包屑 */}
      <nav className="flex flex-wrap items-center gap-1 text-[12.5px] text-ink-muted">
        <Link href="/cities" className="hover:text-primary-deep">
          全国城市
        </Link>
        {chain.map((c) => (
          <span key={c.adcode} className="flex items-center gap-1">
            <ChevronRight size={12} />
            <span className={c.adcode === adcode ? "font-medium text-ink" : ""}>{c.name}</span>
          </span>
        ))}
      </nav>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* 左：地图 */}
        <div className="flex flex-col lg:col-span-2">
          <div className="mb-2 flex items-center gap-2">
            <h1 className="text-lg font-semibold text-ink">{region.name}</h1>
            <span className="text-xs text-ink-muted">{adcode}</span>
            {region.dataConfidence !== "full" && <Badge tone="amber">数据受限</Badge>}
          </div>
          <div className="min-h-[380px] flex-1 rounded-card border border-surface-border p-1">
            {/* 地图由客户端组件渲染；此处用 RegionMap 需要 jsapi 配置，通过子组件传递 */}
            <CityMapInline
              jsapiKey={cfg.jsapiKey}
              securityCode={cfg.securityCode}
              name={region.name}
              center={[region.centerLng ?? city.center?.[0] ?? 113, region.centerLat ?? city.center?.[1] ?? 35]}
              boundary={boundary}
              poiMarkers={cityPoiSample.map((p) => ({ id: p.id, name: p.name, lng: p.lng, lat: p.lat, address: p.address, category: p.category }))}
              poiCounts={stats.categoryCounts}
              poiTotal={stats.recordCount}
            />
          </div>
          {region.dataConfidence !== "full" && region.unsupportedReason && (
            <div className="mt-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-warning">{region.unsupportedReason}</div>
          )}
        </div>

        {/* 右：数据集统计 */}
        <div className="space-y-3">
          <div className="rounded-card border border-surface-border bg-surface p-4">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
              <Database size={14} className="text-primary" /> 数据集（{DATASET_BUSINESS_TYPE}）
            </div>
            <div className="mt-2 flex items-center gap-2">
              <Badge tone={status === "completed" ? "teal" : status === "partial" ? "amber" : status === "failed" ? "red" : "gray"}>{STATUS_LABEL[status] ?? status}</Badge>
              <span className="text-[12px] text-ink-muted" title="完整度按 10 个预置 POI 类别的覆盖计算，不代表每个采集分片都成功">类别完整度 {Math.round(stats.completeness * 100)}%</span>
            </div>
            <div className="mt-1 text-[10.5px] leading-relaxed text-ink-muted">
              完整度只看 10 个预置 POI 类别是否都有数据；采集任务的成功 / 取消记录见下方「历史任务」。
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="text-lg font-semibold text-ink">{stats.recordCount}</div>
                <div className="text-[10.5px] text-ink-muted">POI</div>
              </div>
              <div>
                <div className="text-lg font-semibold text-ink">{stats.candidatesCount}</div>
                <div className="text-[10.5px] text-ink-muted">候选点</div>
              </div>
              <div>
                <div className="text-lg font-semibold text-ink">{categoryEntries.filter((c) => c.count > 0).length}/10</div>
                <div className="text-[10.5px] text-ink-muted">已有类别</div>
              </div>
            </div>
            {stats.unknownCategories.length > 0 && (
              <div className="mt-3 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-warning">
                非注册表类别（历史遗留，不删）：{stats.unknownCategories.join("、")}
              </div>
            )}
            {stats.lastCollectedAt && <div className="mt-2 text-[11px] text-ink-muted">最后采集：{formatDate(stats.lastCollectedAt)}</div>}
          </div>

          {/* 分类统计 */}
          <div className="rounded-card border border-surface-border bg-surface p-4">
            <div className="text-[13px] font-semibold text-ink">POI 分类</div>
            <div className="mt-2 space-y-1">
              {categoryEntries.map((c) => (
                <div key={c.key} className="flex items-center gap-2 text-[12.5px]">
                  <span className="w-24 shrink-0 text-ink-muted">{c.label}</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink-muted/15">
                    <div className="h-full rounded-full bg-primary" style={{ width: `${stats.recordCount ? Math.min(100, (c.count / stats.recordCount) * 100) : 0}%` }} />
                  </div>
                  <span className="w-12 text-right text-ink">{c.count}</span>
                </div>
              ))}
            </div>
            <div className="mt-3 border-t border-surface-border pt-2 text-[11px] text-ink-muted">
              来源：{sourceEntries.map(([s, n]) => `${s} ${n}`).join(" · ") || "无"}
            </div>
          </div>
        </div>
      </div>

      {/* 采集任务管理（登录用户可用自己的高德 Key 发起采集；数据进入全城共享数据集） */}
      <CollectionPanel
        cityAdcode={city.adcode}
        cityName={city.name}
        datasetCompleteness={stats.completeness}
        presentCategoryCount={categoryEntries.filter((c) => c.count > 0).length}
        totalCategoryCount={categoryEntries.length}
        districts={districts.map((d) => ({ adcode: d.adcode, name: d.name }))}
        categories={POI_CATEGORIES.map((c) => ({ key: c.key, label: c.label }))}
        initialTasks={tasks.map((t) => ({
          id: t.id,
          districtAdcode: t.districtAdcode,
          categories: (t.categories as string[]) ?? [],
          status: t.status,
          totalUnits: t.totalUnits,
          doneUnits: t.doneUnits,
          failedUnits: t.failedUnits,
          poiUpserted: t.poiUpserted,
          cacheHits: t.cacheHits,
          requestCount: t.requestCount,
          attempts: t.attempts,
          ownerKey: t.ownerKey,
          errorSummary: (t.errorSummary as Array<{ unit?: number; category?: string; reason?: string; note?: string }> | null) ?? null,
          createdAt: t.createdAt.toISOString(),
          startedAt: t.startedAt?.toISOString() ?? null,
          finishedAt: t.finishedAt?.toISOString() ?? null,
        }))}
        ownerKey={ownerKey}
        canManageAll={session.role === "admin"}
        hasOwnWebServiceKey={Boolean(ownAmap.webServiceKey)}
      />
    </div>
  );
}
