/**
 * V2.3 城市数据集验收（真实查库 / 真实统计）。
 *
 * 运行：npx tsx scripts/verify-v23-dataset.ts
 * 退出码：0 = 全部通过；1 = 存在失败项。
 */
import { prisma } from "@/lib/prisma";
import { computeDatasetStats, refreshDataset, listAllCityDatasets, EXPECTED_CATEGORIES } from "@/services/city-dataset";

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
  console.log("\n[1] 建立深圳/成都/杭州三个数据集（真实数据）");
  await check("深圳刷新数据集：计数与库内真实数据一致，状态非 not_started", async () => {
    const d = await refreshDataset("440300", { force: true });
    const [poiN, candN] = await Promise.all([
      prisma.poi.count({ where: { cityKey: "440300" } }),
      prisma.candidate.count({ where: { cityKey: "440300" } }),
    ]);
    assert(d.recordCount === poiN, `数据集 POI=${d.recordCount} 与库内 ${poiN} 不一致`);
    assert(d.candidatesCount === candN, `数据集候选=${d.candidatesCount} 与库内 ${candN} 不一致`);
    assert(d.recordCount > 0, `POI=${d.recordCount}`);
    assert(d.status !== "not_started", `状态=${d.status}`);
    return `POI ${d.recordCount} / 候选 ${d.candidatesCount} / 完整度 ${(d.completeness * 100).toFixed(0)}%`;
  });

  await check("成都数据集：not_started（0 数据，不得继承深圳）", async () => {
    const d = await refreshDataset("510100");
    assert(d.recordCount === 0, `POI=${d.recordCount}`);
    assert(d.candidatesCount === 0, `候选=${d.candidatesCount}`);
    assert(d.status === "not_started", `状态=${d.status}`);
    assert(d.completeness === 0, `完整度=${d.completeness}`);
  });

  await check("杭州数据集：not_started", async () => {
    const d = await refreshDataset("330100");
    assert(d.status === "not_started" && d.recordCount === 0, `状态=${d.status} POI=${d.recordCount}`);
  });

  console.log("\n[2] 唯一性与隔离");
  await check("同一城市重复刷新不产生重复记录（唯一约束生效）", async () => {
    await refreshDataset("440300");
    await refreshDataset("440300");
    const n = await prisma.cityDataset.count({ where: { cityAdcode: "440300", businessType: "charging" } });
    assert(n === 1, `记录数=${n}`);
  });

  await check("三城数据集记录互不覆盖（各一条）", async () => {
    const rows = await prisma.cityDataset.findMany({ where: { businessType: "charging" }, select: { cityAdcode: true, recordCount: true } });
    const sz = rows.find((r) => r.cityAdcode === "440300");
    const cd = rows.find((r) => r.cityAdcode === "510100");
    const hz = rows.find((r) => r.cityAdcode === "330100");
    assert((sz?.recordCount ?? 0) > 0, `深圳=${sz?.recordCount}`);
    assert(cd?.recordCount === 0, `成都=${cd?.recordCount}`);
    assert(hz?.recordCount === 0, `杭州=${hz?.recordCount}`);
    return `深圳 ${sz?.recordCount} / 成都 0 / 杭州 0`;
  });

  console.log("\n[3] 全国概览（真实统计）");
  await check("全国可分析城市 369 个（385 地级市 - 台湾 20 市 + 4 直辖市，排除 5 个拆分单元）", async () => {
    const rows = await listAllCityDatasets();
    // 390 level=city - 5 直辖市拆分单元 = 385；其中台湾 20 市数据受限，不进入可分析城市；+4 直辖市 = 369
    assert(rows.length === 369, `城市数=${rows.length}`);
    assert(rows.every((r) => !["71", "81", "82"].some((p) => r.cityAdcode.startsWith(p))), "可分析城市中混入了港澳台");
    const sz = rows.find((r) => r.cityAdcode === "440300");
    const bj = rows.find((r) => r.cityAdcode === "110000");
    assert(sz?.status !== "not_started", `深圳状态=${sz?.status}`);
    assert(bj?.provinceName === "北京市", `北京省份=${bj?.provinceName}`);
    return `${rows.length} 城市（不含港澳台 20 市）`;
  });

  await check("概览中无直辖市拆分单元（北京城区/重庆城区不应出现）", async () => {
    const rows = await listAllCityDatasets();
    const bad = rows.filter((r) => r.cityName.includes("城区") || r.cityName.includes("郊县"));
    assert(bad.length === 0, `出现 ${bad.map((x) => x.cityName).join(",")}`);
  });

  console.log("\n[4] 完整度口径（与评分权重无关）");
  await check("完整度 = 注册表内已有类别 / 10，缺失清单与之一致", async () => {
    const stats = await computeDatasetStats("440300");
    assert(EXPECTED_CATEGORIES.length === 10, `应有类别=${EXPECTED_CATEGORIES.length}`);
    const present = EXPECTED_CATEGORIES.filter((c) => (stats.categoryCounts[c] ?? 0) > 0).length;
    assert(Math.abs(stats.completeness - present / EXPECTED_CATEGORIES.length) < 1e-6, `完整度 ${stats.completeness} ≠ ${present}/10`);
    assert(stats.missingCategories.length === EXPECTED_CATEGORIES.length - present, `缺失 ${stats.missingCategories.length}（应 ${EXPECTED_CATEGORIES.length - present}）`);
    for (const u of stats.unknownCategories) assert(!EXPECTED_CATEGORIES.includes(u), `${u} 不应在未知类别里`);
    return `注册表内 ${present}/10 类，遗留未知类别：${stats.unknownCategories.join(",") || "无"}`;
  });

  await check("非注册表类别不计入完整度（受控用例：临时写入未知类别）", async () => {
    const TEST_POI = "v23-dataset-unknown-cat-test";
    await prisma.poi.upsert({
      where: { id: TEST_POI },
      update: {},
      create: { id: TEST_POI, name: "受控用例·未知类别", category: "industrial_park", lng: 120.15, lat: 30.28, cityKey: "330100", adcode: "330106", source: "test_fixture" },
    });
    try {
      const stats = await computeDatasetStats("330100");
      assert(stats.completeness === 0, `未知类别不应计入完整度，实际 ${stats.completeness}`);
      assert(stats.unknownCategories.includes("industrial_park"), `未知类别未被标注：${stats.unknownCategories.join(",")}`);
      assert(stats.recordCount === 1, `recordCount=${stats.recordCount}`);
      return `未知类别 industrial_park 已标注，完整度仍为 ${stats.completeness}`;
    } finally {
      await prisma.poi.deleteMany({ where: { id: TEST_POI } });
    }
  });

  await check("来源分布统计正确（sourceSummary）", async () => {
    const stats = await computeDatasetStats("440300");
    const total = Object.values(stats.sourceSummary).reduce((s, n) => s + n, 0);
    assert(total === stats.recordCount, `来源合计 ${total} ≠ POI ${stats.recordCount}`);
    return JSON.stringify(stats.sourceSummary);
  });

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  if (failed > 0) {
    for (const f of failures) console.log(` - ${f}`);
    process.exitCode = 1;
  }
}

void main().finally(() => prisma.$disconnect());
