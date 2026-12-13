import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { haversineM } from "@/lib/spatial-engine";
import { runSpatialAnalysis, type SpatialAnalysisPayload, type SpatialKind } from "@/services/spatial-engine-service";
import { getDataset } from "@/services/city-dataset";
import { assessDataQuality, detectDuplicateFacilities, DEMAND_CATEGORY_KEYS } from "@/services/data-quality";
import type {
  AgentRequirement,
  CandidateDraft,
  DataQualityAssessment,
  DuplicateAssessment,
  ToolExecutionResult,
} from "@/lib/ai-agent/types";

/**
 * AI 业务工具注册中心（V2.5）。
 *
 * 安全边界：
 * - 每个工具参数由 zod 严格校验；
 * - 城市只能来自服务端上下文（ctx.cityAdcode），工具参数若显式传其他城市 → 403；
 * - 工具只读业务数据/调用 V2.4 服务；不执行 SQL、Shell，不直接写业务表（报告除外，由执行器确认后调用）。
 */

export interface ToolContext {
  taskId: string;
  cityAdcode: string;
  cityName: string;
  requirement: AgentRequirement;
  artifacts: {
    dataset?: Awaited<ReturnType<typeof getDataset>>;
    quality?: DataQualityAssessment;
    duplicates?: DuplicateAssessment;
    coverage?: SpatialAnalysisPayload;
    density?: SpatialAnalysisPayload;
    competition?: SpatialAnalysisPayload;
    blindspots?: SpatialAnalysisPayload;
    opportunity?: SpatialAnalysisPayload;
    candidates?: CandidateDraft[];
  };
}

function assertCity(ctx: ToolContext, requested?: string | null) {
  if (requested && requested !== ctx.cityAdcode) {
    throw Errors.forbidden(`工具参数城市（${requested}）与当前城市（${ctx.cityAdcode}）不一致，已拒绝跨城市访问`);
  }
}

function compactCoverage(p: SpatialAnalysisPayload) {
  const r = p.result as unknown as {
    radii: Array<{ radiusM: number; coverageRatio: number; coveredCells: number; overlapCells: number; uncoveredCells: number; coveredAreaM2: number }>;
  };
  return {
    id: p.id ?? null,
    algorithmVersion: p.algorithmVersion,
    dataCompleteness: p.dataCompleteness,
    facilityCount: p.facilityCount,
    grid: p.grid,
    radii: r.radii.map((x) => ({
      radiusM: x.radiusM,
      coverageRatio: Number(x.coverageRatio.toFixed(4)),
      coveredCells: x.coveredCells,
      overlapCells: x.overlapCells,
      uncoveredCells: x.uncoveredCells,
      coveredAreaKm2: Number((x.coveredAreaM2 / 1e6).toFixed(2)),
    })),
  };
}

function compactDensity(p: SpatialAnalysisPayload) {
  const r = p.result as unknown as {
    categoryTotals: Record<string, number>;
    hotspots: Array<{ lng: number; lat: number; demandIndex: number; totalCount: number; counts: Record<string, number> }>;
    maxDemandProxy: number;
  };
  const demandPoiTotal = Object.values(r.categoryTotals).reduce((a, b) => a + b, 0);
  return {
    id: p.id ?? null,
    algorithmVersion: p.algorithmVersion,
    dataCompleteness: p.dataCompleteness,
    /** 参与本次密度计算的需求 POI 数（不是城市全部 POI） */
    demandPoiTotal,
    cityPoiTotal: p.poiTotal,
    grid: p.grid,
    maxDemandProxy: Number(r.maxDemandProxy.toFixed(2)),
    categoryTotals: r.categoryTotals,
    hotspots: r.hotspots.slice(0, 20).map((h) => ({
      lng: Number(h.lng.toFixed(6)),
      lat: Number(h.lat.toFixed(6)),
      demandIndex: Math.round(h.demandIndex),
      totalCount: h.totalCount,
      counts: h.counts,
    })),
  };
}

function compactCompetition(p: SpatialAnalysisPayload) {
  const r = p.result as {
    radii: Array<{ radiusM: number; facilityCount: number; densityPerKm2: number; nearestM: number | null }>;
    nearestFacilities: Array<{ name: string | null; distanceM: number }>;
    overlapRatio: number;
  };
  return {
    id: p.id ?? null,
    algorithmVersion: p.algorithmVersion,
    dataCompleteness: p.dataCompleteness,
    facilityCount: p.facilityCount,
    overlapRatio: Number(r.overlapRatio.toFixed(4)),
    radii: r.radii.map((x) => ({
      radiusM: x.radiusM,
      facilityCount: x.facilityCount,
      densityPerKm2: Number(x.densityPerKm2.toFixed(2)),
      nearestM: x.nearestM === null ? null : Math.round(x.nearestM),
    })),
    nearest: r.nearestFacilities.slice(0, 5),
  };
}

function compactBlindspots(p: SpatialAnalysisPayload) {
  const r = p.result as unknown as {
    summary: Record<string, number>;
    blindspots: Array<{
      lng: number; lat: number; nearestFacilityM: number | null;
      grade: string; demandIndex: number; totalCount: number; reasons: string[];
    }>;
  };
  return {
    id: p.id ?? null,
    algorithmVersion: p.algorithmVersion,
    dataCompleteness: p.dataCompleteness,
    radiusM: (r as unknown as { radiusM?: number }).radiusM ?? null,
    summary: r.summary,
    top: r.blindspots
      .filter((b) => b.grade !== "insufficient")
      .slice(0, 10)
      .concat(r.blindspots.filter((b) => b.grade === "insufficient").slice(0, 3))
      .slice(0, 10)
      .map((b) => ({
        lng: Number(b.lng.toFixed(6)),
        lat: Number(b.lat.toFixed(6)),
        grade: b.grade,
        nearestFacilityM: b.nearestFacilityM === null ? null : Math.round(b.nearestFacilityM),
        demandIndex: Math.round(b.demandIndex),
        reasons: b.reasons,
      })),
  };
}

function compactOpportunity(p: SpatialAnalysisPayload) {
  const r = p.result as unknown as {
    areas: Array<{
      centerLng: number; centerLat: number; cellM: number; score: number; grade: string; confidence: string;
      metrics: Record<string, number | null>; reasons: string[]; risks: string[];
    }>;
    notEvaluable: unknown[];
    weights: Record<string, number>;
    formula: string;
  };
  return {
    id: p.id ?? null,
    algorithmVersion: p.algorithmVersion,
    dataCompleteness: p.dataCompleteness,
    radiusM: (r as unknown as { radiusM?: number }).radiusM ?? null,
    weights: r.weights,
    formula: r.formula,
    areas: r.areas.slice(0, 30).map((a) => ({
      lng: Number(a.centerLng.toFixed(6)),
      lat: Number(a.centerLat.toFixed(6)),
      cellM: a.cellM,
      score: Number(a.score.toFixed(1)),
      grade: a.grade,
      confidence: a.confidence,
      metrics: Object.fromEntries(Object.entries(a.metrics).map(([k, v]) => [k, typeof v === "number" ? Number(v.toFixed(2)) : v])),
      reasons: a.reasons,
      risks: a.risks,
    })),
    notEvaluableCount: r.notEvaluable.length,
  };
}

function districtFor(ctx: ToolContext, districts: Array<{ name: string; centerLng: number | null; centerLat: number | null }>, lng: number, lat: number) {
  let best: { name: string; d: number } | null = null;
  for (const d of districts) {
    if (d.centerLng === null || d.centerLat === null) continue;
    const dist = haversineM({ lng, lat }, { lng: d.centerLng, lat: d.centerLat });
    if (!best || dist < best.d) best = { name: d.name, d: dist };
  }
  return best ? { name: best.name, basis: "nearest_district_center_approx", distanceM: Math.round(best.d) } : null;
}

async function cityDistricts(cityAdcode: string) {
  return prisma.administrativeRegion.findMany({
    where: { enabled: true, level: "district", parentAdcode: cityAdcode },
    select: { name: true, centerLng: true, centerLat: true },
  });
}

/** 工具定义：name + schema + execute(ctx, args) */
export const TOOL_DEFS = {
  get_city_dataset: {
    description: "获取当前城市数据集状态（记录数、完整度、更新时间、缺失类别）",
    schema: z.object({ cityAdcode: z.string().optional() }),
    execute: async (ctx: ToolContext, args: { cityAdcode?: string }): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const ds = await getDataset(ctx.cityAdcode);
      ctx.artifacts.dataset = ds;
      const data = ds
        ? {
            cityAdcode: ds.cityAdcode,
            status: ds.status,
            datasetVersion: ds.datasetVersion,
            recordCount: ds.recordCount,
            completeness: ds.completeness,
            categoryCounts: ds.categoryCounts,
            missingCategories: ds.missingCategories,
            lastCollectedAt: ds.lastCollectedAt,
          }
        : { cityAdcode: ctx.cityAdcode, status: "not_started", recordCount: 0, completeness: 0 };
      return {
        summary: ds
          ? `数据集 ${ds.status}，共 ${ds.recordCount} 条 POI，类别完整度 ${(ds.completeness * 100).toFixed(0)}%`
          : "尚未建立城市数据集",
        data,
        evidence: { kind: "dataset", label: "城市数据集", source: "CityDataset", sourceId: ctx.cityAdcode, params: {} },
        citations: [`CityDataset:${ctx.cityAdcode}`],
      };
    },
  },
  get_city_data_quality: {
    description: "评估需求 POI 空间代表性、重复设施与数据可信度（不修改评分）",
    schema: z.object({ cityAdcode: z.string().optional() }),
    execute: async (ctx: ToolContext, args: { cityAdcode?: string }): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const [quality, duplicates] = await Promise.all([assessDataQuality(ctx.cityAdcode), detectDuplicateFacilities(ctx.cityAdcode)]);
      ctx.artifacts.quality = quality;
      ctx.artifacts.duplicates = duplicates;
      return {
        summary: `数据代表性 ${quality.level}（500m 格网占用 ${(quality.occupancy500m * 100).toFixed(1)}%，头部集中 ${(quality.topGridShare * 100).toFixed(0)}%）；近似重复 ${duplicates.nearCoordinatePairs} 对，同名异坐标 ${duplicates.sameNamePairs} 对`,
        data: { quality, duplicates },
        evidence: {
          kind: "data_quality",
          label: "数据质量与代表性",
          source: "computed",
          sourceId: ctx.cityAdcode,
          params: { demandCategories: DEMAND_CATEGORY_KEYS },
          summary: { ...quality, duplicates },
        },
        citations: [`DataQuality:${ctx.cityAdcode}`],
      };
    },
  },
  get_city_facilities: {
    description: "获取当前城市充电设施数量与样本（用于竞争与覆盖判断）",
    schema: z.object({ cityAdcode: z.string().optional(), limit: z.number().int().min(1).max(50).optional() }),
    execute: async (ctx: ToolContext, args: { cityAdcode?: string; limit?: number }): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const limit = args.limit ?? 10;
      const [count, bySource, sample] = await Promise.all([
        prisma.poi.count({ where: { cityKey: ctx.cityAdcode, category: "charging_station" } }),
        prisma.poi.groupBy({ by: ["source"], where: { cityKey: ctx.cityAdcode, category: "charging_station" }, _count: { _all: true } }),
        prisma.poi.findMany({
          where: { cityKey: ctx.cityAdcode, category: "charging_station" },
          select: { id: true, name: true, lng: true, lat: true, adcode: true },
          take: limit,
          orderBy: { collectedAt: "desc" },
        }),
      ]);
      return {
        summary: `当前城市有 ${count} 个充电站（样本 ${sample.length} 个）`,
        data: { count, bySource: Object.fromEntries(bySource.map((s) => [s.source, s._count._all])), sample },
        evidence: { kind: "facilities", label: "充电设施", source: "Poi", sourceId: ctx.cityAdcode, params: { limit } },
        citations: [`Poi:${ctx.cityAdcode}:charging_station`],
      };
    },
  },
  get_city_pois: {
    description: "按类别统计当前城市需求 POI（住宅/办公/商业/交通等）",
    schema: z.object({ cityAdcode: z.string().optional() }),
    execute: async (ctx: ToolContext, args: { cityAdcode?: string }): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const rows = await prisma.poi.groupBy({
        by: ["category"],
        where: { cityKey: ctx.cityAdcode, category: { in: [...DEMAND_CATEGORY_KEYS] } },
        _count: { _all: true },
      });
      const counts = Object.fromEntries(rows.map((r) => [r.category, r._count._all]));
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      return {
        summary: `需求 POI 共 ${total} 条，覆盖 ${Object.keys(counts).length} 个类别`,
        data: { total, counts },
        evidence: { kind: "pois", label: "需求 POI", source: "Poi", sourceId: ctx.cityAdcode, params: { categories: DEMAND_CATEGORY_KEYS } },
        citations: [`Poi:${ctx.cityAdcode}:demand`],
      };
    },
  },
  get_city_statistics: {
    description: "获取城市综合统计（设施/需求/候选/数据集）",
    schema: z.object({ cityAdcode: z.string().optional() }),
    execute: async (ctx: ToolContext, args: { cityAdcode?: string }): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const [facilities, candidates, dataset] = await Promise.all([
        prisma.poi.count({ where: { cityKey: ctx.cityAdcode, category: "charging_station" } }),
        prisma.candidate.count({ where: { cityKey: ctx.cityAdcode } }),
        getDataset(ctx.cityAdcode),
      ]);
      return {
        summary: `设施 ${facilities} / 候选 ${candidates} / 数据集完整度 ${((dataset?.completeness ?? 0) * 100).toFixed(0)}%`,
        data: { facilities, candidates, dataset },
        evidence: { kind: "statistics", label: "城市统计", source: "Poi/Candidate", sourceId: ctx.cityAdcode, params: {} },
        citations: [`CityStatistics:${ctx.cityAdcode}`],
      };
    },
  },
  analyze_coverage: {
    description: "调用 V2.4 多半径覆盖分析（服务半径取需求中的 radiusM 档）",
    schema: z.object({
      cityAdcode: z.string().optional(),
      radii: z.array(z.number().int().min(200).max(3000)).min(1).max(5).optional(),
      gridM: z.number().int().min(250).max(2000).optional(),
    }),
    execute: async (ctx: ToolContext, args: any): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const radii = args.radii ?? [...new Set([500, ctx.requirement.radiusM, 2000, 3000])].sort((a, b) => a - b);
      const p = await runSpatialAnalysis(ctx.cityAdcode, "coverage", { radii, gridM: args.gridM ?? ctx.requirement.gridM });
      ctx.artifacts.coverage = p;
      return {
        summary: `覆盖分析：${p.facilityCount} 站，${(radii as number[]).map((r: number) => `${r}m ${(100 * ((p.result as unknown as { radii: Array<{ radiusM: number; coverageRatio: number }> }).radii.find((x) => x.radiusM === r)?.coverageRatio ?? 0)).toFixed(0)}%`).join(" / ")}`,
        data: compactCoverage(p),
        evidence: {
          kind: "spatial_coverage",
          label: "多半径覆盖分析",
          source: "SpatialAnalysisResult",
          sourceId: p.id ?? null,
          algorithmVersion: p.algorithmVersion,
          params: p.params,
          summary: { facilityCount: p.facilityCount, grid: p.grid },
        },
        citations: p.id ? [`SpatialAnalysisResult:${p.id}`] : [],
      };
    },
  },
  analyze_density: {
    description: "调用 V2.4 POI 需求密度分析（按需求类别）",
    schema: z.object({
      cityAdcode: z.string().optional(),
      gridM: z.number().int().min(250).max(2000).optional(),
      categories: z.array(z.string()).optional(),
    }),
    execute: async (ctx: ToolContext, args: any): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const p = await runSpatialAnalysis(ctx.cityAdcode, "density", {
        gridM: args.gridM ?? ctx.requirement.gridM,
        categories: args.categories ?? ctx.requirement.categories,
      });
      ctx.artifacts.density = p;
      const d = compactDensity(p);
      return {
        summary: `密度分析：${d.demandPoiTotal} 条需求 POI（城市 POI 总数 ${p.poiTotal}），${d.hotspots.length} 个热点（Top1 指数 ${d.hotspots[0]?.demandIndex ?? 0}）`,
        data: d,
        evidence: {
          kind: "spatial_density",
          label: "需求密度分析",
          source: "SpatialAnalysisResult",
          sourceId: p.id ?? null,
          algorithmVersion: p.algorithmVersion,
          params: p.params,
          summary: { demandPoiTotal: d.demandPoiTotal, hotspots: d.hotspots.length },
        },
        citations: p.id ? [`SpatialAnalysisResult:${p.id}`] : [],
      };
    },
  },
  analyze_competition: {
    description: "调用 V2.4 竞争设施分析（目标点为城市中心或需求中心）",
    schema: z.object({
      cityAdcode: z.string().optional(),
      radii: z.array(z.number().int().min(200).max(3000)).max(5).optional(),
      lng: z.number().min(-180).max(180).optional(),
      lat: z.number().min(-90).max(90).optional(),
    }),
    execute: async (ctx: ToolContext, args: any): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const p = await runSpatialAnalysis(ctx.cityAdcode, "competition", {
        radii: args.radii ?? [500, 1000, 2000],
        target: args.lng !== undefined && args.lat !== undefined ? { lng: args.lng, lat: args.lat } : undefined,
        gridM: ctx.requirement.gridM,
      });
      ctx.artifacts.competition = p;
      const c = compactCompetition(p);
      return {
        summary: `竞争分析：${c.radii.map((r) => `${r.radiusM}m ${r.facilityCount} 站`).join(" / ")}；重叠比例 ${(c.overlapRatio * 100).toFixed(0)}%`,
        data: c,
        evidence: {
          kind: "spatial_competition",
          label: "竞争设施分析",
          source: "SpatialAnalysisResult",
          sourceId: p.id ?? null,
          algorithmVersion: p.algorithmVersion,
          params: p.params,
          summary: { overlapRatio: c.overlapRatio },
        },
        citations: p.id ? [`SpatialAnalysisResult:${p.id}`] : [],
      };
    },
  },
  analyze_blindspots: {
    description: "调用 V2.4 服务盲区分析（保留数据不足状态）",
    schema: z.object({
      cityAdcode: z.string().optional(),
      radiusM: z.number().int().min(200).max(3000).optional(),
      gridM: z.number().int().min(250).max(2000).optional(),
    }),
    execute: async (ctx: ToolContext, args: any): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const p = await runSpatialAnalysis(ctx.cityAdcode, "blindspots", {
        radiusM: args.radiusM ?? ctx.requirement.radiusM,
        gridM: args.gridM ?? ctx.requirement.gridM,
      });
      ctx.artifacts.blindspots = p;
      const b = compactBlindspots(p);
      return {
        summary: `盲区：${b.summary.blind} 个，高 ${b.summary.high} / 中 ${b.summary.medium} / 低 ${b.summary.low} / 数据不足 ${b.summary.insufficient}`,
        data: b,
        evidence: {
          kind: "spatial_blindspots",
          label: "服务盲区分析",
          source: "SpatialAnalysisResult",
          sourceId: p.id ?? null,
          algorithmVersion: p.algorithmVersion,
          params: p.params,
          summary: b.summary,
        },
        citations: p.id ? [`SpatialAnalysisResult:${p.id}`] : [],
      };
    },
  },
  analyze_opportunities: {
    description: "调用 V2.4 投资机会评分（不得改写为收益预测）",
    schema: z.object({
      cityAdcode: z.string().optional(),
      radiusM: z.number().int().min(200).max(3000).optional(),
      gridM: z.number().int().min(250).max(2000).optional(),
    }),
    execute: async (ctx: ToolContext, args: any): Promise<ToolExecutionResult> => {
      assertCity(ctx, args.cityAdcode);
      const p = await runSpatialAnalysis(ctx.cityAdcode, "opportunity", {
        radiusM: args.radiusM ?? ctx.requirement.radiusM,
        gridM: args.gridM ?? ctx.requirement.gridM,
        categories: ctx.requirement.categories,
      });
      ctx.artifacts.opportunity = p;
      const o = compactOpportunity(p);
      return {
        summary: `机会分析：${o.areas.length} 个可评估区域（Top1 ${o.areas[0]?.grade ?? "-"} ${o.areas[0]?.score ?? 0}），数据完整度 ${(p.dataCompleteness * 100).toFixed(0)}%`,
        data: o,
        evidence: {
          kind: "spatial_opportunity",
          label: "投资机会评分",
          source: "SpatialAnalysisResult",
          sourceId: p.id ?? null,
          algorithmVersion: p.algorithmVersion,
          params: p.params,
          summary: { areas: o.areas.length, notEvaluable: o.notEvaluableCount },
        },
        citations: p.id ? [`SpatialAnalysisResult:${p.id}`] : [],
      };
    },
  },
  search_candidate_areas: {
    description: "从机会区域中按需求约束筛选候选（不满足数量时如实返回更少）",
    schema: z.object({
      count: z.number().int().min(1).max(10).optional(),
      minScore: z.number().min(0).max(100).optional(),
    }),
    execute: async (ctx: ToolContext, args: any): Promise<ToolExecutionResult> => {
      const opp = ctx.artifacts.opportunity;
      if (!opp) throw Errors.invalid("缺少机会分析结果，无法筛选候选区域");
      const r = opp.result as {
        areas: Array<{
          centerLng: number; centerLat: number; cellM: number; score: number; grade: string; confidence: string;
          metrics: { demandScore: number; supplyGapScore: number; competitionScore: number; nearestFacilityM: number | null; facilityWithinRadius: number };
          reasons: string[]; risks: string[];
        }>;
      };
      const count = args.count ?? ctx.requirement.targetCount ?? 3;
      const minScore = args.minScore ?? 0;
      const districts = await cityDistricts(ctx.cityAdcode);
      const coverage = ctx.artifacts.coverage?.result as { radii?: Array<{ radiusM: number; coverageRatio: number }> } | undefined;
      const cityCoverage = coverage?.radii?.find((x) => x.radiusM === 1000)?.coverageRatio ?? null;

      const picked: Array<{ area: (typeof r.areas)[number]; district: ReturnType<typeof districtFor> }> = [];
      const minDist = 1500;
      for (const area of r.areas) {
        if (picked.length >= count) break;
        if (area.score < minScore) continue;
        if (picked.some((p) => haversineM({ lng: area.centerLng, lat: area.centerLat }, { lng: p.area.centerLng, lat: p.area.centerLat }) < minDist)) continue;
        const d = districtFor(ctx, districts, area.centerLng, area.centerLat);
        if (ctx.requirement.districts.length > 0 && (!d || !ctx.requirement.districts.includes(d.name))) continue;
        picked.push({ area, district: d });
      }

      const quality = ctx.artifacts.quality;
      // 数据代表性不足时强制降低候选置信度（不允许用高置信度包装偏置数据）
      const downgradeConfidence = (c: "high" | "medium" | "low"): "high" | "medium" | "low" => {
        if (!quality) return c;
        if (quality.level === "low") return "low";
        if (quality.level === "medium" && c === "high") return "medium";
        return c;
      };
      const candidates: CandidateDraft[] = picked.map(({ area, district }, i) => {
        const strengths: string[] = [];
        const risks: string[] = [];
        if (area.metrics.demandScore >= 70) strengths.push("需求代理指数高（类别加权 POI 密度）");
        if (area.metrics.supplyGapScore >= 60) strengths.push("服务缺口较大（最近站较远）");
        if (area.metrics.competitionScore >= 60) strengths.push("周边竞争压力较低");
        if (area.metrics.nearestFacilityM !== null && area.metrics.nearestFacilityM < 300) {
          risks.push(`最近充电站仅 ${Math.round(area.metrics.nearestFacilityM)}m，增量空间可能有限`);
        }
        if (area.metrics.facilityWithinRadius >= 8) risks.push(`服务半径内已有 ${area.metrics.facilityWithinRadius} 个充电站，竞争激烈`);
        if (area.grade === "C" || area.score < 50) risks.push("空间机会评分偏低（C 级）");
        if (quality && quality.level !== "high") risks.push(`数据代表性为 ${quality.level}：需求 POI 存在空间偏置，结论需降级`);
        risks.push("机会评分只反映空间代理指标，不代表投资收益或回本周期");
        const investigations = [
          "实地核验车位产权/租期、电容与消防条件",
          "获取目标区域车流、充电订单与周边场站利用率",
          "与物业/业主确认进场与分成方案",
          "核实区域控规与充电设施规划",
        ];
        return {
          rank: i + 1,
          name: `${district?.name ?? ctx.cityName}机会区 #${i + 1}`,
          districtName: district?.name ?? null,
          districtBasis: district?.basis ?? null,
          centerLng: area.centerLng,
          centerLat: area.centerLat,
          cellM: area.cellM,
          score: Number(area.score.toFixed(1)),
          grade: area.grade,
          confidence: downgradeConfidence(area.confidence as "high" | "medium" | "low"),
          metrics: {
            demandScore: Math.round(area.metrics.demandScore),
            supplyGapScore: Math.round(area.metrics.supplyGapScore),
            competitionScore: Math.round(area.metrics.competitionScore),
            nearestFacilityM: area.metrics.nearestFacilityM === null ? null : Math.round(area.metrics.nearestFacilityM),
            facilityWithinRadius: area.metrics.facilityWithinRadius,
          },
          coverage: { cityRadiusCoverage1000m: cityCoverage },
          competition: {
            facilityWithinRadius: area.metrics.facilityWithinRadius,
            nearestFacilityM: area.metrics.nearestFacilityM === null ? null : Math.round(area.metrics.nearestFacilityM),
          },
          strengths,
          risks,
          investigations,
        };
      });

      ctx.artifacts.candidates = candidates;
      return {
        summary:
          candidates.length > 0
            ? `筛选出 ${candidates.length} 个候选区域` + (candidates.length < count ? `（不足目标 ${count} 个：符合条件的机会区域有限，未凑数）` : "")
            : "没有满足约束的候选区域（不生成虚假候选）",
        data: { requested: count, returned: candidates.length, candidates },
        evidence: {
          kind: "candidates",
          label: "候选区域筛选",
          source: "OpportunityResult",
          sourceId: ctx.artifacts.opportunity?.id ?? null,
          algorithmVersion: ctx.artifacts.opportunity?.algorithmVersion,
          params: { count, minScore, districts: ctx.requirement.districts },
          summary: { returned: candidates.length },
        },
        citations: ctx.artifacts.opportunity?.id ? [`SpatialAnalysisResult:${ctx.artifacts.opportunity.id}`] : [],
      };
    },
  },
  compare_candidate_areas: {
    description: "对候选区域做横向比较并给出推荐（不含收益预测）",
    schema: z.object({}),
    execute: async (ctx: ToolContext): Promise<ToolExecutionResult> => {
      const candidates = ctx.artifacts.candidates ?? [];
      if (candidates.length === 0) throw Errors.invalid("没有候选区域可比较");
      const headers = ["候选", "区域", "机会分", "等级", "需求分", "缺口分", "竞争分", "最近站(m)", "半径内站数", "置信度"];
      const rows = candidates.map((c) => [
        `#${c.rank}`,
        c.name,
        String(c.score),
        c.grade,
        String(c.metrics.demandScore ?? "-"),
        String(c.metrics.supplyGapScore ?? "-"),
        String(c.metrics.competitionScore ?? "-"),
        String(c.metrics.nearestFacilityM ?? "-"),
        String(c.metrics.facilityWithinRadius ?? "-"),
        c.confidence,
      ]);
      const best = [...candidates].sort((a, b) => b.score - a.score)[0]!;
      const rationale =
        `推荐优先考察 #${best.rank} ${best.name}：机会分 ${best.score}（${best.grade} 级），` +
        `需求 ${best.metrics.demandScore}、缺口 ${best.metrics.supplyGapScore}、竞争 ${best.metrics.competitionScore}；` +
        `该结论仅基于空间代理指标，需完成实地与经营数据核验后才能做投资决策。`;
      return {
        summary: rationale,
        data: { headers, rows, recommendedRank: best.rank, rationale },
        evidence: {
          kind: "comparison",
          label: "候选区域比较",
          source: "AgentCandidate",
          sourceId: ctx.artifacts.opportunity?.id ?? null,
          params: { count: candidates.length },
          summary: { recommended: best.rank },
        },
        citations: [],
      };
    },
  },
  get_candidate_details: {
    description: "获取已筛选候选区域的详细指标与风险",
    schema: z.object({}),
    execute: async (ctx: ToolContext): Promise<ToolExecutionResult> => {
      const candidates = ctx.artifacts.candidates ?? [];
      return {
        summary: `候选区域 ${candidates.length} 个`,
        data: candidates,
        evidence: { kind: "candidate_details", label: "候选详情", source: "AgentCandidate", sourceId: null, params: {} },
        citations: [],
      };
    },
  },
  get_candidate_risks: {
    description: "汇总候选区域风险与待调查事项",
    schema: z.object({}),
    execute: async (ctx: ToolContext): Promise<ToolExecutionResult> => {
      const candidates = ctx.artifacts.candidates ?? [];
      return {
        summary: candidates.map((c) => `#${c.rank} ${c.risks.length} 条风险`).join("；"),
        data: candidates.map((c) => ({ rank: c.rank, name: c.name, risks: c.risks, investigations: c.investigations })),
        evidence: { kind: "candidate_risks", label: "候选风险", source: "AgentCandidate", sourceId: null, params: {} },
        citations: [],
      };
    },
  },
} as const;

export type ToolName = keyof typeof TOOL_DEFS;

export async function runTool(name: ToolName, rawArgs: unknown, ctx: ToolContext): Promise<ToolExecutionResult> {
  const def = TOOL_DEFS[name];
  if (!def) throw Errors.invalid(`未知工具：${name}`);
  const parsed = def.schema.parse(rawArgs ?? {});
  return (def.execute as (c: ToolContext, a: unknown) => Promise<ToolExecutionResult>)(ctx, parsed);
}

/** 供前端/文档展示的工具清单（不含执行函数）。 */
export function listToolCatalog() {
  return Object.entries(TOOL_DEFS).map(([name, def]) => ({ name, description: def.description }));
}
