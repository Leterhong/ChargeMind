import { prisma } from "@/lib/prisma";
import { createHash } from "node:crypto";
import { computeInvestmentModel, DEFAULT_INVESTMENT_ASSUMPTIONS } from "@/services/investment-model";

/** 种子数据：全部来自阶段0真实调用结果（2026-12-10，深圳·南山科技园片区）。
 *  竞品样本仅5站（用于演示评分链路），非1km围栏全量竞品；全量口径见 SupplySnapshot。
 *
 *  V2.3 修正（fresh install 真 bug）：`cityKey` 必须写 6 位市级 adcode。
 *  原种子写的是旧业务键 `shenzhen`、且 POI 完全没有 cityKey —— 在**全新库**上
 *  （先 migrate 再 seed）不会再有迁移回填，会导致所有 POI/候选归属为 NULL/旧键，
 *  城市隔离查询一条也查不到；旧服务器因"先 seed 后迁移"被 0004 回填掩盖了这个问题。
 */
const CITY_ADCODE = "440300";

const POIS = [
  { id: "B0FFF4FYPR", name: "深圳湾科技生态园", category: "industrial_park", lng: 113.952743, lat: 22.530351, adcode: "440305" },
  { id: "BV10249975", name: "高新园(地铁站)", category: "metro_station", lng: 113.953842, lat: 22.540236, adcode: "440305" },
  { id: "B0FFH6D6P0", name: "普天新能源汽车充电站(粤海街道中国科技开发院)", category: "charging_station", lng: 113.953363, lat: 22.538105, adcode: "440305" },
  { id: "B0FFHH49E6", name: "特斯拉超级充电站(深圳市中电照明中心)", category: "charging_station", lng: 113.956745, lat: 22.537205, adcode: "440305" },
  { id: "B0FFH8XPUV", name: "聚电科技汽车充电站(德赛科技大厦停车场)", category: "charging_station", lng: 113.954148, lat: 22.538968, adcode: "440305" },
  { id: "B0FFHOQI1J", name: "充电网汽车充电站(高新南六道)", category: "charging_station", lng: 113.95309, lat: 22.535859, adcode: "440305" },
  { id: "B0FFK84UIX", name: "南方和顺汽车充电站", category: "charging_station", lng: 113.954745, lat: 22.532205, adcode: "440305" },
];

async function main() {
  for (const p of POIS) {
    await prisma.poi.upsert({
      where: { id: p.id },
      update: { name: p.name, lng: p.lng, lat: p.lat, category: p.category, adcode: p.adcode, cityKey: CITY_ADCODE },
      create: { ...p, cityKey: CITY_ADCODE, source: "stage0_verified_sample", collectedAt: new Date("2026-12-10T00:00:00+08:00") },
    });
  }

  const snapshotId = "stage0-snapshot-1km";
  await prisma.supplySnapshot.upsert({
    where: { id: snapshotId },
    update: { cityKey: CITY_ADCODE },
    create: {
      id: snapshotId,
      areaName: "深圳湾科技生态园 1km 围栏",
      centerLng: 113.952743,
      centerLat: 22.530351,
      radiusM: 1000,
      cityKey: CITY_ADCODE,
      categoryCounts: { "011100": 79, "011103": 1, "150900": 8, "150904": 158, "150905": 18, "150906": 28 },
      subjectCounts: { charging_records: 80, charging_unique_names: 76, parking_records: 212, parking_unique_names: 190 },
      note: "阶段0真实统计（原始记录292条）。名称聚合含2个疑似电动自行车站名，未做最终语义剔除；口径为POI记录/名称聚合，非枪数。",
      collectedAt: new Date("2026-12-10T00:00:00+08:00"),
    },
  });

  const candidates = [
    { id: "stage0-c1", name: "候选C1 · 高新园地铁站片区", lng: 113.953842, lat: 22.540236, note: "阶段0演示候选（锚点B），非真实储备地块", cityKey: CITY_ADCODE, adcode: "440305", districtAdcode: "440305" },
    { id: "stage0-c2", name: "候选C2 · 深圳湾科技生态园片区", lng: 113.952743, lat: 22.530351, note: "阶段0演示候选（锚点A），非真实储备地块", cityKey: CITY_ADCODE, adcode: "440305", districtAdcode: "440305" },
  ];
  for (const c of candidates) {
    await prisma.candidate.upsert({ where: { id: c.id }, update: { cityKey: CITY_ADCODE, adcode: "440305", districtAdcode: "440305" }, create: c });
  }

  // 阶段0演示评分结果（与沙箱计算一致）
  const scores = [
    { id: "stage0-score-c1", candidateId: "stage0-c1", total: 17.8, within500: 4, nearestM: 144, compScore: 20, distScore: 14.4 },
    { id: "stage0-score-c2", candidateId: "stage0-c2", total: 59.6, within500: 1, nearestM: 291, compScore: 80, distScore: 29.1 },
  ];
  for (const s of scores) {
    await prisma.score.upsert({
      where: { id: s.id },
      update: {},
      create: {
        id: s.id,
        candidateId: s.candidateId,
        caliber: "demo_v0",
        weights: { competition: 0.6, nearestDistance: 0.4 },
        metrics: {
          within500: s.within500,
          nearestM: s.nearestM,
          compScore: s.compScore,
          distScore: s.distScore,
          distances: [],
          note: "阶段0演示公式，未经业务验证；竞品样本仅5站",
        },
        total: s.total,
        createdAt: new Date("2026-12-10T00:00:00+08:00"),
      },
    });
  }

  // V2.12：半真实示范投资案例。
  // 空间候选与评分来自阶段0深圳真实样本；利用率是按竞争/评分方向做的显式假设，不是实测订单数据。
  const pilotCases = [
    {
      id: "pilot-shenzhen-c1",
      candidateId: "stage0-c1",
      title: "示范案例（投前假设）· 高新园地铁站片区",
      dcUtilizationPct: 9,
      acUtilizationPct: 4,
    },
    {
      id: "pilot-shenzhen-c2",
      candidateId: "stage0-c2",
      title: "示范案例（投前假设）· 深圳湾科技生态园片区",
      dcUtilizationPct: 13,
      acUtilizationPct: 6,
    },
  ] as const;

  for (const pilot of pilotCases) {
    const candidate = candidates.find((c) => c.id === pilot.candidateId);
    if (!candidate) continue;
    const assumptions = {
      ...DEFAULT_INVESTMENT_ASSUMPTIONS,
      dcUtilizationPct: pilot.dcUtilizationPct,
      acUtilizationPct: pilot.acUtilizationPct,
    };
    const result = computeInvestmentModel({
      candidateId: candidate.id,
      candidateName: candidate.name,
      cityKey: CITY_ADCODE,
      assumptions,
      feasibility: null,
      dataCompleteness: null,
    });
    const assumptionsHash = createHash("sha256")
      .update(JSON.stringify({ modelVersion: result.modelVersion, assumptions: result.assumptions }))
      .digest("hex");
    await prisma.investmentCase.upsert({
      where: { id: pilot.id },
      update: {
        candidateId: candidate.id,
        cityKey: CITY_ADCODE,
        title: pilot.title,
        modelVersion: result.modelVersion,
        assumptions: result.assumptions as unknown as object,
        result: result as unknown as object,
        assumptionsHash,
      },
      create: {
        id: pilot.id,
        candidateId: candidate.id,
        cityKey: CITY_ADCODE,
        ownerKey: null,
        title: pilot.title,
        modelVersion: result.modelVersion,
        assumptions: result.assumptions as unknown as object,
        result: result as unknown as object,
        assumptionsHash,
      },
    });
  }

  console.log("seed_done pois=%d candidates=%d", POIS.length, candidates.length);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
