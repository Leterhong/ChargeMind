/**
 * V2.4 空间引擎单元测试（纯算法，无网络/数据库依赖）。
 *
 * 运行：npx tsx scripts/spatial-engine-tests.ts
 * 退出码：0 = 全通过；1 = 有失败。
 */
import {
  PointIndex,
  analyzeBlindspots,
  analyzeCompetition,
  analyzeCoverage,
  analyzeDensity,
  analyzeOpportunity,
  bboxFromCenter,
  bboxOf,
  bd09ToGcj02,
  buildGrid,
  cellIndexAt,
  gcj02ToBd09,
  gcj02ToWgs84,
  haversineM,
  isValidLngLat,
  metersToDegrees,
  normalizeRadii,
  normalizeWeights,
  parseAmapPolyline,
  pointInRing,
  wgs84ToGcj02,
  type Facility,
  type GridSpec,
} from "../src/lib/spatial-engine";

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`${name}: ${msg}`);
    console.log(`  ✗ ${name} — ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function approx(a: number, b: number, tol: number, label: string) {
  assert(Math.abs(a - b) <= tol, `${label}: ${a} vs ${b} (tol ${tol})`);
}

/** 深圳附近约 2km × 2km 的测试范围（GCJ02） */
const center = { lng: 114.0, lat: 22.5 };
const bbox = bboxFromCenter(center, 3000);
const grid: GridSpec = buildGrid({ bbox, cellM: 500, scopeSource: "estimated" });

const facilities: Facility[] = [
  { id: "f1", name: "站A", category: "charging_station", lng: 114.0, lat: 22.5 },
  { id: "f2", name: "站B", category: "charging_station", lng: 114.006, lat: 22.5 },
];

const demandPoints = [
  { id: "d1", category: "residential", lng: 114.001, lat: 22.501 },
  { id: "d2", category: "residential", lng: 114.002, lat: 22.501 },
  { id: "d3", category: "office", lng: 114.003, lat: 22.502 },
  { id: "d4", category: "mall", lng: 114.004, lat: 22.502 },
  { id: "d5", category: "transit_hub", lng: 114.005, lat: 22.503 },
];

const base = { dataCompleteness: 0.9, dataComplete: true };

console.log("\n[1] 坐标与校验");
check("非法坐标被拒绝", () => {
  assert(!isValidLngLat({ lng: NaN, lat: 22 }), "NaN 应非法");
  assert(!isValidLngLat({ lng: 200, lat: 22 }), "lng>180 应非法");
  assert(!isValidLngLat({ lng: 114, lat: 91 }), "lat>90 应非法");
  assert(isValidLngLat({ lng: 114, lat: 22 }), "合法坐标被误判");
});

check("WGS84 ↔ GCJ02 往返误差 < 1e-5°", () => {
  const wgs = { lng: 114.06, lat: 22.54 };
  const gcj = wgs84ToGcj02(wgs);
  assert(haversineM(wgs, gcj) > 100, "GCJ02 偏移应 >100m（否则说明没转换）");
  const back = gcj02ToWgs84(gcj);
  approx(back.lng, wgs.lng, 1e-5, "lng");
  approx(back.lat, wgs.lat, 1e-5, "lat");
});

check("GCJ02 ↔ BD09 往返误差 < 1e-5°", () => {
  const gcj = { lng: 114.06, lat: 22.54 };
  const back = bd09ToGcj02(gcj02ToBd09(gcj));
  approx(back.lng, gcj.lng, 1e-5, "lng");
  approx(back.lat, gcj.lat, 1e-5, "lat");
});

console.log("\n[2] 距离与点面关系");
check("1° 纬度 ≈ 111.2km", () => {
  approx(haversineM({ lng: 114, lat: 22 }, { lng: 114, lat: 23 }), 111195, 300, "1deg lat");
});

check("深圳—广州直线距离在 90~120km", () => {
  const d = haversineM({ lng: 113.95, lat: 22.53 }, { lng: 113.26, lat: 23.13 });
  assert(d > 90000 && d < 120000, `得到 ${Math.round(d)}m`);
});

check("点在多边形内/外判定正确", () => {
  const ring: Array<[number, number]> = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
  ];
  assert(pointInRing({ lng: 1, lat: 1 }, ring), "内部点判外");
  assert(!pointInRing({ lng: 3, lat: 1 }, ring), "外部点判内");
});

check("高德 polyline 解析（多段/非法点过滤）", () => {
  const rings = parseAmapPolyline("114,22;114.1,22;114.1,22.1|115,23;115.1,23;115.1,23.1;bad");
  assert(rings.length === 2, `环数 ${rings.length}`);
  assert(rings[1]!.length === 3, `第二环点数 ${rings[1]!.length}`);
});

console.log("\n[3] 网格与空间索引");
check("3000m 范围 / 500m 格网：格数=36、单格面积 250000㎡", () => {
  assert(grid.cellM === 500, `cellM=${grid.cellM}`);
  assert(grid.rows * grid.cols === grid.cells.length, "格数与行列不一致");
  assert(grid.rows === 6 && grid.cols === 6, `rows=${grid.rows} cols=${grid.cols}`);
  assert(Math.abs(grid.cells[0]!.areaM2 - 250000) < 1, `area=${grid.cells[0]!.areaM2}`);
});

check("超 maxCells 时自动放大格网", () => {
  const big = buildGrid({ bbox: bboxFromCenter(center, 20000), cellM: 100, maxCells: 400, scopeSource: "estimated" });
  assert(big.cells.length <= 400, `格数 ${big.cells.length}`);
  assert(big.cellM > 100, `cellM 未放大：${big.cellM}`);
});

check("格网定位与空间索引最近点", () => {
  const pos = cellIndexAt(grid, center.lng, center.lat);
  assert(pos !== null, "中心点未落入格网");
  const idx = new PointIndex(facilities, 300, center.lat);
  const nearest = idx.nearest(center, 5000);
  assert(nearest?.item.id === "f1", `最近点=${nearest?.item.id}`);
  approx(nearest!.distanceM, 0, 1, "同点距离");
  assert(idx.withinRadius(center, 500).length === 1, "500m 内应只有 1 个站");
  assert(idx.withinRadius(center, 1000).length === 2, "1000m 内应有 2 个站");
});

console.log("\n[4] 多半径覆盖（并集/重叠）");
check("覆盖并集与重叠：不把圆面积简单相加", () => {
  const cov = analyzeCoverage({ grid, facilities, radii: [500, 1000, 3000], ...base });
  const r500 = cov.radii.find((r) => r.radiusM === 500)!;
  const r1000 = cov.radii.find((r) => r.radiusM === 1000)!;
  assert(r1000.coveredCells > r500.coveredCells, "半径增大覆盖格应增加");
  assert(r1000.overlapCells > 0, "两站间距 600m，1km 内应出现重叠格");
  assert(r1000.coveredCells <= grid.cells.length, "覆盖格超过总数");
  // 两个半径 1km 的圆面积和 ≈ 6.28km²，覆盖面积不可能超过"分析区域面积"
  const areaKm2 = (r1000.coveredAreaM2 ?? 0) / 1e6;
  assert(areaKm2 < 25, `覆盖面积 ${areaKm2}km² 超过分析范围`);
  assert(r1000.overlapAreaM2 <= r1000.coveredAreaM2, "重叠面积不应大于覆盖面积");
  assert(cov.meta.limitations.length >= 3, "缺少限制说明");
  assert(cov.meta.caliber.includes("并集"), "口径未说明并集");
});

console.log("\n[5] POI 密度与热点");
check("类别权重生效、热点排序正确、无数据格为 0", () => {
  const den = analyzeDensity({ grid, points: demandPoints, categoryWeights: { residential: 1, office: 1, mall: 0.9, transit_hub: 0.95 }, ...base });
  const total = Object.values(den.categoryTotals).reduce((a, b) => a + b, 0);
  assert(total === demandPoints.length, `分类合计 ${total}`);
  assert(den.hotspots.length > 0, "无热点");
  assert(den.hotspots[0]!.demandProxy >= den.hotspots[den.hotspots.length - 1]!.demandProxy, "热点未按代理指数降序");
  const empty = den.cells.find((c) => c.totalCount === 0)!;
  assert(empty.demandProxy === 0 && empty.demandIndex === 0, "空格网指数非 0");
  assert(den.maxDemandProxy > 0, "最大代理值为 0");
  assert(den.meta.limitations.some((l) => l.includes("需求代理")), "缺少需求代理限制说明");
});

console.log("\n[6] 竞争分析");
check("半径计数、密度、最近设施与重叠比例", () => {
  const comp = analyzeCompetition({ target: center, facilities, radii: [500, 1000, 3000], ...base });
  const r500 = comp.radii.find((r) => r.radiusM === 500)!;
  const r3000 = comp.radii.find((r) => r.radiusM === 3000)!;
  assert(r500.facilityCount === 1, `500m=${r500.facilityCount}`);
  assert(r3000.facilityCount === 2, `3000m=${r3000.facilityCount}`);
  assert(r500.densityPerKm2 > 0, "密度应 >0");
  assert(comp.nearestFacilities[0]?.id === "f1", "最近设施错误");
  assert(comp.overlapRatio >= 0 && comp.overlapRatio <= 1, `重叠比例越界 ${comp.overlapRatio}`);
  assert(comp.meta.limitations.some((l) => l.includes("枪数")), "缺少枪数限制说明");
});

console.log("\n[7] 盲区与潜力分级");
check("无需求数据 → 数据不足；有需求 → 高/中/低可分级", () => {
  const den = analyzeDensity({ grid, points: demandPoints, ...base });
  const blind = analyzeBlindspots({ grid, densityCells: den.cells, facilities: [], radiusM: 1000, ...base });
  assert(blind.summary.total === grid.cells.length, "总格数不符");
  assert(blind.summary.blind === grid.cells.length, "无设施时应全部为盲区");
  assert(blind.summary.insufficient > 0, "无需求数据格应标 insufficient");
  const graded = blind.blindspots.filter((b) => b.grade !== "insufficient");
  assert(graded.length > 0, "有需求格应产出高/中/低分级");
  assert(graded.every((b) => b.reasons.length >= 2), "分级缺少依据");
  const noDemand = blind.blindspots.find((b) => b.demandProxy === 0);
  assert(noDemand?.grade === "insufficient", "无需求格被判成了其他等级");
  assert(blind.config.minCompleteness > 0, "缺少分级配置");
});

check("城市完整度过低 → 全部标数据不足（不硬评）", () => {
  const den = analyzeDensity({ grid, points: demandPoints, ...base });
  const blind = analyzeBlindspots({ grid, densityCells: den.cells, facilities: [], radiusM: 1000, dataCompleteness: 0.1, dataComplete: false });
  assert(blind.summary.high + blind.summary.medium + blind.summary.low === 0, "低完整度仍给出了潜力分级");
  assert(blind.summary.insufficient === grid.cells.length, "低完整度应全部 insufficient");
});

console.log("\n[8] 机会评分");
check("缺失数据不参与排名；有数据时评分/权重/公式/置信度正确", () => {
  const noFacility = analyzeOpportunity({
    grid,
    densityCells: analyzeDensity({ grid, points: demandPoints, ...base }).cells,
    facilities: [],
    radiusM: 1000,
    dataCompleteness: 0.9,
    dataComplete: true,
  });
  assert(noFacility.areas.length === 0, "无设施时不应产出机会区域");
  assert(noFacility.notEvaluable.length > 0, "应列出不可评估区域");

  const den = analyzeDensity({ grid, points: demandPoints, ...base });
  const opp = analyzeOpportunity({ grid, densityCells: den.cells, facilities, radiusM: 1000, dataCompleteness: 0.9, dataComplete: true });
  assert(opp.areas.length > 0, "有数据时应产出机会区域");
  const top = opp.areas[0]!;
  assert(top.score >= 0 && top.score <= 100, `评分越界 ${top.score}`);
  assert(["A", "B", "C"].includes(top.grade), `等级 ${top.grade}`);
  assert(["high", "medium", "low"].includes(top.confidence), `置信度 ${top.confidence}`);
  assert(top.reasons.length >= 4, "评分依据不足");
  assert(top.risks.length >= 2, "风险提示不足");
  const sumW = opp.weights.demand + opp.weights.supplyGap + opp.weights.competition + opp.weights.completeness;
  approx(sumW, 1, 1e-9, "权重之和");
  assert(opp.formula.includes("spatial_v1"), "公式未带算法版本");
  // 供给缺口方向：缺口 = 最近距离 / 半径 × 100（越近越小）
  const withNearest = opp.areas.filter((a) => a.metrics.nearestFacilityM !== null);
  for (const a of withNearest) {
    const expected = Math.min(100, (a.metrics.nearestFacilityM! / 1000) * 100);
    assert(Math.abs(a.metrics.supplyGapScore - expected) <= 1, `供给缺口方向错误：nearest=${a.metrics.nearestFacilityM} gap=${a.metrics.supplyGapScore} expected≈${expected}`);
  }
  assert(withNearest.length > 0, "缺少可用于方向校验的机会区域");
  assert(opp.areas.every((a, i) => i === 0 || opp.areas[i - 1]!.score >= a.score), "机会区域未按分数降序");
});

check("完整度不足 → 全部不可评估（低质量不产高置信度）", () => {
  const den = analyzeDensity({ grid, points: demandPoints, ...base });
  const opp = analyzeOpportunity({ grid, densityCells: den.cells, facilities, radiusM: 1000, dataCompleteness: 0.1, dataComplete: false });
  assert(opp.areas.length === 0, "低完整度仍产出机会区域");
  assert(opp.notEvaluable.length === grid.cells.length, "不可评估数量不符");
});

console.log("\n[9] 参数归一");
check("半径/权重归一化", () => {
  const r = normalizeRadii([3000, 500, 500, 50, 99999]);
  assert(r.join(",") === "500,3000", `radii=${r.join(",")}`);
  const w = normalizeWeights({ demand: 2, supplyGap: 1, competition: 1, completeness: 0 });
  approx(w.demand + w.supplyGap + w.competition + w.completeness, 1, 1e-9, "权重和");
  approx(w.demand, 0.5, 1e-9, "demand 权重");
});

check("bbox 工具", () => {
  const b = bboxOf([
    { lng: 1, lat: 2 },
    { lng: 3, lat: 4 },
    { lng: NaN, lat: 5 } as { lng: number; lat: number },
  ]);
  assert(b && b.minLng === 1 && b.maxLat === 4, "bbox 计算错误");
  const m = metersToDegrees(1000, 22);
  assert(m.dLat > 0.008 && m.dLat < 0.01, `dLat=${m.dLat}`);
});

console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
if (failed > 0) {
  for (const f of failures) console.log(` - ${f}`);
  process.exitCode = 1;
}
