import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight, Database, MapPin } from "lucide-react";
import { requireAdminPage } from "@/lib/page-guard";
import { getPageConfig } from "@/services/page-data";
import { getRegion, ancestorChain, getBoundary } from "@/services/region";
import { resolveCity } from "@/lib/city";
import { computeDatasetStats, getDataset, refreshDataset, DATASET_BUSINESS_TYPE } from "@/services/city-dataset";
import { listTasks } from "@/services/collection";
import { POI_CATEGORIES } from "@/config/poi-categories";
import { Badge } from "@/components/ui/primitives";
import { CityMapInline } from "@/features/cities/city-map-inline";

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
  await requireAdminPage();
  const { adcode } = await params;

  const region = await getRegion(adcode);
  if (!region) notFound();

  const city = await resolveCity(adcode);
  if (!city) notFound();

  const [chain, stats, dataset, tasks, boundary, cfg] = await Promise.all([
    ancestorChain(adcode),
    computeDatasetStats(city.adcode),
    (getDataset(city.adcode) ?? refreshDataset(city.adcode)).catch(() => null),
    listTasks(city.adcode),
    getBoundary(adcode),
    getPageConfig(),
  ]);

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
        <div className="lg:col-span-2">
          <div className="mb-2 flex items-center gap-2">
            <h1 className="text-lg font-semibold text-ink">{region.name}</h1>
            <span className="text-xs text-ink-muted">{adcode}</span>
            {region.dataConfidence !== "full" && <Badge tone="amber">数据受限</Badge>}
          </div>
          <div className="rounded-card border border-surface-border p-1">
            {/* 地图由客户端组件渲染；此处用 RegionMap 需要 jsapi 配置，通过子组件传递 */}
            <CityMapInline jsapiKey={cfg.jsapiKey} securityCode={cfg.securityCode} name={region.name} center={[region.centerLng ?? city.center?.[0] ?? 113, region.centerLat ?? city.center?.[1] ?? 35]} boundary={boundary} />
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
              <span className="text-[12px] text-ink-muted">完整度 {Math.round(stats.completeness * 100)}%</span>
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
            {stats.lastCollectedAt && <div className="mt-2 text-[11px] text-ink-muted">最后采集：{stats.lastCollectedAt.toLocaleString("zh-CN", { hour12: false })}</div>}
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

      {/* 采集任务 */}
      <div className="rounded-card border border-surface-border bg-surface p-4">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
          <MapPin size={14} className="text-primary" /> 采集任务（最近 {tasks.length} 条）
        </div>
        {tasks.length === 0 ? (
          <div className="mt-2 text-[12px] text-ink-muted">该城市暂无采集任务记录</div>
        ) : (
          <table className="mt-2 w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-surface-border text-left text-[11px] text-ink-muted">
                <th className="py-1.5 pr-2">状态</th>
                <th className="py-1.5 pr-2">类别数</th>
                <th className="py-1.5 pr-2">进度</th>
                <th className="py-1.5 pr-2 text-right">入库</th>
                <th className="py-1.5 pr-2 text-right">失败</th>
                <th className="py-1.5">时间</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id} className="border-b border-surface-border last:border-0">
                  <td className="py-1.5 pr-2">{STATUS_LABEL[t.status] ?? t.status}</td>
                  <td className="py-1.5 pr-2">{(t.categories as string[]).length}</td>
                  <td className="py-1.5 pr-2">
                    {t.totalUnits ? `${t.doneUnits}/${t.totalUnits}` : "—"}
                  </td>
                  <td className="py-1.5 pr-2 text-right">{t.poiUpserted}</td>
                  <td className="py-1.5 pr-2 text-right">{t.failedUnits || "—"}</td>
                  <td className="py-1.5">{t.createdAt.toLocaleString("zh-CN", { hour12: false })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

