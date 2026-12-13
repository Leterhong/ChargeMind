/**
 * V2.4 空间引擎服务层验收（真实查库，无网络依赖）。
 *
 * 运行：npx tsx scripts/verify-v24-engine.ts [cityAdcode]
 * 覆盖：五类分析、缓存命中、强制重算、数据更新后缓存失效、城市隔离、机会区域落库。
 */
import { prisma } from "@/lib/prisma";
import { runSpatialAnalysis, normalizeParams, type SpatialKind } from "@/services/spatial-engine-service";

const CITY = process.argv[2] && /^\d{6}$/.test(process.argv[2]) ? process.argv[2] : "440300";

let passed = 0;
let failed = 0;
const failures: string[] = [];

async function check(name: string, fn: () => Promise<string | void>) {
  try {
    const detail = await fn();
    passed += 1;
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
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

async function main() {
  console.log(`\n[0] 城市 ${CITY} 的数据基础`);
  const pois = await prisma.poi.groupBy({ by: ["category"], where: { cityKey: CITY }, _count: { _all: true } });
  const byCat = Object.fromEntries(pois.map((p) => [p.category, p._count._all]));
  console.log(`  POI 分类：${JSON.stringify(byCat)}`);

  console.log("\n[1] 五类分析");
  const kinds: SpatialKind[] = ["coverage", "density", "competition", "blindspots", "opportunity"];
  const ids: Record<string, string> = {};

  await check("多半径覆盖：并集/重叠/未覆盖齐全", async () => {
    const p = await runSpatialAnalysis(CITY, "coverage", { radii: [500, 1000, 3000], gridM: 500 });
    ids.coverage = p.id ?? "";
    const r = p.result as { radii: Array<{ radiusM: number; coveredCells: number; overlapCells: number; uncoveredCells: number; coverageRatio: number }> };
    assert(r.radii.length === 3, `半径档数 ${r.radii.length}`);
    assert(p.facilityCount > 0, "设施数为 0");
    assert(r.radii[2]!.coveredCells >= r.radii[0]!.coveredCells, "半径增大覆盖未增加");
    assert(r.radii.every((x) => x.coverageRatio >= 0 && x.coverageRatio <= 1), "覆盖率越界");
    assert(p.grid.cellM >= 500, `cellM=${p.grid.cellM}（城市级 500m 可能被自动放大，不应小于 500）`);
    return `${p.facilityCount} 站 / ${p.grid.rows}×${p.grid.cols} 格（${p.grid.cellM}m）/ 1km 覆盖 ${(r.radii[1]!.coverageRatio * 100).toFixed(0)}% / 重叠格 ${r.radii[1]!.overlapCells}`;
  });

  await check("POI 密度：分类计数与热点排序", async () => {
    const p = await runSpatialAnalysis(CITY, "density", { gridM: 500 });
    ids.density = p.id ?? "";
    const r = p.result as { hotspots: Array<{ demandProxy: number }>; categoryTotals: Record<string, number>; cells: unknown[] };
    assert(r.cells.length > 0, "无格网");
    assert(r.hotspots.length > 0, "无热点");
    assert(r.hotspots[0]!.demandProxy >= r.hotspots[r.hotspots.length - 1]!.demandProxy, "热点未降序");
    const demandTotal = Object.values(r.categoryTotals).reduce((a, b) => a + b, 0);
    assert(demandTotal > 0, "需求类 POI 为 0（需先回填）");
    return `${demandTotal} 条需求 POI / ${r.hotspots.length} 个热点`;
  });

  await check("竞争分析：多半径计数与密度", async () => {
    const p = await runSpatialAnalysis(CITY, "competition", { radii: [500, 1000, 3000] });
    ids.competition = p.id ?? "";
    const r = p.result as { radii: Array<{ facilityCount: number; densityPerKm2: number }>; overlapRatio: number };
    assert(r.radii.length === 3, "半径档数不对");
    assert(r.radii[2]!.facilityCount >= r.radii[0]!.facilityCount, "半径增大竞争设施未增加");
    assert(r.overlapRatio >= 0 && r.overlapRatio <= 1, "重叠比例越界");
    return `1km ${r.radii[1]!.facilityCount} 站`;
  });

  await check("盲区：汇总自洽 + 分级齐全", async () => {
    const p = await runSpatialAnalysis(CITY, "blindspots", { radiusM: 1000, gridM: 500 });
    ids.blindspots = p.id ?? "";
    const r = p.result as {
      summary: { high: number; medium: number; low: number; insufficient: number; total: number; blind: number };
      blindspots: Array<{ grade: string }>;
    };
    const s = r.summary;
    assert(s.high + s.medium + s.low + s.insufficient === s.blind, `分级合计 ${s.high + s.medium + s.low + s.insufficient} ≠ 盲区 ${s.blind}`);
    assert(s.total > 0, "总格数为 0");
    assert(r.blindspots.length > 0, "盲区列表为空");
    return `盲区 ${s.blind}/${s.total}，高 ${s.high} / 中 ${s.medium} / 低 ${s.low} / 数据不足 ${s.insufficient}`;
  });

  await check("机会评分：可评估区域排序 + 不可评估单列 + 落库", async () => {
    const p = await runSpatialAnalysis(CITY, "opportunity", { radiusM: 1000, gridM: 500 });
    ids.opportunity = p.id ?? "";
    const r = p.result as unknown as {
      areas: Array<{ score: number; grade: string; reasons: string[]; metrics: { demandScore: number } }>;
      notEvaluable: unknown[];
      weights: Record<string, number>;
      formula: string;
      meta: { dataCompleteness: number; limitations: string[] };
    };
    assert(r.formula.includes("spatial_v1"), "公式缺少算法版本");
    assert(Math.abs(Object.values(r.weights).reduce((a, b) => a + b, 0) - 1) < 1e-9, "权重不为 1");
    if (r.meta.dataCompleteness >= 0.3) {
      assert(r.areas.length > 0, "完整度足够却没有机会区域");
      for (let i = 1; i < r.areas.length; i += 1) assert(r.areas[i - 1]!.score >= r.areas[i]!.score, "未按分数降序");
    } else {
      assert(r.areas.length === 0, "完整度不足仍产出机会区域");
    }
    assert(r.meta.limitations.length >= 3, "缺少限制说明");
    const persisted = await prisma.spatialOpportunityArea.count({ where: { resultId: p.id } });
    assert(persisted === r.areas.length, `落库 ${persisted} ≠ 结果 ${r.areas.length}`);
    return `完整度 ${(r.meta.dataCompleteness * 100).toFixed(0)}% / 机会 ${r.areas.length} / 不可评估 ${r.notEvaluable.length}`;
  });

  console.log("\n[2] 缓存");
  await check("相同参数第二次命中缓存（同 id）", async () => {
    const p = await runSpatialAnalysis(CITY, "coverage", { radii: [500, 1000, 3000], gridM: 500 });
    assert(p.cached === true, "未命中缓存");
    assert(p.id === ids.coverage, `id 不一致 ${p.id} ≠ ${ids.coverage}`);
    return `id=${p.id}`;
  });

  await check("force=1 强制重算并复用同一结果记录", async () => {
    const p = await runSpatialAnalysis(CITY, "coverage", { radii: [500, 1000, 3000], gridM: 500, force: true });
    assert(p.cached === false, "force 仍返回缓存");
    assert(p.id === ids.coverage, "force 产生了新 id（应更新同一条）");
    return "重算完成";
  });

  await check("数据变化 → 缓存键变化（自然失效）", async () => {
    const TEST_ID = "v24-cache-test-poi";
    await prisma.poi.create({
      data: { id: TEST_ID, name: "缓存测试点", category: "residential", lng: 114.0579, lat: 22.5435, cityKey: CITY, source: "test_fixture" },
    });
    try {
      const p = await runSpatialAnalysis(CITY, "coverage", { radii: [500, 1000, 3000], gridM: 500 });
      assert(p.cached === false, "新增数据后仍命中旧缓存");
      assert(p.id !== ids.coverage, "缓存键未变化");
    } finally {
      await prisma.poi.deleteMany({ where: { id: TEST_ID } });
    }
    return "新增 POI 后未复用旧结果";
  });

  console.log("\n[3] 城市隔离");
  await check("无数据城市：返回空结果，不借用当前城市数据", async () => {
    const other = CITY === "510100" ? "330100" : "510100";
    const p = await runSpatialAnalysis(other, "coverage", { gridM: 1000 });
    assert(p.cityAdcode === other, `cityAdcode=${p.cityAdcode}`);
    assert(p.facilityCount === 0, `设施数 ${p.facilityCount}（不应借用其他城市）`);
    assert(p.poiTotal === 0, `POI ${p.poiTotal}（不应借用其他城市）`);
    return `${other} 设施 0 / POI 0`;
  });

  await check("受限城市（台湾）被拒绝", async () => {
    let rejected = false;
    try {
      await runSpatialAnalysis("710400", "coverage", {});
    } catch (e) {
      rejected = String(e instanceof Error ? e.message : e).includes("受限");
    }
    assert(rejected, "受限城市未被拒绝");
    return "710400 rejected";
  });

  console.log("\n[4] 参数归一");
  await check("半径/网格/类别归一", async () => {
    const p = normalizeParams({ radii: [500, 500, 99999], gridM: 120, categories: ["residential", "bad"], radiusM: 9000 });
    assert(JSON.stringify(p.radii) === JSON.stringify([500]), `radii=${p.radii}`);
    assert(p.gridM === 120, `gridM=${p.gridM}`);
    assert(p.radiusM === 5000, `radiusM=${p.radiusM}`);
    assert(JSON.stringify(p.categories) === JSON.stringify(["residential"]), `categories=${p.categories}`);
    return JSON.stringify(p);
  });

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  if (failed > 0) {
    for (const f of failures) console.log(` - ${f}`);
    process.exitCode = 1;
  }
}

void main().finally(() => prisma.$disconnect());
