import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { haversineM } from "@/services/scoring";
import { aroundByCategory, driving, parseLocation, type PoiQuerySource, type PoiQueryStatus } from "@/services/amap-poi";
import { POI_CATEGORIES, CATEGORY_MAP, categoryByCode } from "@/config/poi-categories";
import { AppError, Errors } from "@/lib/errors";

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
  /** 该类别本次是否真的取到上游数据（false = 未取到，不能当作 0 值） */
  queried: boolean;
  /** 未取到时的原因（用于前端与评分引擎的可解释展示） */
  queryError?: string;
  /** V2.2：查询状态（与来源严格分开） */
  status: PoiQueryStatus;
  /** 数据来源 */
  source: PoiQuerySource;
  /** 是否命中缓存（缓存不得被标记为实时） */
  fromCache: boolean;
  /** 数据采集时间（缓存命中时为缓存写入时间） */
  fetchedAt: string | null;
  /** 该类别本次返回的记录条数（去重后） */
  count: number;
}

export type NearbySourceMode = "amap_webservice" | "partial_amap" | "db_sample_fallback";

/**
 * 1+2. 候选周边 POI 分析 + 多半径设施统计。
 *
 * 数据来源必须显式区分，禁止把库内样本说成实时数据：
 * - amap_webservice：全部类别实时取数成功；
 * - partial_amap：部分类别实时成功、部分失败（失败类别标注 queried=false）；
 * - db_sample_fallback：Web 服务不可用，仅用库内真实样本（只有充电站有样本），
 *   其余类别一律 queried=false，由评分引擎判为不可评估，绝不当 0 分。
 */
/**
 * 空间分析留痕：答案必须能追溯到「哪城、哪版数据、什么参数」。
 * 写库失败不阻断分析结果（留痕属可观测性，不是业务主链路）。
 */
async function recordAnalysisRun(kind: string, cityAdcode: string, params: unknown, summary: unknown) {
  try {
    const ds = await prisma.cityDataset.findUnique({
      where: { cityAdcode_businessType: { cityAdcode, businessType: "charging" } },
      select: { datasetVersion: true },
    });
    await prisma.analysisRun.create({
      data: { kind, cityAdcode, datasetVersion: ds?.datasetVersion ?? null, params: params as object, summary: summary as object },
    });
  } catch (e) {
    logger.warn("analysis_run_record_failed", { kind, cityAdcode, err: e });
  }
}

export async function nearbyAnalysis(center: { lng: number; lat: number }, radii: number[] = [500, 1000, 2000]) {
  const maxR = Math.max(...radii);
  const location = `${center.lng},${center.lat}`;
  const byCategory: NearbyCategoryResult[] = [];
  let fallbackMode = false;

  for (const cat of POI_CATEGORIES) {
    if (fallbackMode) {
      byCategory.push(emptyCategory(cat.key, cat.label, cat.caliber, "Web 服务不可用，本次未取数", "not_queried"));
      continue;
    }
    try {
      const r = await aroundByCategory({ location, radiusM: maxR, codes: cat.codes });
      const { pois, pages, deduped } = r;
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
        queried: true,
        status: r.status,
        source: r.source,
        fromCache: r.fromCache,
        fetchedAt: r.fetchedAt,
        count: r.pois.length,
      });
    } catch (err) {
      const configMissing = err instanceof AppError && err.code === "NOT_CONFIGURED";
      // Key 未配置：整批降级为库内样本模式，并如实标注（不逐类重试浪费时间）
      if (configMissing) fallbackMode = true;
      byCategory.push(
        emptyCategory(cat.key, cat.label, cat.caliber, configMissing ? "未配置 Web 服务 Key" : err instanceof Error ? err.message : "取数失败"),
      );
    }
  }

  const queriedCount = byCategory.filter((c) => c.queried).length;
  const sourceMode: NearbySourceMode =
    queriedCount === byCategory.length ? "amap_webservice" : queriedCount === 0 ? "db_sample_fallback" : "partial_amap";

  const meta: AnalysisMeta = {
    caliber:
      sourceMode === "amap_webservice"
        ? "高德 Web 服务周边检索（place/around，分类编码过滤，distance 排序）；每类最多 4 页×25 条；距离为球面直线距离；主体数=完全同名合并"
        : sourceMode === "partial_amap"
          ? "部分类别实时取数、部分失败；失败类别未计入（不等于 0），计数为下限"
          : "Web 服务不可用，未取周边实时数据；充电站维度退化为库内样本口径",
    limitations: [
      "每类上限 100 条记录，高密度类别（停车场/餐饮）可能被截断，环内计数为下限而非精确全量",
      "直线距离不等于驾车绕行距离，跨河/快速路场景会高估可达供给",
      "同名合并为保守口径：同主体不同名记录未合并，计数仍可能偏高",
      "POI 记录数不代表枪数/床位数/客流量等经营规模",
      ...(sourceMode === "amap_webservice" ? [] : ["本次存在未取数类别，相关维度应按不可评估处理，禁止当 0 分"]),
    ],
  };
  return { center, radii, maxRadiusM: maxR, byCategory, meta, sourceMode, queriedCount, totalCategories: byCategory.length };
}

function emptyCategory(
  key: string,
  label: string,
  caliber: string,
  reason: string,
  status: PoiQueryStatus = "failed",
): NearbyCategoryResult {
  return {
    key,
    label,
    caliber,
    pages: 0,
    deduped: 0,
    rings: [],
    pois: [],
    queried: false,
    queryError: reason,
    status,
    source: "amap_webservice",
    fromCache: false,
    fetchedAt: null,
    count: 0,
  };
}

/** 3. 现有充电设施空间分布（**按城市过滤**；城际不混算） */
export async function chargingDistribution(cityKey: string) {
  const pois = await prisma.poi.findMany({ where: { cityKey, category: "charging_station" } });
  const meta: AnalysisMeta = {
    caliber: `库内充电站 POI（城市 ${cityKey}，仅本城数据），点位分布`,
    limitations: ["当前为样本分布而非城市全量；全量盘点需配置 Web 服务 Key 后分区分页采集", "点位不含枪数与功率，功率结构分析需外部数据"],
  };
  return {
    pois: pois.map((p) => ({ id: p.id, name: p.name, lng: p.lng, lat: p.lat, source: p.source, cityKey: p.cityKey })),
    meta,
  };
}

/** 4. 竞争设施距离分析（候选 × **同城**充电站） */
export async function competitionDistance(candidateId: string) {
  const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
  if (!candidate) throw Errors.notFound("候选点");
  const comps = await prisma.poi.findMany({ where: { category: "charging_station", cityKey: candidate.cityKey } });
  const rows = comps
    .map((p) => ({ id: p.id, name: p.name, distanceM: Math.round(haversineM(candidate.lng, candidate.lat, p.lng, p.lat)) }))
    .sort((a, b) => a.distanceM - b.distanceM);
  const meta: AnalysisMeta = {
    caliber: `候选到同城（${candidate.cityKey}）充电站样本的球面直线距离；500m/1km 分档为演示阈值`,
    limitations: ["样本非全量竞品；且仅含同一城市站点", "未含价格/功率/利用率维度", "直线距离非驾车绕行"],
  };
  await recordAnalysisRun(
    "competition",
    candidate.cityKey,
    { candidateId },
    { stationCount: rows.length, nearestM: rows[0]?.distanceM ?? null, within500: rows.filter((r) => r.distanceM <= 500).length, within1000: rows.filter((r) => r.distanceM <= 1000).length },
  );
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
  // 锚点必须与候选同城（跨城锚点算出的"可达性"没有业务含义）
  const anchors = await prisma.poi.findMany({
    where: { id: { in: anchorIds.slice(0, 5) }, cityKey: candidate.cityKey },
  });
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
  await recordAnalysisRun(
    "accessibility",
    candidate.cityKey,
    { candidateId, anchorIds: anchors.map((a) => a.id) },
    { anchorCount: results.length, routed: results.filter((r) => r.drivingDurationS !== null).length },
  );
  return { candidate: { id: candidate.id, name: candidate.name }, results, meta };
}

/** 6. 区域设施覆盖分析（网格 × 最近充电站距离，**仅同城站点**） */
export async function coverageAnalysis(opts: { centerLng: number; centerLat: number; spanM?: number; cellM?: number; cityKey: string }) {
  const span = opts.spanM ?? 3000;
  const cell = opts.cellM ?? 500;
  const comps = await prisma.poi.findMany({ where: { cityKey: opts.cityKey, category: "charging_station" } });
  if (comps.length === 0) throw Errors.notFound(`城市 ${opts.cityKey} 的充电站样本`);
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
    caliber: `${cell}m 网格中心到最近充电站（城市 ${opts.cityKey}）的直线距离；≤800m 记为覆盖（演示阈值）`,
    limitations: [
      "基于样本站点计算，非全量供给：未覆盖格网可能实际已有站（覆盖为下限）",
      "直线距离口径，实际驾车覆盖更小",
      "仅衡量空间邻近性，不代表需求满足度或排队状况",
    ],
  };
  await recordAnalysisRun(
    "coverage",
    opts.cityKey,
    { centerLng: opts.centerLng, centerLat: opts.centerLat, spanM: span, cellM: cell },
    { coveredCount, totalCount: cells.length, stationCount: comps.length },
  );
  return { grid: { spanM: span, cellM: cell, n }, cells, coveredCount, totalCount: cells.length, meta };
}

export { CATEGORY_MAP, categoryByCode };

/** 覆盖盲区识别结果：按多个「服务半径」口径分别统计，绝不混用单一阈值下结论。 */
export interface BlindSpotCell {
  row: number;
  col: number;
  centerLng: number;
  centerLat: number;
  nearestM: number;
  /** 缺口深度分：0~100，越接近 100 表示离最近站越远（相对最大半径归一） */
  gapScore: number;
}

export interface BlindSpotRing {
  /** 服务半径：距最近站 ≤ 该值视为被覆盖 */
  serviceRadiusM: number;
  totalCells: number;
  coveredCells: number;
  blindCells: number;
  coverageRatio: number;
  avgNearestM: number | null;
  /** 盲区格网按缺口深度降序，仅返回前 N 个（默认 20） */
  blindspots: BlindSpotCell[];
}

export interface BlindSpotResult {
  grid: { spanM: number; cellM: number; n: number; totalCells: number };
  rings: BlindSpotRing[];
  stationCount: number;
  stationSource: "provided" | "db_sample";
  meta: AnalysisMeta & { dataMode: "sample_lower_bound" };
}

/**
 * 空间覆盖盲区识别（多服务半径口径）。
 *
 * 口径必须显式标注：
 * - 距站距离为**球面直线距离**，与驾车可达性不同，跨河/快速路会低估真实出行时间；
 * - 站点来自库内样本时为**覆盖下限**（真实站点更多 → 盲区实际更少）；
 * - 仅衡量空间邻近性，不代表需求满足度、排队或枪数不足；
 * - 服务半径 500/1000/3000m 分别为步行、社区、片区三个讨论口径，不是业务标准。
 */
export async function coverageBlindspots(opts: {
  centerLng: number;
  centerLat: number;
  spanM?: number;
  cellM?: number;
  serviceRadii?: number[];
  /** 城市归属（V2.2）：未显式传入站点时，只用本城站点参与计算 */
  cityKey: string;
  /** 显式传入站点（如实时取数结果）；缺省则使用库内本城样本 */
  stations?: Array<{ lng: number; lat: number }>;
  topN?: number;
}): Promise<BlindSpotResult> {
  const span = opts.spanM ?? 3000;
  const cell = opts.cellM ?? 500;
  const serviceRadii = (opts.serviceRadii ?? [500, 1000, 3000]).slice().sort((a, b) => a - b);
  const topN = opts.topN ?? 20;

  let stations = opts.stations;
  let stationSource: BlindSpotResult["stationSource"] = "provided";
  if (!stations || stations.length === 0) {
    const rows = await prisma.poi.findMany({
      where: { cityKey: opts.cityKey, category: "charging_station" },
      select: { lng: true, lat: true },
    });
    stations = rows;
    stationSource = "db_sample";
  }
  if (stations.length === 0) throw Errors.notFound(`城市 ${opts.cityKey} 的充电站样本`);

  const n = Math.max(1, Math.floor(span / cell));
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((opts.centerLat * Math.PI) / 180);
  const maxR = Math.max(...serviceRadii);

  const cells: BlindSpotCell[] = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      const lat = opts.centerLat + ((r - n / 2 + 0.5) * cell) / mPerDegLat;
      const lng = opts.centerLng + ((c - n / 2 + 0.5) * cell) / mPerDegLng;
      let nearest = Number.POSITIVE_INFINITY;
      for (const s of stations) {
        const d = haversineM(lng, lat, s.lng, s.lat);
        if (d < nearest) nearest = d;
      }
      cells.push({
        row: r,
        col: c,
        centerLng: lng,
        centerLat: lat,
        nearestM: Math.round(nearest),
        gapScore: Math.round(Math.min(100, (nearest / maxR) * 100) * 10) / 10,
      });
    }
  }

  const rings: BlindSpotRing[] = serviceRadii.map((radius) => {
    const covered = cells.filter((x) => x.nearestM <= radius);
    const blind = cells.filter((x) => x.nearestM > radius).sort((a, b) => b.nearestM - a.nearestM);
    return {
      serviceRadiusM: radius,
      totalCells: cells.length,
      coveredCells: covered.length,
      blindCells: blind.length,
      coverageRatio: cells.length > 0 ? Math.round((covered.length / cells.length) * 1000) / 1000 : 0,
      avgNearestM: cells.length > 0 ? Math.round(cells.reduce((s, x) => s + x.nearestM, 0) / cells.length) : null,
      blindspots: blind.slice(0, topN),
    };
  });

  await recordAnalysisRun(
    "blindspot",
    opts.cityKey,
    { centerLng: opts.centerLng, centerLat: opts.centerLat, spanM: span, cellM: cell, serviceRadii },
    { stationCount: stations.length, stationSource, rings: rings.map((r) => ({ radius: r.serviceRadiusM, blindCells: r.blindCells })) },
  );
  return {
    grid: { spanM: span, cellM: cell, n, totalCells: cells.length },
    rings,
    stationCount: stations.length,
    stationSource,
    meta: {
      dataMode: "sample_lower_bound",
      caliber: `${cell}m 网格中心到最近充电站（城市 ${opts.cityKey}）的球面直线距离；服务半径 ${serviceRadii.join("/")}m 三档分别统计覆盖与盲区；站点来源：${
        stationSource === "db_sample" ? "库内本城真实样本（覆盖下限）" : "调用方传入站点"
      }`,
      limitations: [
        stationSource === "db_sample" ? "站点为库内样本而非城市全量：真实站点更多，故盲区数量为上限、覆盖率为下限" : "站点为传入集合，完整性取决于取数覆盖",
        "直线距离口径：未考虑道路绕行、单行、进出场动线，驾车可达性更差",
        "未含枪数、功率、排队与营业时间，覆盖 ≠ 可用",
        "服务半径 500/1000/3000m 为讨论口径，非业务标准或行业规范",
      ],
    },
  };
}