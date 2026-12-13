/**
 * 城市投资机会区域识别（V2.4）。
 *
 * 评分为**选址辅助决策**，不是盈利预测：
 * score = 100 × (w_d·需求 + w_s·供给缺口 + w_c·竞争 + w_p·数据完整度)
 *
 * 硬约束：
 * - 缺失数据不当 0：关键指标缺失 → 不可评估（notEvaluable），不参与排名；
 * - 数据不足不产生高置信度：完整度 < 阈值 → 不评估；置信度按完整度分级；
 * - 权重可配置、逐项可查看、公式随结果返回。
 */
import { PointIndex } from "./geo";
import { OPPORTUNITY_CONFIG, SPATIAL_ALGORITHM_VERSION, buildMeta, normalizeWeights } from "./config";
import type { AnalysisMeta, DensityCell, Facility, GridSpec, OpportunityArea, OpportunityResult, OpportunityWeights } from "./types";

export interface OpportunityInput {
  grid: GridSpec;
  densityCells: DensityCell[];
  facilities: Facility[];
  radiusM: number;
  weights?: Partial<OpportunityWeights> | null;
  dataCompleteness: number;
  dataComplete: boolean;
  config?: Partial<{ minCompleteness: number; gradeA: number; gradeB: number; competitionCap: number; maxAreas: number }>;
}

export function analyzeOpportunity(input: OpportunityInput): OpportunityResult {
  const cfg = { ...OPPORTUNITY_CONFIG, ...(input.config ?? {}) };
  const weights = normalizeWeights(input.weights);
  const { grid, densityCells, facilities, radiusM } = input;
  const index = new PointIndex(facilities, Math.max(500, grid.cellM), (grid.bbox.minLat + grid.bbox.maxLat) / 2);
  // 只需判断是否在服务半径内：搜索到 2R 足以给出同样结论，避免全城扫描阻塞事件循环
  const maxSearch = Math.min(Math.max(radiusM * 2, 2000), 10000);

  let maxProxy = 0;
  for (const c of densityCells) if (c.demandProxy > maxProxy) maxProxy = c.demandProxy;

  const areas: OpportunityArea[] = [];
  const notEvaluable: OpportunityResult["notEvaluable"] = [];
  const noFacilityData = facilities.length === 0;

  for (const cell of densityCells) {
    if (input.dataCompleteness < cfg.minCompleteness) {
      notEvaluable.push({ row: cell.row, col: cell.col, centerLng: cell.lng, centerLat: cell.lat, reason: `城市数据完整度 ${(input.dataCompleteness * 100).toFixed(0)}% 低于阈值，暂不可评估` });
      continue;
    }
    if (noFacilityData) {
      notEvaluable.push({ row: cell.row, col: cell.col, centerLng: cell.lng, centerLat: cell.lat, reason: "该城市没有充电设施数据，无法计算供给与竞争指标" });
      continue;
    }
    if (cell.demandProxy <= cfg.minDemandProxy) {
      notEvaluable.push({ row: cell.row, col: cell.col, centerLng: cell.lng, centerLat: cell.lat, reason: "该格网没有需求类 POI 数据（数据缺口），不参与机会排名" });
      continue;
    }

    const hit = index.nearest(cell, maxSearch);
    const nearest = hit ? hit.distanceM : null;
    const within = index.withinRadius(cell, radiusM).length;

    const demandScore = maxProxy > 0 ? (cell.demandProxy / maxProxy) * 100 : 0;
    // 供给缺口：越远离最近站，缺口越大（0=紧邻站点，100=半径外或无站）。
    // 注意方向：nearest=0 → 0 分；nearest=R 或更远 → 100 分。
    const supplyGapScore = nearest === null ? 100 : Math.min(100, (nearest / radiusM) * 100);
    const competitionPressure = Math.min(1, within / Math.max(1, cfg.competitionCap));
    const competitionScore = (1 - competitionPressure) * 100;
    const completenessScore = input.dataCompleteness * 100;

    const score =
      weights.demand * demandScore +
      weights.supplyGap * supplyGapScore +
      weights.competition * competitionScore +
      weights.completeness * completenessScore;

    const confidence: OpportunityArea["confidence"] = input.dataCompleteness >= 0.8 ? "high" : input.dataCompleteness >= 0.5 ? "medium" : "low";
    const reasons = [
      `需求代理指数 ${Math.round(demandScore)}/100（格网 POI 加权 ${cell.demandProxy.toFixed(2)}，本次最大 ${maxProxy.toFixed(2)}）`,
      nearest === null
        ? `搜索 ${maxSearch}m 内无充电站，供给缺口 100/100`
        : `最近充电站 ${Math.round(nearest)}m（服务半径 ${radiusM}m），供给缺口 ${Math.round(supplyGapScore)}/100`,
      `半径 ${radiusM}m 内竞争设施 ${within} 个，竞争得分 ${Math.round(competitionScore)}/100`,
      `城市数据完整度 ${(input.dataCompleteness * 100).toFixed(0)}%，置信度 ${confidence}`,
    ];
    const risks = [
      "机会评分仅为选址辅助，不代表投资收益、回本周期或真实市场需求",
      "无枪数/功率/可用率/价格/运营状态，竞争与供给只反映空间分布",
      "POI 密度是需求代理指标，未接入车流、订单与人口数据",
    ];
    if (confidence !== "high") risks.push("数据完整度不足，结论需谨慎，建议先补充采集再决策");

    areas.push({
      row: cell.row,
      col: cell.col,
      centerLng: cell.lng,
      centerLat: cell.lat,
      cellM: cell.cellM,
      score: Number(score.toFixed(1)),
      grade: score >= cfg.gradeA ? "A" : score >= cfg.gradeB ? "B" : "C",
      confidence,
      evaluable: true,
      metrics: {
        demandProxy: Number(cell.demandProxy.toFixed(3)),
        demandScore: Math.round(demandScore),
        supplyGapScore: Math.round(supplyGapScore),
        competitionPressure: Number(competitionPressure.toFixed(3)),
        competitionScore: Math.round(competitionScore),
        completenessScore: Math.round(completenessScore),
        nearestFacilityM: nearest === null ? null : Math.round(nearest),
        facilityWithinRadius: within,
      },
      reasons,
      risks,
    });
  }

  areas.sort((a, b) => b.score - a.score);
  const top = areas.slice(0, cfg.maxAreas);

  const meta: AnalysisMeta = buildMeta({
    dataCompleteness: input.dataCompleteness,
    dataComplete: input.dataComplete,
    caliber:
      `网格 ${grid.cellM}m；服务半径 ${radiusM}m；需求代理按 POI 加权密度（本次最大值归一）；` +
      `供给缺口=min(100,最近站距离/半径×100)（无站=100）；竞争得分=(1-min(1,半径内站数/${cfg.competitionCap}))×100；` +
      `数据完整度得分=城市完整度×100`,
    limitations: [
      "评分为选址辅助决策，不代表盈利预测/投资回报/真实需求",
      "缺失关键数据的格网不参与排名（notEvaluable），不会用 0 分填充",
      "需求代理与竞争指标均只基于空间数据，缺少枪数/价格/运营状态",
      "网格越细越容易受采样噪声影响，建议同时看 500m 与 1km 结果",
    ],
  });

  return {
    radiusM,
    grid: { rows: grid.rows, cols: grid.cols, cellM: grid.cellM, scopeSource: grid.scopeSource },
    areas: top,
    notEvaluable: notEvaluable.slice(0, 50),
    weights,
    formula:
      `${SPATIAL_ALGORITHM_VERSION}: score = 100 × (` +
      `${weights.demand.toFixed(2)}·demandScore + ${weights.supplyGap.toFixed(2)}·supplyGapScore + ` +
      `${weights.competition.toFixed(2)}·competitionScore + ${weights.completeness.toFixed(2)}·completenessScore)`,
    meta,
  };
}
