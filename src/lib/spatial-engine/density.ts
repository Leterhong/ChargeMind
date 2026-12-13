/**
 * POI 空间密度 / 需求代理分析（V2.4）。
 *
 * 口径：
 * - 先把 POI 按格网聚合，再按类别权重求加权 `demandProxy`；
 * - `demandIndex` 只是**本次分析内的相对值**（按最大值归一 0~100），不是绝对需求；
 * - POI 密度是潜在需求代理，不得当作真实充电需求。
 */
import { cellIndexAt } from "./grid";
import { buildMeta } from "./config";
import type { AnalysisMeta, AnalysisPoint, DensityCell, DensityResult, GridSpec } from "./types";

export interface DensityInput {
  grid: GridSpec;
  points: AnalysisPoint[];
  /** 各类别权重（缺省 1）；权重只影响相对排序，不改变计数 */
  categoryWeights?: Record<string, number>;
  dataCompleteness: number;
  dataComplete: boolean;
  hotspotLimit?: number;
}

export function analyzeDensity(input: DensityInput): DensityResult {
  const { grid, points } = input;
  const weights = input.categoryWeights ?? {};
  const byCell = new Map<string, { counts: Record<string, number>; total: number; proxy: number }>();
  const categoryTotals: Record<string, number> = {};
  let dropped = 0;

  for (const p of points) {
    if (!Number.isFinite(p.lng) || !Number.isFinite(p.lat)) {
      dropped += 1;
      continue;
    }
    const pos = cellIndexAt(grid, p.lng, p.lat);
    if (!pos) {
      dropped += 1; // 落在 bbox 外（例如边界外飞地）不强行归入
      continue;
    }
    const key = `${pos.row}:${pos.col}`;
    const slot = byCell.get(key) ?? { counts: {}, total: 0, proxy: 0 };
    const cat = p.category ?? "unknown";
    slot.counts[cat] = (slot.counts[cat] ?? 0) + 1;
    slot.total += 1;
    slot.proxy += weights[cat] ?? 1;
    byCell.set(key, slot);
    categoryTotals[cat] = (categoryTotals[cat] ?? 0) + 1;
  }

  let maxProxy = 0;
  for (const slot of byCell.values()) if (slot.proxy > maxProxy) maxProxy = slot.proxy;

  const cells: DensityCell[] = grid.cells.map((cell) => {
    const slot = byCell.get(`${cell.row}:${cell.col}`);
    const proxy = slot?.proxy ?? 0;
    return {
      ...cell,
      counts: slot?.counts ?? {},
      totalCount: slot?.total ?? 0,
      demandProxy: proxy,
      demandIndex: maxProxy > 0 ? Math.round((proxy / maxProxy) * 100) : 0,
    };
  });

  const hotspots = cells
    .filter((c) => c.totalCount > 0)
    .sort((a, b) => b.demandProxy - a.demandProxy || b.totalCount - a.totalCount)
    .slice(0, input.hotspotLimit ?? 20);

  const meta: AnalysisMeta = buildMeta({
    dataCompleteness: input.dataCompleteness,
    dataComplete: input.dataComplete,
    caliber:
      `格网 ${grid.cellM}m（${grid.scopeSource === "boundary" ? "城市真实边界 bbox" : "按中心估算范围"}）；` +
      `按类别权重求和得 demandProxy，demandIndex=本次最大值归一（0~100）；` +
      `共 ${points.length} 条 POI，${dropped} 条因坐标非法或落在分析范围外未计入`,
    limitations: [
      "POI 密度只是需求代理（住宅/办公/商业/枢纽等），不是真实充电需求或车流量",
      "demandIndex 是本次分析内的相对值，跨城市/跨参数不可直接比较",
      "未采集到 POI 的格网不能直接判定为无需求（可能是数据缺口）",
      `本次有 ${dropped} 条 POI 未被计入（坐标非法或超出分析范围）`,
    ],
  });

  return {
    grid: { rows: grid.rows, cols: grid.cols, cellM: grid.cellM, scopeSource: grid.scopeSource },
    cells,
    categoryTotals,
    hotspots,
    maxDemandProxy: maxProxy,
    meta,
  };
}
