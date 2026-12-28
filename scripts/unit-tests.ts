/**
 * ChargeMind V2.1 单元测试（纯函数 + 服务层确定性计算，无网络依赖）。
 *
 * 运行方式（容器内）：
 *   npx tsx scripts/unit-tests.ts
 * 退出码：0 = 全部通过；1 = 存在失败项（便于 CI / 验收脚本判定）。
 *
 * 覆盖范围：
 * - 距离计算（球面直线距离）
 * - 权重归一（含非法输入）
 * - 六维评分：缺失数据不默认满分、"查询成功且为 0" 与 "未取到数据" 严格区分
 * - 指标快照：实时 POI 与库内样本按 POI ID 去重；失败类别不写入指标
 * - 覆盖盲区：多服务半径口径、盲区排序、口径与局限字段
 * - 引擎确定性：同输入两次结果完全一致
 * - 证据链公式字典完整性
 * - 候选展示去重：15m 同位置保留最新、同名不同点位加坐标后缀
 */
import { haversineM } from "../src/services/scoring";
import {
  computeDimensions,
  normalizeWeights,
  scoreWithWeights,
  buildMetricsSnapshot,
  DIMENSIONS,
  MODEL_VERSION,
  DEFAULT_WEIGHTS,
  type MetricsSnapshot,
} from "../src/services/decision-engine";
import { coverageBlindspots } from "../src/services/spatial-analysis";
import { evaluateCandidate, participatesInRanking, computeDataCompleteness } from "../src/services/decision-engine";
import { dimensionLegend } from "../src/services/evidence";
import { prisma } from "../src/lib/prisma";
import {
  computeInvestmentModel,
  DEFAULT_INVESTMENT_ASSUMPTIONS,
  INVESTMENT_MODEL_VERSION,
} from "../src/services/investment-model";
import { hashUserPassword, verifyUserPassword } from "../src/lib/user-password";
import { dedupeCandidatesForDisplay } from "../src/services/candidate-display";
import { advisorJsonFailure, extractJsonObject } from "../src/lib/ai-agent/strategy-output";

/** 单测专用城市键：与业务城市隔离，用例自建自清 */
const TEST_CITY = "unit_test_city";

let passed = 0;
let failed = 0;
const failures: string[] = [];

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`${name} → ${msg}`);
    console.log(`  ✗ ${name} → ${msg}`);
  }
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function approx(a: number, b: number, tol = 1e-6): boolean {
  return Math.abs(a - b) <= tol;
}

function snapshotWith(partial: Partial<MetricsSnapshot>): MetricsSnapshot {
  return {
    rings1km: {},
    nearestChargingM: null,
    chargingWithin500: 0,
    computedAt: "test",
    sources: ["test"],
    queriedCategories: [],
    sourceMode: "amap_webservice",
    chargingDistancesById: [],
    ...partial,
  };
}

async function main(): Promise<void> {
  console.log(`\n== ChargeMind 单元测试（模型 ${MODEL_VERSION}）==\n`);

  // ---------- 1. 距离计算 ----------
  console.log("[1] 距离计算");
  await check("同一点距离为 0", () => {
    assert(haversineM(113.9535, 22.5355, 113.9535, 22.5355) === 0, "同点距离应为 0");
  });
  await check("纬度 +0.001° ≈ 111m", () => {
    const d = haversineM(113.9535, 22.5355, 113.9535, 22.5365);
    assert(d > 108 && d < 115, `实测 ${d.toFixed(2)}m 超出 108~115m`);
  });
  await check("距离计算对称", () => {
    const a = haversineM(113.95, 22.53, 114.05, 22.62);
    const b = haversineM(114.05, 22.62, 113.95, 22.53);
    assert(approx(a, b, 1e-9), "正反算距离不一致");
  });

  // ---------- 2. 权重归一 ----------
  console.log("\n[2] 权重归一");
  await check("默认权重归一后之和为 1", () => {
    const w = normalizeWeights(DEFAULT_WEIGHTS);
    const sum = DIMENSIONS.reduce((s, d) => s + w[d.key], 0);
    assert(approx(sum, 1, 1e-9), `归一后和为 ${sum}`);
  });
  await check("比例权重按比例归一（25/20/15/15/15/10）", () => {
    const w = normalizeWeights({ demand: 25, coverage: 20, competition: 15, accessibility: 15, commercial: 15, feasibility: 10 });
    assert(approx(w.demand, 0.25), `demand=${w.demand}`);
    assert(approx(w.coverage, 0.2), `coverage=${w.coverage}`);
    assert(approx(w.feasibility, 0.1), `feasibility=${w.feasibility}`);
  });
  await check("全 0 权重必须抛错（不允许静默兜底）", () => {
    let threw = false;
    try {
      normalizeWeights({ demand: 0, coverage: 0, competition: 0, accessibility: 0, commercial: 0, feasibility: 0 });
    } catch {
      threw = true;
    }
    assert(threw, "全 0 权重未抛错");
  });
  await check("负数权重被忽略且不产生负分", () => {
    const w = normalizeWeights({ demand: -5, coverage: 50 } as never);
    assert(w.demand >= 0, "出现负权重");
    const sum = DIMENSIONS.reduce((s, d) => s + w[d.key], 0);
    assert(approx(sum, 1, 1e-9), "归一后和不为 1");
  });

  // ---------- 3. 缺失数据 vs 0 值 ----------
  console.log("\n[3] 六维评分：缺失不默认满分");
  await check("无指标快照 → 六维全部不可评估，总分 0、有效权重 0", () => {
    const dims = computeDimensions({ candidateId: "t1", metrics: null, access: null, feasibility: null });
    assert(dims.length === 6, `维度数 ${dims.length} ≠ 6`);
    assert(dims.every((d) => !d.evaluable), "存在被误判为可评估的维度");
    assert(dims.every((d) => d.normalized === null), "不可评估维度不应有分数");
    const out = scoreWithWeights(dims, DEFAULT_WEIGHTS);
    assert(out.total === 0, `总分 ${out.total} ≠ 0`);
    assert(out.evaluableWeight === 0, `有效权重 ${out.evaluableWeight} ≠ 0`);
  });

  await check("查询成功但设施为 0 → 需求维度可评估且为 0 分（非缺失）", () => {
    const snapshot = snapshotWith({
      rings1km: { residential: { records: 0, subjects: 0 }, office: { records: 0, subjects: 0 } },
      queriedCategories: ["residential", "office"],
    });
    const dims = computeDimensions({ candidateId: "t2", metrics: snapshot, access: null, feasibility: null });
    const demand = dims.find((d) => d.key === "demand");
    assert(!!demand, "缺少需求维度");
    assert(demand!.evaluable === true, "需求维度应可评估（取数成功，值为 0）");
    assert(demand!.normalized === 0, `需求分数 ${demand!.normalized} ≠ 0`);
    const coverage = dims.find((d) => d.key === "coverage");
    assert(coverage!.evaluable === false, "无充电站数据时覆盖缺口必须不可评估，不能按 0 计");
  });

  await check("部分类别未取数 → 对应维度不可评估，其余照常计分", () => {
    const snapshot = snapshotWith({
      rings1km: { residential: { records: 12, subjects: 10 }, office: { records: 6, subjects: 5 } },
      nearestChargingM: 1500,
      queriedCategories: ["residential", "office", "charging_station"],
      sourceMode: "partial_amap",
      chargingDistancesById: [{ id: "x", distanceM: 1500, source: "live" }],
    });
    const dims = computeDimensions({ candidateId: "t3", metrics: snapshot, access: null, feasibility: null });
    const byKey: Record<string, (typeof dims)[number]> = {};
    for (const d of dims) byKey[d.key] = d;
    assert(byKey.demand!.evaluable === true, "demand 应可评估");
    assert(byKey.coverage!.evaluable === true, "coverage 应可评估");
    assert(byKey.commercial!.evaluable === false, "commercial 未取数应不可评估");
    assert(byKey.accessibility!.evaluable === false, "无驾车实测时可达性不可评估");
    const out = scoreWithWeights(dims, DEFAULT_WEIGHTS);
    assert(out.evaluableWeight < 1 && out.evaluableWeight > 0, `有效权重 ${out.evaluableWeight} 应介于 0~1`);
  });

  await check("缺失维度按可评估权重重新归一（而非按 0 分计入）", () => {
    const dims = computeDimensions({ candidateId: "t4", metrics: null, access: null, feasibility: null });
    const onlyDemand = dims.map((d) =>
      d.key === "demand" ? { ...d, evaluable: true, normalized: 100, raw: {} } : { ...d, evaluable: false, normalized: null },
    );
    const out = scoreWithWeights(onlyDemand, DEFAULT_WEIGHTS);
    assert(out.total === 100, `仅一个维度满分时总分应 100，实际 ${out.total}`);
    assert(approx(out.evaluableWeight, 0.25), `有效权重应为 0.25，实际 ${out.evaluableWeight}`);
  });

  // ---------- 4. 去重 ----------
  console.log("\n[4] 指标快照去重（实时 POI vs 库内样本）");
  await check("同一 POI ID 被实时与库内同时命中时只计一次", () => {
    const nearby = {
      center: { lng: 113.9535, lat: 22.5355 },
      radii: [500, 1000, 2000],
      maxRadiusM: 2000,
      sourceMode: "amap_webservice" as const,
      queriedCount: 10,
      totalCategories: 10,
      meta: { caliber: "", limitations: [] },
      byCategory: [
        {
          key: "charging_station",
          label: "充电站",
          caliber: "",
          pages: 1,
          deduped: 0,
          queried: true,
          rings: [{ radiusM: 1000, records: 1, subjects: 1 }],
          pois: [{ id: "POI_A", name: "A站", lng: 113.9545, lat: 22.5355, distanceM: 102 }],
        },
      ],
    };
    const db = [
      { id: "POI_A", lng: 113.9545, lat: 22.5355 }, // 与实时结果同一站，应被去重
      { id: "POI_B", lng: 113.9565, lat: 22.5355 }, // 约 310m，仅库内样本
    ];
    const snap = buildMetricsSnapshot(nearby as never, db);
    assert(snap.chargingDistancesById!.length === 2, `去重后应 2 条，实际 ${snap.chargingDistancesById!.length}`);
    assert(snap.chargingWithin500 === 2, `500m 内应 2 站，实际 ${snap.chargingWithin500}`);
    assert(snap.nearestChargingM !== null && snap.nearestChargingM < 200, `最近距离异常 ${snap.nearestChargingM}`);
  });

  await check("未取数的类别不写入 rings1km（避免被当成 0 值）", () => {
    const nearby = {
      center: { lng: 113.9535, lat: 22.5355 },
      radii: [1000],
      maxRadiusM: 1000,
      sourceMode: "partial_amap" as const,
      queriedCount: 1,
      totalCategories: 2,
      meta: { caliber: "", limitations: [] },
      byCategory: [
        { key: "residential", label: "住宅", caliber: "", pages: 1, deduped: 0, queried: true, rings: [{ radiusM: 1000, records: 3, subjects: 2 }], pois: [] },
        { key: "office", label: "办公", caliber: "", pages: 0, deduped: 0, queried: false, rings: [], pois: [], queryError: "上游失败" },
      ],
    };
    const snap = buildMetricsSnapshot(nearby as never, []);
    assert(!("office" in snap.rings1km), "失败类别被写入了 rings1km");
    assert(snap.queriedCategories!.includes("residential"), "成功类别未被记录");
    assert(!snap.queriedCategories!.includes("office"), "失败类别被误记为已取数");
  });

  // ---------- 5. 覆盖盲区（真实调用服务层） ----------
  console.log("\n[5] 覆盖盲区（多服务半径，调用真实服务层）");
  await check("站点位于中心：500m 档全覆盖、3000m 档 0 盲区", async () => {
    const r = await coverageBlindspots({
      centerLng: 113.9535,
      centerLat: 22.5355,
      spanM: 1000,
      cellM: 500,
      serviceRadii: [500, 1000, 3000],
      cityKey: TEST_CITY,
      stations: [{ lng: 113.9535, lat: 22.5355 }],
    });
    const r500 = r.rings.find((x) => x.serviceRadiusM === 500)!;
    assert(r500.blindCells === 0, `500m 档盲区 ${r500.blindCells} ≠ 0`);
    assert(r500.coverageRatio === 1, `覆盖率 ${r500.coverageRatio} ≠ 1`);
    assert(r.stationSource === "provided", `数据模式 ${r.stationSource} ≠ provided`);
    assert(r.grid.totalCells === 4, `格网总数 ${r.grid.totalCells} ≠ 4`);
  });

  await check("站点远在中心外：出现盲区且按缺口深度降序", async () => {
    const r = await coverageBlindspots({
      centerLng: 113.9535,
      centerLat: 22.5355,
      spanM: 2000,
      cellM: 500,
      serviceRadii: [500, 1000, 3000],
      cityKey: TEST_CITY,
      stations: [{ lng: 113.9535 - 0.05, lat: 22.5355 - 0.05 }],
    });
    const r500 = r.rings.find((x) => x.serviceRadiusM === 500)!;
    assert(r500.blindCells > 0, "500m 档应存在盲区");
    const sorted = r500.blindspots.every((c, i, arr) => i === 0 || arr[i - 1]!.nearestM >= c.nearestM);
    assert(sorted, "盲区未按缺口深度降序");
    assert(r.meta.limitations.length >= 3, "局限说明不足 3 条");
    assert(r.meta.caliber.includes("直线距离"), "口径未标注直线距离");
  });

  await check("未传站点时回落库内本城样本并标记 stationSource=db_sample", async () => {
    // 该用例依赖库内站点：自建 2 条临时记录（独立城市键），跑完清理，
    // 不依赖外部已有数据（CI 空库同样可跑），也不污染业务城市数据。
    const ids = ["ut-blindspot-a", "ut-blindspot-b"];
    await prisma.poi.deleteMany({ where: { id: { in: ids } } });
    await prisma.poi.createMany({
      data: [
        { id: ids[0]!, name: "unit-test-station-a", category: "charging_station", lng: 113.9535, lat: 22.5355, cityKey: TEST_CITY, source: "unit_test" },
        { id: ids[1]!, name: "unit-test-station-b", category: "charging_station", lng: 113.9555, lat: 22.5355, cityKey: TEST_CITY, source: "unit_test" },
      ],
    });
    try {
      const r = await coverageBlindspots({ centerLng: 113.9535, centerLat: 22.5355, spanM: 1000, cellM: 500, cityKey: TEST_CITY });
      assert(r.rings.length === 3, `半径档数 ${r.rings.length} ≠ 3`);
      assert(r.stationSource === "db_sample", `数据模式应回落库内样本，实际 ${r.stationSource}`);
      assert(r.stationCount === 2, `参与计算站点应为 2（本城），实际 ${r.stationCount}`);

      // 城市隔离：换一个无数据的城市必须拒绝计算，而不是伪造"无盲区"
      let rejected = false;
      try {
        await coverageBlindspots({ centerLng: 113.9535, centerLat: 22.5355, spanM: 1000, cellM: 500, cityKey: "unit_test_other_city" });
      } catch {
        rejected = true;
      }
      assert(rejected, "空城市应拒绝计算，而不是返回看似无盲区的结果");
    } finally {
      await prisma.poi.deleteMany({ where: { id: { in: ids } } });
    }
  });

  // ---------- 6. 确定性 ----------
  console.log("\n[6] 引擎确定性（同输入两次结果一致）");
  await check("两次计算的总分与维度明细完全一致", () => {
    const snapshot = snapshotWith({
      rings1km: {
        residential: { records: 20, subjects: 15 },
        office: { records: 10, subjects: 8 },
        mall: { records: 4, subjects: 3 },
        consumption: { records: 12, subjects: 10 },
        charging_station: { records: 3, subjects: 3 },
      },
      nearestChargingM: 780,
      chargingWithin500: 1,
      queriedCategories: ["residential", "office", "mall", "consumption", "charging_station"],
      chargingDistancesById: [{ id: "a", distanceM: 780, source: "live" }],
    });
    const access = [{ anchorName: "锚点1", drivingDistanceM: 1200, drivingDurationS: 420 }];
    const feas = { powerCapacityOk: true, landLeaseYears: 8, fireCompliant: true };
    const d1 = computeDimensions({ candidateId: "d", metrics: snapshot, access, feasibility: feas });
    const d2 = computeDimensions({ candidateId: "d", metrics: snapshot, access, feasibility: feas });
    assert(JSON.stringify(d1) === JSON.stringify(d2), "两次计算结果不一致（引擎不确定）");
    const o1 = scoreWithWeights(d1, DEFAULT_WEIGHTS);
    const o2 = scoreWithWeights(d2, DEFAULT_WEIGHTS);
    assert(o1.total === o2.total, `总分不一致 ${o1.total} vs ${o2.total}`);
    assert(approx(o1.evaluableWeight, 1, 1e-9), `全部维度可评估时完整度应为 1，实际 ${o1.evaluableWeight}`);
  });

  // ---------- 7. 公式字典 ----------
  console.log("\n[7] 证据链公式字典");
  await check("六维均有公式与阈值说明", () => {
    const legend = dimensionLegend();
    assert(legend.length === 6, `维度数 ${legend.length} ≠ 6`);
    for (const l of legend) {
      assert(!l.formula.includes("未定义"), `${l.label} 缺少公式`);
      assert(l.threshold.length > 0, `${l.label} 缺少阈值说明`);
    }
  });

  // ---------- 8. V2.2 子类目部分失败不得补零 ----------
  console.log("\n[8] V2.2 子类目部分失败 / 零结果 / 全失败");
  const mk = (queried: string[], rings: Record<string, { subjects: number }>, extra: Partial<MetricsSnapshot> = {}) =>
    snapshotWith({
      rings1km: Object.fromEntries(Object.entries(rings).map(([k, v]) => [k, { records: v.subjects, subjects: v.subjects }])),
      queriedCategories: queried,
      ...extra,
    });

  await check("residential 成功、office 失败 → 需求维度不可评估（不按 0 计）", () => {
    const snap = mk(["residential"], { residential: { subjects: 20 } });
    const dims = computeDimensions({ candidateId: "p1", metrics: snap, access: null, feasibility: null });
    const demand = dims.find((d) => d.key === "demand")!;
    assert(demand.evaluable === false, "需求维度不应可评估");
    assert(demand.normalized === null, "不可评估维度不应有计入分");
    assert(demand.partial === true, "应标记为部分取数");
    assert(typeof demand.provisionalScore === "number", "应给出参考分");
    assert(demand.inputs.missing.includes("office"), "应声明缺失 office");
  });

  await check("office 成功、residential 失败 → 同上（方向对称）", () => {
    const snap = mk(["office"], { office: { subjects: 18 } });
    const dims = computeDimensions({ candidateId: "p2", metrics: snap, access: null, feasibility: null });
    const demand = dims.find((d) => d.key === "demand")!;
    assert(demand.evaluable === false && demand.partial === true, "应为部分取数且不可评估");
    assert(demand.inputs.missing.includes("residential"), "应声明缺失 residential");
  });

  await check("mall 成功、consumption 失败 → 商业维度不可评估", () => {
    const snap = mk(["mall"], { mall: { subjects: 5 } });
    const dims = computeDimensions({ candidateId: "p3", metrics: snap, access: null, feasibility: null });
    const commercial = dims.find((d) => d.key === "commercial")!;
    assert(commercial.evaluable === false, "商业维度不应可评估");
    assert(commercial.partial === true && typeof commercial.provisionalScore === "number", "应标记部分取数并给参考分");
  });

  await check("充电站查询成功但为 0 → 竞争维度为有效 0 分，覆盖维度不可量化", () => {
    const snap = mk(["charging_station"], { charging_station: { subjects: 0 } }, {
      nearestChargingM: null,
      chargingWithin500: 0,
      chargingDistancesById: [],
    });
    const dims = computeDimensions({ candidateId: "p4", metrics: snap, access: null, feasibility: null });
    const comp = dims.find((d) => d.key === "competition")!;
    const cov = dims.find((d) => d.key === "coverage")!;
    assert(comp.evaluable === true, "竞争维度应可评估（查询成功且为 0 站）");
    assert(comp.normalized === 100, `竞争分应为 100，实际 ${comp.normalized}`);
    assert(cov.evaluable === false, "覆盖缺口无法用最近距离量化，应不可评估");
    assert(cov.provisionalScore === 100, "覆盖应给出参考分 100");
  });

  await check("全部类别成功 → 四维度可评估且完整度高", () => {
    const snap = mk(
      ["residential", "office", "mall", "consumption", "charging_station"],
      { residential: { subjects: 12 }, office: { subjects: 8 }, mall: { subjects: 4 }, consumption: { subjects: 10 }, charging_station: { subjects: 2 } },
      { nearestChargingM: 900, chargingWithin500: 1, chargingDistancesById: [{ id: "a", distanceM: 900, source: "live" }] },
    );
    const out = evaluateCandidate(
      { candidateId: "p5", metrics: snap, access: [{ anchorName: "A", drivingDistanceM: 800, drivingDurationS: 400 }], feasibility: { powerCapacityOk: true, landLeaseYears: 8, fireCompliant: true } },
      DEFAULT_WEIGHTS,
    );
    assert(out.dimensions.filter((d) => d.evaluable).length === 6, "六维应全部可评估");
    assert(out.dataCompleteness.ratio === 1, `完整度应为 1，实际 ${out.dataCompleteness.ratio}`);
    assert(out.dataCompleteness.status === "complete", `状态应为 complete，实际 ${out.dataCompleteness.status}`);
    assert(out.confidence === "high", `可信度应为 high，实际 ${out.confidence}`);
  });

  await check("多维失败 → 状态 insufficient 且不参与排名", () => {
    const snap = mk(["residential"], { residential: { subjects: 3 } });
    const out = evaluateCandidate({ candidateId: "p6", metrics: snap, access: null, feasibility: null }, DEFAULT_WEIGHTS);
    assert(out.dataCompleteness.status === "insufficient", `状态应为 insufficient，实际 ${out.dataCompleteness.status}`);
    assert(participatesInRanking(out) === false, "数据严重不足的候选不应参与排名");
    assert(out.dataCompleteness.ratio < 0.5, `完整度应 <0.5，实际 ${out.dataCompleteness.ratio}`);
  });

  await check("四个概念互不混用：改权重不改变数据完整度", () => {
    const snap = mk(
      ["residential", "office", "mall", "consumption", "charging_station"],
      { residential: { subjects: 10 }, office: { subjects: 6 }, mall: { subjects: 3 }, consumption: { subjects: 8 }, charging_station: { subjects: 1 } },
      { nearestChargingM: 1500, chargingWithin500: 0, chargingDistancesById: [{ id: "b", distanceM: 1500, source: "live" }] },
    );
    const base = evaluateCandidate({ candidateId: "p7", metrics: snap, access: null, feasibility: null }, DEFAULT_WEIGHTS);
    const skewed = evaluateCandidate(
      { candidateId: "p7", metrics: snap, access: null, feasibility: null },
      { demand: 60, coverage: 10, competition: 10, accessibility: 5, commercial: 10, feasibility: 5 },
    );
    assert(base.dataCompleteness.ratio === skewed.dataCompleteness.ratio, "权重变化不应影响数据完整度");
    assert(base.evaluableRatio === skewed.evaluableRatio, "权重变化不应影响可评估比例");
    assert(Math.abs(base.total - skewed.total) > 0.5, "权重变化应改变总分（否则权重未生效）");
  });

  await check("完整度按采集项计算，与评分权重/可评估权重不同", () => {
    const snap = mk(["residential", "office"], { residential: { subjects: 5 }, office: { subjects: 5 } });
    const dims = computeDimensions({ candidateId: "p8", metrics: snap, access: null, feasibility: null });
    const c = computeDataCompleteness({ candidateId: "p8", metrics: snap, access: null, feasibility: null }, dims);
    // 7 项应有数据中采集到 2 项
    assert(c.required.length === 7, `应有项应为 7，实际 ${c.required.length}`);
    assert(c.collected.length === 2, `已采集应为 2，实际 ${c.collected.length}`);
    assert(Math.abs(c.ratio - 2 / 7) < 0.001, `完整度应为 2/7≈0.286，实际 ${c.ratio}`);
  });

  // ---------- 9. 投资测算模型 ----------
  console.log("[9] 投资测算模型（投资金额 / 现金流 / 敏感性）");
  await check("默认假设可产生完整且可复算的投资结果", () => {
    const r = computeInvestmentModel({});
    assert(r.modelVersion === INVESTMENT_MODEL_VERSION, "模型版本不一致");
    assert(r.capex.totalWan > 0, "总投资应大于 0");
    assert(r.energy.totalKwh > 0, "年吞吐电量应大于 0");
    assert(r.scenarios.length === 3, "应包含保守/基准/乐观三个情景");
    assert(r.sensitivity.length === 6, "应包含六个单因素敏感性方向");
    assert(r.warnings.some((w) => w.code === "ASSUMPTIONS_NOT_OBSERVED"), "应显式提示假设不是经营观测数据");
    const again = computeInvestmentModel({});
    assert(again.capex.totalWan === r.capex.totalWan, "投资额应可复算");
    assert(again.returns.npvWan === r.returns.npvWan, "NPV 应可复算");
    assert(again.returns.paybackYears === r.returns.paybackYears, "回收期应可复算");
  });

  await check("利用率升高 → 电量、毛利、NPV 上升且回收期缩短", () => {
    const base = computeInvestmentModel({});
    const higher = computeInvestmentModel({
      assumptions: {
        ...DEFAULT_INVESTMENT_ASSUMPTIONS,
        dcUtilizationPct: DEFAULT_INVESTMENT_ASSUMPTIONS.dcUtilizationPct * 1.5,
        acUtilizationPct: DEFAULT_INVESTMENT_ASSUMPTIONS.acUtilizationPct * 1.5,
      },
    });
    assert(higher.energy.totalKwh > base.energy.totalKwh, "利用率提高应增加年电量");
    assert(higher.revenue.serviceGrossProfitWan > base.revenue.serviceGrossProfitWan, "利用率提高应增加服务费毛利");
    assert(higher.returns.npvWan > base.returns.npvWan, "利用率提高应提升 NPV");
    assert(
      higher.returns.paybackYears != null &&
        base.returns.paybackYears != null &&
        higher.returns.paybackYears < base.returns.paybackYears,
      "利用率提高应缩短回收期",
    );
  });

  await check("保守 < 基准 < 乐观（情景 NPV 单调）", () => {
    const r = computeInvestmentModel({});
    const low = r.scenarios[0]!;
    const base = r.scenarios[1]!;
    const high = r.scenarios[2]!;
    assert(low.npvWan < base.npvWan && base.npvWan < high.npvWan, "利用率情景 NPV 应随利用率单调上升");
  });

  await check("可行性台账可触发一票否决与租期风险提示", () => {
    const r = computeInvestmentModel({
      feasibility: { powerCapacityOk: false, landLeaseYears: 3, fireCompliant: false },
      dataCompleteness: 0.4,
    });
    const codes = new Set(r.warnings.map((w) => w.code));
    assert(codes.has("POWER_CAPACITY"), "电力不可行应产生高危提示");
    assert(codes.has("FIRE_COMPLIANCE"), "消防不合规应产生高危提示");
    assert(codes.has("LEASE_SHORTER_THAN_PROJECT"), "租期短于测算期应产生提示");
    assert(codes.has("LOW_DATA_COMPLETENESS"), "低数据完整度应产生提示");
  });

  await check("零服务费/全零利用率下不伪造正收益", () => {
    const r = computeInvestmentModel({
      assumptions: { ...DEFAULT_INVESTMENT_ASSUMPTIONS, dcUtilizationPct: 0, acUtilizationPct: 0, otherRevenueWanPerYear: 0 },
    });
    assert(r.energy.totalKwh === 0, "零利用率应产生零电量");
    assert(r.returns.npvWan < 0, "零收入时 NPV 应为负");
    assert(r.returns.irr == null, "零收入时不应伪造 IRR");
  });

  // ---------- 10. 邮箱用户密码 ----------
  console.log("[10] 邮箱用户密码哈希");
  await check("用户密码哈希不落明文且可校验", async () => {
    const hash = await hashUserPassword("correct-horse-battery-staple");
    assert(hash.startsWith("scrypt:"), "应使用 scrypt 格式");
    assert(!hash.includes("correct-horse-battery-staple"), "哈希中不应出现明文");
    assert((await verifyUserPassword("correct-horse-battery-staple", hash)) === true, "正确密码应通过");
    assert((await verifyUserPassword("wrong-password", hash)) === false, "错误密码应拒绝");
    assert((await verifyUserPassword("correct-horse-battery-staple", "bad-hash")) === false, "非法哈希应拒绝");
  });
  // ---------- 11. 候选展示去重 ----------
  console.log("\n[11] 候选展示去重");
  await check("15m 内只保留最新候选；同名不同点位加坐标后缀", async () => {
    const out = dedupeCandidatesForDisplay([
      { id: "old", name: "覆盖缺口格网1", lng: 113.95, lat: 22.54, createdAt: "2026-01-01T00:00:00Z" },
      { id: "new", name: "覆盖缺口格网1", lng: 113.95001, lat: 22.54001, createdAt: "2026-01-02T00:00:00Z" },
      { id: "far", name: "覆盖缺口格网1", lng: 113.96, lat: 22.55, createdAt: "2026-01-03T00:00:00Z" },
      { id: "b", name: "候选B", lng: 113.97, lat: 22.56, createdAt: "2026-01-02T00:00:00Z" },
    ]);
    assert(out.duplicateCount === 1, "应隐藏 1 条同位置旧候选");
    assert(out.items.length === 3, "去重后应有 3 条唯一候选");
    assert(out.items.some((x) => x.id === "new"), "应保留同位置最新候选");
    assert(!out.items.some((x) => x.id === "old"), "旧候选不应进入展示");
    const far = out.items.find((x) => x.id === "far");
    const b = out.items.find((x) => x.id === "b");
    assert(Boolean(far?.displayName.includes("113.9600")), "同名不同点位应加坐标后缀");
    assert(b?.displayName === "候选B", "唯一名称不加后缀");
  });

  // ---------- 12. AI 策略顾问输出诊断 ----------
  console.log("\n[12] AI 策略顾问输出截断诊断");
  await check("达到 maxTokens 的残缺 JSON 明确标记为截断而非普通格式错误", () => {
    const cut = '{"goal":"测试","priorities":[{"strategyId":"S2","priority":95},{"strategyId":"S4"';
    const parsed = extractJsonObject(cut);
    assert(parsed === null, "残缺 JSON 不应解析成功");
    const truncated = advisorJsonFailure({ finishReason: "length", outputTokens: 2000, maxTokens: 2000, parsed });
    assert(truncated?.code === "truncated", "finishReason=length 应标记为截断");
    assert(Boolean(truncated?.message.includes("2000 tokens")), "错误提示应包含实际输出上限");
    assert(Boolean(truncated?.message.includes("最大输出 Token")), "错误提示应给出可操作建议");
    const inferred = advisorJsonFailure({ finishReason: null, outputTokens: 2000, maxTokens: 2000, parsed });
    assert(inferred?.code === "truncated", "输出 tokens 等于上限且 JSON 不完整也应识别为截断");
    const invalid = advisorJsonFailure({ finishReason: "stop", outputTokens: 88, maxTokens: 2000, parsed });
    assert(invalid?.code === "invalid_json", "未触及上限时才归为普通非法 JSON");
    const ok = advisorJsonFailure({ finishReason: "stop", outputTokens: 88, maxTokens: 2000, parsed: { ok: true } });
    assert(ok === null, "成功解析时不应返回错误");
  });

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  if (failed > 0) {
    console.log("失败项：");
    for (const f of failures) console.log(` - ${f}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("测试运行异常：", e);
  process.exit(2);
});
