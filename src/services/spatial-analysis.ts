import { prisma } from "@/lib/prisma";
import { haversineM } from "@/services/scoring";
import { aroundByCategory, driving, parseLocation } from "@/services/amap-poi";
import { POI_CATEGORIES, CATEGORY_MAP, categoryByCode } from "@/config/poi-categories";
import { Errors } from "@/lib/errors";

/**
 * 六类空间分析。每项结果携带 caliber（计算口径）与 limitations（局限），
 * 前端必须原样展示；所有数值来自真实数据计算，不生成模拟值。
 */

export interface AnalysisMeta {
  caliber: string;
  limitations: string[];
}

export interface NearbyCategoryResult {
  key: string;
  label: string;
  caliber: string;
  pages: number;
  deduped: number;
  rings: Array<{ radiusM: number; records: number; subjects: number }>;
  pois: Array<{ id: string; name: string; lng: number; lat: number; distanceM: number }>;
}

/** 1+2. 候选周边 POI 分析 + 多半径设施统计（一次最大半径取数，本地按距离分环） */
export async function nearbyAnalysis(center: { lng: number; lat: number }, radii: number[] = [500, 1000, 2000]) {
  const maxR = Math.max(...radii);
  const location = `${center.lng},${center.lat}`;
  const byCategory: NearbyCategoryResult[] = [];

  for (const cat of POI_CATEGORIES) {
    const { pois, pages, deduped } = await aroundByCategory({ location, radiusM: maxR, codes: cat.codes });
    const withDist = pois
      .map((p) => {
        const loc = parseLocation(p.location);
        if (!loc) return null;
        return { id: p.id, name: p.name, lng: loc.lng, lat: loc.lat, distanceM: Math.round(haversineM(center.lng, center.lat, loc.lng, loc.lat)) };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    byCategory.push({
      key: cat.key,
      label: cat.label,
      caliber: cat.caliber,
      pages,
      deduped,
      rings: radii.map((r) => {
        const inRing = withDist.filter((p) => p.distanceM <= r);
        return { radiusM: r, records: inRing.length, subjects: new Set(inRing.map((p) => p.name)).size };
      }),
      pois: withDist.sort((a, b) => a.distanceM - b.distanceM),
    });
  }

  const meta: AnalysisMeta = {
    caliber:
      "高德 Web 服务周边检索（place/around，分类编码过滤，distance 排序）；每类最多 4 页×25 条；距离为球面直线距离；主体数=完全同名合并",
    limitations: [
      "每类上限 100 条记录，高密度类别（停车场/餐饮）可能被截断，环内计数为下限而非精确全量",
      "直线距离不等于驾车绕行距离，跨河/快速路场景会高估可达供给",
      "同名合并为保守口径：同主体不同名记录未合并，计数仍可能偏高",
      "POI 记录数不代表枪数/床位数/客流量等经营规模",
    ],
  };
  return { center, radii, maxRadiusM: maxR, byCategory, meta };
}

/** 3. 现有充电设施空间分布（库内真实 POI，含来源标识） */
export async function chargingDistribution() {
  const pois = await prisma.poi.findMany({ where: { category: "charging_station" } });
  const meta: AnalysisMeta = {
    caliber: "库内充电站 POI（阶段0平台核对样本 + 后续开放平台入库），点位分布",
    limitations: ["当前为样本分布而非城市全量；全量盘点需配置 Web 服务 Key 后分区分页采集", "点位不含枪数与功率，功率结构分析需外部数据"],
  };
  return {
    pois: pois.map((p) => ({ id: p.id, name: p.name, lng: p.lng, lat: p.lat, source: p.source })),
    meta,
  };
}

/** 4. 竞争设施距离分析（候选 × 充电站） */
export async function competitionDistance(candidateId: string) {
  const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
  if (!candidate) throw Errors.notFound("候选点");
  const comps = await prisma.poi.findMany({ where: { category: "charging_station" } });
  const rows = comps
    .map((p) => ({ id: p.id, name: p.name, distanceM: Math.round(haversineM(candidate.lng, candidate.lat, p.lng, p.lat)) }))
    .sort((a, b) => a.distanceM - b.distanceM);
  const meta: AnalysisMeta = {
    caliber: "候选到库内充电站样本的球面直线距离；500m/1km 分档为演示阈值",
    limitations: ["样本非全量竞品", "未含价格/功率/利用率维度", "直线距离非驾车绕行"],
  };
  return {
    candidate: { id: candidate.id, name: candidate.name },
    nearestM: rows[0]?.distanceM ?? null,
    within500: rows.filter((r) => r.distanceM <= 500).length,
    within1000: rows.filter((r) => r.distanceM <= 1000).length,
    rows,
    meta,
  };
}

/** 5. 道路可达性分析（真实驾车路径，锚点→候选） */
export async function accessibility(candidateId: string, anchorIds: string[]) {
  const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
  if (!candidate) throw Errors.notFound("候选点");
  const anchors = await prisma.poi.findMany({ where: { id: { in: anchorIds.slice(0, 5) } } });
  const results: Array<{ anchorId: string; anchorName: string; straightM: number; drivingDistanceM: number | null; drivingDurationS: number | null; error?: string }> = [];
  for (const a of anchors) {
    const straight = Math.round(haversineM(a.lng, a.lat, candidate.lng, candidate.lat));
    try {
      const route = await driving(`${a.lng},${a.lat}`, `${candidate.lng},${candidate.lat}`);
      results.push({
        anchorId: a.id,
        anchorName: a.name,
        straightM: straight,
        drivingDistanceM: route?.distanceM ?? null,
        drivingDurationS: route?.durationS ?? null,
      });
    } catch (e) {
      results.push({
        anchorId: a.id,
        anchorName: a.name,
        straightM: straight,
        drivingDistanceM: null,
        drivingDurationS: null,
        error: e instanceof Error ? e.message : "路径调用失败",
      });
    }
  }
  const meta: AnalysisMeta = {
    caliber: "高德驾车路径规划（strategy=0 速度优先）首条方案；绕行系数=驾车距离/直线距离",
    limitations: ["单次路径为当前路况策略结果，非高峰时段均值", "未含单行线/掉头难度/进场道闸等微观条件", "锚点数量上限5个"],
  };
  return { candidate: { id: candidate.id, name: candidate.name }, results, meta };
}

/** 6. 区域设施覆盖分析（网格 × 最近充电站距离，真实点位计算） */
export async function coverageAnalysis(opts: { centerLng: number; centerLat: number; spanM?: number; cellM?: number }) {
  const span = opts.spanM ?? 3000;
  const cell = opts.cellM ?? 500;
  const comps = await prisma.poi.findMany({ where: { category: "charging_station" } });
  if (comps.length === 0) throw Errors.notFound("充电站样本");
  const cells: Array<{ row: number; col: number; centerLng: number; centerLat: number; nearestM: number; covered: boolean }> = [];
  const n = Math.floor(span / cell);
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((opts.centerLat * Math.PI) / 180);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const dLat = ((r - n / 2 + 0.5) * cell) / mPerDegLat;
      const dLng = ((c - n / 2 + 0.5) * cell) / mPerDegLng;
      const lat = opts.centerLat + dLat;
      const lng = opts.centerLng + dLng;
      const nearest = Math.min(...comps.map((p) => haversineM(lng, lat, p.lng, p.lat)));
      cells.push({ row: r, col: c, centerLng: lng, centerLat: lat, nearestM: Math.round(nearest), covered: nearest <= 800 });
    }
  }
  const coveredCount = cells.filter((x) => x.covered).length;
  const meta: AnalysisMeta = {
    caliber: `${cell}m 网格中心到最近充电站样本的直线距离；≤800m 记为覆盖（演示阈值）`,
    limitations: [
      "基于样本站点计算，非全量供给：未覆盖格网可能实际已有站（覆盖为下限）",
      "直线距离口径，实际驾车覆盖更小",
      "仅衡量空间邻近性，不代表需求满足度或排队状况",
    ],
  };
  return { grid: { spanM: span, cellM: cell, n }, cells, coveredCount, totalCount: cells.length, meta };
}

export { CATEGORY_MAP, categoryByCode };