import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { searchText, parseLocation, aroundByCategory, driving } from "@/services/amap-poi";
import { nearbyAnalysis, chargingDistribution, competitionDistance, coverageAnalysis } from "@/services/spatial-analysis";
import { categoryByCode, CATEGORY_MAP } from "@/config/poi-categories";
import { haversineM } from "@/services/scoring";
import {
  buildMetricsSnapshot, evaluateCandidate, normalizeWeights,
  DEFAULT_WEIGHTS, MODEL_VERSION, type Weights, type MetricsSnapshot,
} from "@/services/decision-engine";
import { randomUUID } from "node:crypto";
import { logger } from "@/lib/logger";
import { buildReportContent } from "@/services/report";
import { cityFromCoords } from "@/lib/city";

/**
 * Agent 工具注册表：8 个工具全部为真实实现，直接复用服务层与确定性引擎。
 * 每次执行写 AgentToolCall（入参/结果摘要/状态/耗时），绝不生成虚假调用记录。
 * 工具返回 { summary, data, evidence, sources, isSimulated }；失败抛错由编排器如实上报。
 */

export interface ToolResult {
  summary: string;
  data: unknown;
  evidence: string[];
  sources: string[];
  isSimulated: boolean;
}

export interface ToolDef {
  name: string;
  label: string;
  description: string;
  schema: z.ZodTypeAny;
  execute: (args: never, ctx?: ToolContext) => Promise<ToolResult>;
}

export interface ToolContext {
  ownerKey: string | null;
  sessionId?: string;
}

const locSchema = z.string().regex(/^\d+(\.\d+)?,\d+(\.\d+)?$/);

// ===== 1. 地点搜索 =====
const placeSearch = {
  name: "place_search",
  label: "地点搜索",
  description: "按关键词+城市检索高德 POI（服务端 Web 服务，Key 不下发）。用于定位区域锚点。",
  schema: z.object({ keywords: z.string().min(1).max(80), city: z.string().min(1).max(30) }),
  execute: async (args: { keywords: string; city: string }): Promise<ToolResult> => {
    const pois = await searchText(args.keywords, args.city);
    const items = pois.map((p) => {
      const loc = parseLocation(p.location);
      const cat = p.typecode ? categoryByCode(p.typecode) : undefined;
      return { id: p.id, name: p.name, lng: loc?.lng ?? null, lat: loc?.lat ?? null, categoryKey: cat?.key ?? "searched", adcode: p.adcode ?? null };
    });
    return {
      summary: `检索「${args.keywords}」（${args.city}）返回 ${items.length} 条真实 POI`,
      data: { count: items.length, pois: items },
      evidence: items.slice(0, 5).map((p) => `${p.name}（${p.categoryKey}）`),
      sources: ["amap_webservice:place/text"],
      isSimulated: false,
    };
  },
};

// ===== 2. POI 周边搜索 =====
const nearbySearch = {
  name: "nearby_search",
  label: "周边POI搜索",
  description: "候选/选点周边七类设施检索与多半径统计。有 Web 服务 Key 走实时；无 Key 降级库内真实样本并标注。",
  schema: z.object({ lng: z.number(), lat: z.number(), radii: z.array(z.number().int().min(100).max(5000)).min(1).max(3).default([500, 1000, 2000]) }),
  execute: async (args: { lng: number; lat: number; radii: number[] }): Promise<ToolResult> => {
    const r = await nearbyAnalysis({ lng: args.lng, lat: args.lat }, args.radii);
    const mode = (r as { sourceMode?: string }).sourceMode ?? "amap_webservice";
    return {
      summary: `周边七类统计完成（${mode === "amap_webservice" ? "实时取数" : "库内样本降级口径"}，最大半径 ${r.maxRadiusM}m）`,
      data: r,
      evidence: r.byCategory.filter((c) => c.pois.length > 0).map((c) => `${c.label}：${c.rings.map((x) => `${x.radiusM}m内${x.records}条`).join("，")}`),
      sources: mode === "amap_webservice" ? ["amap_webservice:place/around"] : ["db_sample:stage0_verified"],
      isSimulated: false,
    };
  },
};

// ===== 3. 充电站查询 =====
const chargingQuery = {
  name: "charging_query",
  label: "充电站查询",
  description: "查询指定位置周边现有充电站（竞争设施）。实时失败降级库内样本并标注，绝不编造运营数据。",
  schema: z.object({ lng: z.number(), lat: z.number(), radiusM: z.number().int().min(100).max(5000).default(2000), cityKey: z.string().max(40).optional() }),
  execute: async (args: { lng: number; lat: number; radiusM: number; cityKey?: string }): Promise<ToolResult> => {
    const scopeCity = args.cityKey ?? (await cityFromCoords(args.lng, args.lat));
    let stations: Array<{ id: string; name: string; lng: number; lat: number; distanceM: number }>;
    let source: string;
    try {
      const { pois } = await aroundByCategory({ location: `${args.lng},${args.lat}`, radiusM: args.radiusM, codes: ["011100", "011102", "011103"] });
      stations = pois.map((p) => {
        const loc = parseLocation(p.location)!;
        return { id: p.id, name: p.name, lng: loc.lng, lat: loc.lat, distanceM: Math.round(haversineM(args.lng, args.lat, loc.lng, loc.lat)) };
      });
      source = "amap_webservice:place/around";
    } catch (e) {
      if (!(e instanceof Error && e.message.includes("未配置"))) throw e;
      const db = await prisma.poi.findMany({ where: { category: "charging_station", cityKey: scopeCity } });
      stations = db
        .map((p) => ({ id: p.id, name: p.name, lng: p.lng, lat: p.lat, distanceM: Math.round(haversineM(args.lng, args.lat, p.lng, p.lat)) }))
        .filter((p) => p.distanceM <= args.radiusM);
      source = "db_sample:stage0_verified";
    }
    stations.sort((a, b) => a.distanceM - b.distanceM);
    return {
      summary: `${args.radiusM}m 内充电站 ${stations.length} 站（${source.startsWith("amap") ? "实时" : "库内样本降级"}）；仅点位与距离，无枪数/价格/利用率数据`,
      data: { count: stations.length, stations, nearestM: stations[0]?.distanceM ?? null },
      evidence: stations.slice(0, 5).map((s) => `${s.name} ${s.distanceM}m`),
      sources: [source],
      isSimulated: false,
    };
  },
};

// ===== 4. 道路路径规划 =====
const routePlan = {
  name: "route_plan",
  label: "道路路径规划",
  description: "驾车路径（速度优先）。需 Web 服务 Key；未配置如实报错，不以直线距离冒充。",
  schema: z.object({ origin: locSchema, destination: locSchema }),
  execute: async (args: { origin: string; destination: string }): Promise<ToolResult> => {
    const { driving } = await import("@/services/amap-poi");
    const route = await driving(args.origin, args.destination);
    if (!route) throw new Error("路径规划返回空结果");
    return {
      summary: `驾车 ${route.distanceM}m / 约 ${Math.round(route.durationS / 60)} 分钟（速度优先，当前路况）`,
      data: route,
      evidence: [`驾车距离 ${route.distanceM}m`, `预计时长 ${route.durationS}s`],
      sources: ["amap_webservice:direction/driving"],
      isSimulated: false,
    };
  },
};

// ===== 5. 区域空间统计 =====
const areaStats = {
  name: "area_stats",
  label: "区域空间统计",
  description: "500m 网格覆盖分析：格网中心到最近充电站样本距离，≤800m 记覆盖（样本口径下限）。",
  schema: z.object({ centerLng: z.number(), centerLat: z.number(), spanM: z.number().int().min(1000).max(6000).default(3000), cellM: z.number().int().min(250).max(1000).default(500), cityKey: z.string().max(40).optional() }),
  execute: async (args: { centerLng: number; centerLat: number; spanM: number; cellM: number; cityKey?: string }): Promise<ToolResult> => {
    const scopeCity = args.cityKey ?? (await cityFromCoords(args.centerLng, args.centerLat));
    if (!scopeCity) throw new Error("无法确定城市归属：坐标不在任何已注册城市范围内");
    const cov = await coverageAnalysis({
      centerLng: args.centerLng,
      centerLat: args.centerLat,
      spanM: args.spanM,
      cellM: args.cellM,
      cityKey: scopeCity,
    });
    const uncovered = cov.cells.filter((c) => !c.covered).sort((a, b) => b.nearestM - a.nearestM);
    return {
      summary: `${cov.grid.n}×${cov.grid.n} 网格：覆盖 ${cov.coveredCount}/${cov.totalCount}（样本口径下限）；最大缺口格网距站 ${uncovered[0]?.nearestM ?? 0}m`,
      data: { grid: cov.grid, coveredCount: cov.coveredCount, totalCount: cov.totalCount, topGapCells: uncovered.slice(0, 6), meta: cov.meta },
      evidence: [`覆盖率 ${Math.round((cov.coveredCount / cov.totalCount) * 100)}%（样本下限）`, ...uncovered.slice(0, 3).map((c) => `缺口格网距最近站 ${c.nearestM}m`)],
      sources: ["db_poi_sample:coverage_grid"],
      isSimulated: false,
    };
  },
};

// ===== 6. 候选位置评分 =====
const candidateScore = {
  name: "candidate_score",
  label: "候选位置评分",
  description:
    "six_dim_v2 确定性六维评分：取数→指标快照→维度计算→加权归一→排名。缺失不默认满分。" +
    "传入 anchors（需求锚点）时，对每个候选实测多锚点驾车可达性并真实参与评分。",
  schema: z.object({
    candidateIds: z.array(z.string().min(1)).min(1).max(6),
    weights: z.record(z.string(), z.number().min(0).max(1)).optional(),
    refreshMetrics: z.boolean().default(true),
    /** 需求锚点（住宅/商圈/写字楼/枢纽的真实点位），用于驾车可达性实测 */
    anchors: z
      .array(z.object({ name: z.string().min(1).max(80), lng: z.number(), lat: z.number() }))
      .max(3)
      .optional(),
  }),
  execute: async (args: {
    candidateIds: string[];
    weights?: Record<string, number>;
    refreshMetrics: boolean;
    anchors?: Array<{ name: string; lng: number; lat: number }>;
  }): Promise<ToolResult> => {
    const weights: Weights = normalizeWeights(args.weights as Partial<Weights> | undefined);
    const batchId = randomUUID();
    const rows = [];
    const accessNotes: string[] = [];

    for (const cid of args.candidateIds) {
      const candidate = await prisma.candidate.findUnique({ where: { id: cid }, include: { feasibility: true, metricsSnapshot: true } });
      if (!candidate) throw new Error(`候选 ${cid} 不存在`);
      // V2.2 隔离：库内充电站只取该候选所在城市
      const dbCharging = await prisma.poi.findMany({
        where: { category: "charging_station", cityKey: candidate.cityKey },
      });
      let snapshot: MetricsSnapshot | null = candidate.metricsSnapshot ? (candidate.metricsSnapshot.metrics as unknown as MetricsSnapshot) : null;
      if (args.refreshMetrics || !snapshot) {
        const nearby = await nearbyAnalysis({ lng: candidate.lng, lat: candidate.lat }, [500, 1000, 2000]);
        snapshot = buildMetricsSnapshot(nearby, dbCharging);
      }

      // 可达性：候选位置 × 需求锚点（方向必须正确：从需求点出发到拟建站）
      let access: Array<{ anchorName: string; drivingDistanceM: number; drivingDurationS: number }> | null = null;
      if (args.anchors && args.anchors.length > 0) {
        const acc: Array<{ anchorName: string; drivingDistanceM: number; drivingDurationS: number }> = [];
        for (const a of args.anchors) {
          const straight = Math.round(haversineM(a.lng, a.lat, candidate.lng, candidate.lat));
          if (straight < 30) {
            accessNotes.push(`${a.name} 距候选仅 ${straight}m，起终点过近，跳过路径规划以免失真`);
            continue;
          }
          try {
            const route = await driving(`${a.lng},${a.lat}`, `${candidate.lng},${candidate.lat}`);
            if (route) {
              acc.push({ anchorName: a.name, drivingDistanceM: route.distanceM, drivingDurationS: route.durationS });
            } else {
              accessNotes.push(`${a.name} 路径规划无结果`);
            }
          } catch (e) {
            accessNotes.push(`${a.name} 路径失败：${e instanceof Error ? e.message : "未知原因"}`);
          }
        }
        access = acc.length > 0 ? acc : null;
      }

      const out = evaluateCandidate(
        {
          candidateId: cid, metrics: snapshot, access,
          feasibility: candidate.feasibility
            ? { powerCapacityOk: candidate.feasibility.powerCapacityOk, landLeaseYears: candidate.feasibility.landLeaseYears, fireCompliant: candidate.feasibility.fireCompliant }
            : null,
        },
        weights,
      );
      const dims = out.dimensions;

      // 指标快照落库：完整度来自"实际采集项/应有项"（与权重无关）
      if (snapshot) {
        await prisma.candidateMetrics.upsert({
          where: { candidateId: cid },
          update: {
            metrics: snapshot as object,
            dataSources: snapshot.sources,
            missing: out.dataCompleteness.missing as object,
            completeness: out.dataCompleteness.ratio,
            computedAt: new Date(),
          },
          create: {
            candidateId: cid,
            metrics: snapshot as object,
            dataSources: snapshot.sources,
            missing: out.dataCompleteness.missing as object,
            completeness: out.dataCompleteness.ratio,
          },
        });
      }
      const score = await prisma.decisionScore.create({
        data: { candidateId: cid, model: MODEL_VERSION, weights: weights as object, dimensions: dims as object, total: out.total, evaluableWeight: out.evaluableWeight, batchId },
      });
      rows.push({
        candidateId: cid,
        name: candidate.name,
        total: out.total,
        evaluableWeight: out.evaluableWeight,
        dataCompleteness: out.dataCompleteness.ratio,
        dataStatus: out.dataCompleteness.status,
        confidence: out.confidence,
        dimensions: dims,
        scoreId: score.id,
      });
    }
    // 数据严重不足的候选不参与正式排名（仅展示参考分）
    const rankable = rows.filter((r) => r.dataStatus !== "insufficient" && r.evaluableWeight > 0).sort((a, b) => b.total - a.total);
    const unranked = rows.filter((r) => !(r.dataStatus !== "insufficient" && r.evaluableWeight > 0));
    for (let i = 0; i < rankable.length; i++) {
      await prisma.decisionScore.update({ where: { id: rankable[i]!.scoreId }, data: { rank: i + 1 } });
    }
    for (const r of unranked) {
      await prisma.decisionScore.update({ where: { id: r.scoreId }, data: { rank: null } });
    }
    const ranked = [
      ...rankable.map((r, i) => ({ ...r, rank: i + 1 })),
      ...unranked.map((r) => ({ ...r, rank: null })),
    ];
    const accessMeasured = ranked.filter((r) => r.dimensions.some((d) => d.key === "accessibility" && d.evaluable)).length;

    return {
      summary:
        `${ranked.length} 个候选评分完成（${MODEL_VERSION} 确定性计算；` +
        `可达性实测成功 ${accessMeasured}/${ranked.length} 个候选` +
        `${args.anchors ? `，需求锚点 ${args.anchors.length} 个` : "，未提供需求锚点"}）`,
      data: { batchId, weights, modelVersion: MODEL_VERSION, ranking: ranked, accessNotes },
      evidence: [
        ...ranked.map(
          (r) =>
            `${r.name}：${r.total} 分（数据完整度 ${Math.round(r.dataCompleteness * 100)}%，可信度 ${r.confidence}${
              r.rank === null ? "，数据严重不足·不参与排名" : ""
            }）`,
        ),
        ...accessNotes.slice(0, 3),
      ],
      sources: [`decision_engine:${MODEL_VERSION}`, "candidate_metrics_snapshot", ...(args.anchors ? ["amap_webservice:direction/driving"] : [])],
      isSimulated: false,
    };
  },
};

// ===== 7. 多方案比较 =====
const compareCandidates = {
  name: "compare_candidates",
  label: "多方案比较",
  description: "对比 2~4 个候选：评分/设施/竞争/完整度/优势/风险（规则推导，非 AI 生成）。",
  schema: z.object({ candidateIds: z.array(z.string().min(1)).min(2).max(4) }),
  execute: async (args: { candidateIds: string[] }): Promise<ToolResult> => {
    const columns = [];
    for (const cid of args.candidateIds) {
      const candidate = await prisma.candidate.findUnique({
        where: { id: cid },
        include: { metricsSnapshot: true, decisionScores: { orderBy: { createdAt: "desc" }, take: 1 } },
      });
      if (!candidate) throw new Error(`候选 ${cid} 不存在`);
      const latest = candidate.decisionScores[0] ?? null;
      const dims = latest ? (latest.dimensions as unknown as Array<{ key: string; label: string; normalized: number | null; evaluable: boolean; evidence: string; missingReason?: string }>) : [];
      const comp = await competitionDistance(cid);
      const advantages: string[] = [];
      const risks: string[] = [];
      for (const d of dims) {
        if (d.evaluable && d.normalized !== null) {
          if (d.normalized >= 70) advantages.push(`${d.label} ${d.normalized} 分`);
          if (d.normalized <= 30) risks.push(`${d.label}仅 ${d.normalized} 分`);
        } else risks.push(`${d.label}不可评估：${d.missingReason ?? "数据缺失"}`);
      }
      if (comp.within500 >= 3) risks.push(`500m 内 ${comp.within500} 站样本，直接竞争激烈`);
      columns.push({
        candidateId: cid, name: candidate.name, total: latest?.total ?? null,
        completeness: latest?.evaluableWeight ?? 0,
        competition: { nearestM: comp.nearestM, within500: comp.within500 },
        facilities1km: candidate.metricsSnapshot ? (candidate.metricsSnapshot.metrics as unknown as MetricsSnapshot).rings1km : null,
        advantages, risks,
      });
    }
    return {
      summary: `${columns.length} 方案对比完成（数据来自最近评分与快照）`,
      data: { columns },
      evidence: columns.map((c) => `${c.name}：${c.total ?? "未评分"} 分，优势 ${c.advantages.length} 项 / 风险 ${c.risks.length} 项`),
      sources: ["decision_score_records", "candidate_metrics_snapshot"],
      isSimulated: false,
    };
  },
};

// ===== 8. 决策报告生成 =====
const reportGenerate = {
  name: "report_generate",
  label: "决策报告生成",
  description: "由库内真实评分与证据链生成结构化决策报告并落库（正文不含 AI 生成内容）。",
  schema: z.object({ title: z.string().min(1).max(120), candidateId: z.string().optional(), cityKey: z.string().max(40).optional() }),
  execute: async (args: { title: string; candidateId?: string; cityKey?: string }, ctx?: ToolContext): Promise<ToolResult> => {
    // 城市必须来自候选点或显式入参：不允许在缺省时默认归入深圳（会把别城报告标成深圳）
    let cityKey = args.cityKey;
    if (!cityKey && args.candidateId) {
      const c = await prisma.candidate.findUnique({ where: { id: args.candidateId }, select: { cityKey: true } });
      if (c) cityKey = c.cityKey;
    }
    if (!cityKey) throw new Error("生成决策报告需要 cityKey 或 candidateId（禁止默认归入某个城市）");
    const content = await buildReportContent({
      title: args.title,
      candidateId: args.candidateId,
      cityKey,
    });
    const report = await prisma.report.create({
      data: {
        title: args.title,
        candidateId: args.candidateId ?? null,
        cityKey,
        ownerKey: ctx?.ownerKey ?? null,
        content: JSON.parse(JSON.stringify(content)) as object,
      },
    });
    const evidenceCount = content.evidence?.nodes.length ?? 0;
    return {
      summary: `报告「${args.title}」已生成落库（id ${report.id}，${content.sections.length} 个章节，证据节点 ${evidenceCount} 个）`,
      data: { reportId: report.id, title: report.title, sections: content.sections },
      evidence: [
        `章节全部由库内记录拼装：${content.dataSources.join("、")}`,
        `缺失数据 ${content.missing.length} 项已显式列出`,
      ],
      sources: ["db_reports", ...content.dataSources],
      isSimulated: false,
    };
  },
};

export const AGENT_TOOLS: ToolDef[] = [
  placeSearch, nearbySearch, chargingQuery, routePlan, areaStats, candidateScore, compareCandidates, reportGenerate,
] as unknown as ToolDef[];

export const TOOL_MAP = new Map(AGENT_TOOLS.map((t) => [t.name, t]));

/** 执行工具并落库调用记录（成功与失败都记录）。 */
export async function executeTool(name: string, rawArgs: unknown, sessionId?: string, ownerKey: string | null = null): Promise<{ result: ToolResult | null; error: string | null; callId: string; durationMs: number }> {
  const tool = TOOL_MAP.get(name);
  const t0 = Date.now();
  if (!tool) {
    const call = await prisma.agentToolCall.create({
      data: { sessionId: sessionId ?? null, tool: name, args: (rawArgs ?? {}) as object, status: "error", resultSummary: `未知工具 ${name}`, evidence: [], sources: [], durationMs: 0 },
    });
    return { result: null, error: `未知工具 ${name}`, callId: call.id, durationMs: 0 };
  }
  try {
    const args = tool.schema.parse(rawArgs);
    const result = await (tool.execute as (a: unknown, ctx?: ToolContext) => Promise<ToolResult>)(args, { ownerKey, sessionId });
    const durationMs = Date.now() - t0;
    const call = await prisma.agentToolCall.create({
      data: { sessionId: sessionId ?? null, tool: name, args: args as object, status: "ok", resultSummary: result.summary, evidence: result.evidence, sources: result.sources, isSimulated: result.isSimulated, durationMs },
    });
    return { result, error: null, callId: call.id, durationMs };
  } catch (e) {
    const durationMs = Date.now() - t0;
    const msg = e instanceof z.ZodError ? `入参不合法：${e.issues.map((i) => i.message).join(";")}` : e instanceof Error ? e.message : "工具执行失败";
    logger.warn("agent_tool_error", { tool: name, msg });
    const call = await prisma.agentToolCall.create({
      data: { sessionId: sessionId ?? null, tool: name, args: (rawArgs ?? {}) as object, status: "error", resultSummary: msg, evidence: [], sources: [], isSimulated: false, durationMs },
    });
    return { result: null, error: msg, callId: call.id, durationMs };
  }
}

export { CATEGORY_MAP };
