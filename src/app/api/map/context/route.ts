import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { prisma } from "@/lib/prisma";
import { bboxOf, isValidLngLat, metersToDegrees } from "@/lib/spatial-engine/geo";
import type {
  EvidenceSpatialRef,
  SpatialAnalysisArea,
  SpatialAnalysisBundle,
  SpatialBlindspotAnalysis,
  SpatialBlindspotCell,
  SpatialCandidateDto,
  SpatialCompetitionAnalysis,
  SpatialContextDto,
  SpatialCoverageAnalysis,
  SpatialDensityAnalysis,
  SpatialDensityHotspot,
  SpatialEvidenceAdjustmentLink,
  SpatialEvidenceDto,
  SpatialEvidenceHypothesisLink,
  SpatialMapPoint,
  SpatialOpportunityAnalysis,
  SpatialQualityInfo,
} from "@/lib/ai-agent/spatial-context";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringArray(value: unknown): string[] {
  return asArray(value).filter((x): x is string => typeof x === "string");
}

function numberRecord(value: unknown): Record<string, number> | null {
  const obj = asRecord(value);
  if (!obj) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    const n = asNumber(v);
    if (n != null) out[k] = n;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 只保留可读摘要，避免把 180KB 的原始分析 JSON 传给浏览器。 */
function compact(value: unknown, depth = 0): unknown {
  if (value == null) return value;
  if (typeof value === "string") return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 5).map((item) => compact(item, depth + 1));
  }
  if (typeof value === "object") {
    if (depth >= 2) return "…";
    const obj = value as JsonRecord;
    const out: JsonRecord = {};
    for (const [k, v] of Object.entries(obj).slice(0, 30)) out[k] = compact(v, depth + 1);
    return out;
  }
  return null;
}

function resultInner(value: unknown): JsonRecord | null {
  const root = asRecord(value);
  if (!root) return null;
  return asRecord(root.result) ?? root;
}

function resultMeta(inner: JsonRecord | null): JsonRecord | null {
  return inner ? asRecord(inner.meta) : null;
}

function analysisBase(result: {
  id: string;
  algorithmVersion: string;
  dataFingerprint: string;
  completeness: number;
  result: unknown;
  createdAt: Date;
}, evidenceId: string | null) {
  const root = asRecord(result.result) ?? {};
  const inner = resultInner(result.result);
  const meta = resultMeta(inner);
  return {
    resultId: result.id,
    evidenceId,
    algorithmVersion: result.algorithmVersion,
    dataFingerprint: result.dataFingerprint,
    completeness: result.completeness,
    generatedAt: asString(root.generatedAt) ?? result.createdAt.toISOString(),
    dataComplete: typeof root.dataComplete === "boolean" ? root.dataComplete : Boolean(meta?.dataComplete),
    limitations: stringArray(meta?.limitations),
  };
}

function analysisIdForEvidence(evidence: { source: string; sourceId: string | null }): string | null {
  if (!evidence.sourceId) return null;
  if (["SpatialAnalysisResult", "OpportunityResult"].includes(evidence.source)) return evidence.sourceId;
  return null;
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const url = new URL(req.url);
    const taskId = url.searchParams.get("taskId");
    if (!taskId) throw Errors.invalid("缺少 taskId");
    await assertTaskAccess(req, taskId);

    const task = await prisma.agentTask.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        cityAdcode: true,
        investigationId: true,
        revision: true,
        datasetVersion: true,
        dataFingerprint: true,
        requirement: true,
        candidates: { orderBy: { rank: "asc" } },
        evidence: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            kind: true,
            label: true,
            source: true,
            sourceId: true,
            toolCallId: true,
            strategyTaskId: true,
            algorithmVersion: true,
            attributionStatus: true,
            attributionReason: true,
            datasetVersion: true,
            dataFingerprint: true,
            createdAt: true,
            params: true,
            summary: true,
          },
        },
      },
    });
    if (!task) throw Errors.notFound("智能体任务");
    if (task.cityAdcode !== city) throw Errors.forbidden("任务不属于当前城市");

    const qualityEvidence = task.evidence.find((e) => e.kind === "data_quality") ?? null;
    const qualityRaw = asRecord(qualityEvidence?.summary) ?? null;
    const duplicateRaw = asRecord(qualityRaw?.duplicates) ?? null;
    const quality: SpatialQualityInfo | null = qualityRaw
      ? {
          level: asString(qualityRaw.level),
          sufficient: typeof qualityRaw.sufficient === "boolean" ? qualityRaw.sufficient : null,
          notes: stringArray(qualityRaw.notes),
          demandPoiCount: asNumber(qualityRaw.demandPoiCount),
          demandCategories: numberRecord(qualityRaw.demandCategories),
          occupancy500m: asNumber(qualityRaw.occupancy500m),
          topGridShare: asNumber(qualityRaw.topGridShare),
          facilityCount: asNumber(qualityRaw.facilityCount),
          poiTotal: asNumber(qualityRaw.poiTotal),
          districtsCovered: asNumber(qualityRaw.districtsCovered),
          cacheQueryCenters: asNumber(qualityRaw.cacheQueryCenters),
          updatedAt: asString(qualityRaw.updatedAt),
          duplicateSummary: duplicateRaw
            ? {
                nearCoordinatePairs: asNumber(duplicateRaw.nearCoordinatePairs),
                sameNamePairs: asNumber(duplicateRaw.sameNamePairs),
                policy: asString(duplicateRaw.policy),
              }
            : null,
        }
      : null;

    const analysisEvidenceIds = new Map<string, string>();
    for (const ev of task.evidence) {
      const rid = analysisIdForEvidence(ev);
      if (rid && !analysisEvidenceIds.has(rid)) analysisEvidenceIds.set(rid, ev.id);
    }

    const candidates: SpatialCandidateDto[] = task.candidates
      .filter((c) => isValidLngLat({ lng: c.centerLng, lat: c.centerLat }))
      .map((c) => ({
        id: c.id,
        rank: c.rank,
        name: c.name,
        centerLng: c.centerLng,
        centerLat: c.centerLat,
        cellM: c.cellM,
        score: c.score,
        grade: c.grade,
        confidence: c.confidence,
        districtName: c.districtName,
        lifecycle: c.lifecycle,
        candidateKey: c.candidateKey,
        metrics: (asRecord(c.metrics) ?? {}) as Record<string, unknown>,
        coverage: asRecord(c.coverage),
        competition: asRecord(c.competition),
        strengths: stringArray(c.strengths),
        risks: stringArray(c.risks),
        evidenceIds: [c.evidenceId].filter((x): x is string => Boolean(x)),
      }));

    const requirement = asRecord(task.requirement);
    const radiusM = (asNumber(requirement?.radiusM) ?? 0) > 0 ? Number(requirement?.radiusM) : 1000;

    let bbox: SpatialContextDto["bbox"] = null;
    let charging: SpatialMapPoint[] = [];
    let demand: SpatialMapPoint[] = [];
    let counts = { charging: 0, demand: 0, chargingLoaded: 0, demandLoaded: 0 };
    let truncated = false;

    if (candidates.length > 0) {
      const rawBox = bboxOf(candidates.map((c) => ({ lng: c.centerLng, lat: c.centerLat })))!;
      const pad = metersToDegrees(5000, rawBox.minLat);
      bbox = {
        minLng: rawBox.minLng - pad.dLng,
        minLat: rawBox.minLat - pad.dLat,
        maxLng: rawBox.maxLng + pad.dLng,
        maxLat: rawBox.maxLat + pad.dLat,
      };
      const whereBase = {
        cityKey: city,
        lng: { gte: bbox.minLng, lte: bbox.maxLng },
        lat: { gte: bbox.minLat, lte: bbox.maxLat },
      };
      const LIMIT = 800;
      const [chargingRows, demandRows, chargingTotal, demandTotal] = await Promise.all([
        prisma.poi.findMany({
          where: { ...whereBase, category: "charging_station" },
          select: { id: true, name: true, lng: true, lat: true, source: true, category: true },
        }),
        prisma.poi.findMany({
          where: { ...whereBase, category: { not: "charging_station" } },
          select: { id: true, name: true, lng: true, lat: true, source: true, category: true },
        }),
        prisma.poi.count({ where: { ...whereBase, category: "charging_station" } }),
        prisma.poi.count({ where: { ...whereBase, category: { not: "charging_station" } } }),
      ]);

      const sanitize = (rows: typeof chargingRows): SpatialMapPoint[] =>
        rows
          .filter((p) => isValidLngLat({ lng: p.lng, lat: p.lat }))
          .map((p) => ({ id: p.id, name: p.name, lng: p.lng, lat: p.lat, source: p.source, category: p.category }));

      const minDist = (p: { lng: number; lat: number }) =>
        Math.min(
          ...candidates.map(
            (c) =>
              (Math.abs(p.lng - c.centerLng) * 111320 * Math.cos((p.lat * Math.PI) / 180)) ** 2 +
              (Math.abs(p.lat - c.centerLat) * 111320) ** 2,
          ),
        );
      const byNear = (rows: SpatialMapPoint[]) =>
        rows
          .map((r) => ({ r, d: minDist(r) }))
          .sort((a, b) => a.d - b.d)
          .slice(0, LIMIT)
          .map((x) => x.r);

      charging = byNear(sanitize(chargingRows));
      demand = byNear(sanitize(demandRows));
      counts = {
        charging: chargingTotal,
        demand: demandTotal,
        chargingLoaded: charging.length,
        demandLoaded: demand.length,
      };
      truncated = chargingTotal > charging.length || demandTotal > demand.length;
    }

    const resultIds = [...analysisEvidenceIds.keys()];
    const [resultRows, toolCalls, hypothesisRelations, adjustments, dataset] = await Promise.all([
      resultIds.length > 0
        ? prisma.spatialAnalysisResult.findMany({
            where: { id: { in: resultIds } },
            select: {
              id: true,
              kind: true,
              algorithmVersion: true,
              dataFingerprint: true,
              completeness: true,
              result: true,
              createdAt: true,
            },
          })
        : Promise.resolve([]),
      task.evidence.some((e) => e.toolCallId)
        ? prisma.agentToolCall.findMany({
            where: { id: { in: task.evidence.map((e) => e.toolCallId).filter((x): x is string => Boolean(x)) } },
            select: { id: true, tool: true, status: true, resultSummary: true, durationMs: true, createdAt: true },
          })
        : Promise.resolve([]),
      prisma.evidenceHypothesisRelation.findMany({
        where: { evidenceId: { in: task.evidence.map((e) => e.id) } },
        select: { evidenceId: true, hypothesisId: true, relationType: true, reason: true },
      }),
      prisma.strategyAdjustment.findMany({
        where: { taskId: task.id },
        select: {
          id: true,
          status: true,
          source: true,
          reason: true,
          eventType: true,
          triggerEvidenceIds: true,
          createdAt: true,
        },
      }),
      prisma.cityDataset.findUnique({
        where: { cityAdcode_businessType: { cityAdcode: city, businessType: "charging" } },
        select: {
          datasetVersion: true,
          status: true,
          completeness: true,
          lastCollectedAt: true,
          sourceSummary: true,
          failedCategories: true,
          missingCategories: true,
          recordCount: true,
        },
      }),
    ]);

    const resultById = new Map(resultRows.map((r) => [r.id, r]));
    const toolById = new Map(toolCalls.map((t) => [t.id, t]));
    const hypothesesByEvidence = new Map<string, SpatialEvidenceHypothesisLink[]>();
    for (const rel of hypothesisRelations) {
      const list = hypothesesByEvidence.get(rel.evidenceId) ?? [];
      list.push({ hypothesisId: rel.hypothesisId, relationType: rel.relationType, reason: rel.reason });
      hypothesesByEvidence.set(rel.evidenceId, list);
    }
    const adjustmentsByEvidence = new Map<string, SpatialEvidenceAdjustmentLink[]>();
    for (const adj of adjustments) {
      for (const evId of stringArray(adj.triggerEvidenceIds)) {
        const list = adjustmentsByEvidence.get(evId) ?? [];
        list.push({ adjustmentId: adj.id, status: adj.status, source: adj.source, reason: adj.reason });
        adjustmentsByEvidence.set(evId, list);
      }
    }

    const analysis: SpatialAnalysisBundle = {
      opportunity: null,
      blindspots: null,
      coverage: null,
      competition: null,
      density: null,
    };

    for (const row of resultRows) {
      const inner = resultInner(row.result);
      if (!inner) continue;
      const base = analysisBase(row, analysisEvidenceIds.get(row.id) ?? null);
      if (row.kind === "opportunity") {
        const rawAreas = asArray(inner.areas);
        const grid = asRecord(inner.grid);
        const fallbackCellM = asNumber(grid?.cellM);
        const areas: SpatialAnalysisArea[] = [];
        for (let i = 0; i < rawAreas.length; i += 1) {
          const area = asRecord(rawAreas[i]);
          const lng = asNumber(area?.centerLng);
          const lat = asNumber(area?.centerLat);
          if (!area || lng == null || lat == null || !isValidLngLat({ lng, lat })) continue;
          const metrics = numberRecord(area.metrics) ?? {};
          areas.push({
            key: `${row.id}:${i}`,
            centerLng: lng,
            centerLat: lat,
            cellM: asNumber(area.cellM) ?? fallbackCellM ?? 0,
            score: asNumber(area.score) ?? 0,
            grade: asString(area.grade) ?? "unknown",
            confidence: asString(area.confidence) ?? "unknown",
            metrics,
            reasons: stringArray(area.reasons),
            risks: stringArray(area.risks),
          });
        }
        const opportunity: SpatialOpportunityAnalysis = {
          ...base,
          areas,
          totalAreas: rawAreas.length,
          notEvaluableCount: asArray(inner.notEvaluable).length,
          formula: asString(inner.formula),
        };
        analysis.opportunity = opportunity;
      } else if (row.kind === "blindspots") {
        const summaryRaw = asRecord(inner.summary) ?? {};
        const summary: Record<string, number> = {};
        for (const [k, v] of Object.entries(summaryRaw)) {
          const n = asNumber(v);
          if (n != null) summary[k] = n;
        }
        const rawCells = asArray(inner.blindspots);
        const gradeRank: Record<string, number> = { high: 0, medium: 1, low: 2, blind: 3, insufficient: 4 };
        const parsed: SpatialBlindspotCell[] = [];
        for (const item of rawCells) {
          const cell = asRecord(item);
          const lng = asNumber(cell?.lng ?? cell?.centerLng);
          const lat = asNumber(cell?.lat ?? cell?.centerLat);
          if (!cell || lng == null || lat == null || !isValidLngLat({ lng, lat })) continue;
          parsed.push({
            lng,
            lat,
            cellM: asNumber(cell.cellM) ?? 500,
            grade: asString(cell.grade) ?? "unknown",
            reasons: stringArray(cell.reasons),
            totalCount: asNumber(cell.totalCount) ?? 0,
            demandIndex: asNumber(cell.demandIndex) ?? 0,
          });
        }
        parsed.sort((a, b) => (gradeRank[a.grade] ?? 9) - (gradeRank[b.grade] ?? 9) || b.demandIndex - a.demandIndex);
        const LIMIT = 800;
        const cells = parsed.slice(0, LIMIT);
        const storedCells = parsed.length;
        const summaryTotal = asNumber(summaryRaw.total);
        const blindspots: SpatialBlindspotAnalysis = {
          ...base,
          cells,
          totalCells: summaryTotal ?? storedCells,
          storedCells,
          truncated: storedCells > cells.length || (summaryTotal != null && summaryTotal > storedCells),
          summary,
        };
        analysis.blindspots = blindspots;
      } else if (row.kind === "coverage") {
        const rawRadii = asArray(inner.radii);
        const radii = rawRadii
          .map((x) => {
            const r = asRecord(x);
            if (!r) return null;
            return {
              radiusM: asNumber(r.radiusM) ?? 0,
              totalCells: asNumber(r.totalCells) ?? 0,
              coveredCells: asNumber(r.coveredCells) ?? 0,
              uncoveredCells: asNumber(r.uncoveredCells) ?? 0,
              coverageRatio: asNumber(r.coverageRatio) ?? 0,
              overlapRatio: asNumber(r.overlapRatio) ?? 0,
              coveredAreaM2: asNumber(r.coveredAreaM2) ?? 0,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        const targetRaw = asRecord(asRecord(row.result)?.params)?.target;
        const targetObj = asRecord(targetRaw);
        const targetLng = asNumber(targetObj?.lng ?? targetObj?.lngLat);
        const targetLat = asNumber(targetObj?.lat);
        const grid = asRecord(inner.grid);
        const coverage: SpatialCoverageAnalysis = {
          ...base,
          radii,
          facilityCount: asNumber(inner.facilityCount) ?? 0,
          totalCells: asNumber(grid?.rows) != null && asNumber(grid?.cols) != null ? Number(grid?.rows) * Number(grid?.cols) : (radii[0]?.totalCells ?? 0),
          target: targetLng != null && targetLat != null && isValidLngLat({ lng: targetLng, lat: targetLat }) ? { lng: targetLng, lat: targetLat } : null,
        };
        analysis.coverage = coverage;
      } else if (row.kind === "competition") {
        const rawRadii = asArray(inner.radii);
        const radii = rawRadii
          .map((x) => {
            const r = asRecord(x);
            if (!r) return null;
            return {
              radiusM: asNumber(r.radiusM) ?? 0,
              nearestM: asNumber(r.nearestM),
              densityPerKm2: asNumber(r.densityPerKm2) ?? 0,
              facilityCount: asNumber(r.facilityCount) ?? 0,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        const targetObj = asRecord(inner.target);
        const targetLng = asNumber(targetObj?.lng);
        const targetLat = asNumber(targetObj?.lat);
        const competition: SpatialCompetitionAnalysis = {
          ...base,
          radii,
          target: targetLng != null && targetLat != null && isValidLngLat({ lng: targetLng, lat: targetLat }) ? { lng: targetLng, lat: targetLat } : null,
        };
        analysis.competition = competition;
      } else if (row.kind === "density") {
        const hotspots: SpatialDensityHotspot[] = [];
        for (const item of asArray(inner.hotspots)) {
          const h = asRecord(item);
          const lng = asNumber(h?.lng);
          const lat = asNumber(h?.lat);
          if (!h || lng == null || lat == null || !isValidLngLat({ lng, lat })) continue;
          hotspots.push({
            lng,
            lat,
            cellM: asNumber(h.cellM) ?? 500,
            totalCount: asNumber(h.totalCount) ?? 0,
            demandIndex: asNumber(h.demandIndex) ?? 0,
            demandProxy: asNumber(h.demandProxy) ?? 0,
            counts: numberRecord(h.counts) ?? {},
          });
        }
        hotspots.sort((a, b) => b.demandIndex - a.demandIndex);
        const grid = asRecord(inner.grid);
        const density: SpatialDensityAnalysis = {
          ...base,
          hotspots: hotspots.slice(0, 200),
          totalCells: asNumber(grid?.rows) != null && asNumber(grid?.cols) != null ? Number(grid?.rows) * Number(grid?.cols) : 0,
          maxDemandProxy: asNumber(inner.maxDemandProxy) ?? 0,
        };
        analysis.density = density;
      }
    }

    const candidateIdsByEvidence = new Map<string, string[]>();
    for (const c of task.candidates) {
      if (!c.evidenceId) continue;
      const list = candidateIdsByEvidence.get(c.evidenceId) ?? [];
      list.push(c.id);
      candidateIdsByEvidence.set(c.evidenceId, list);
    }
    for (const ev of task.evidence) {
      if (ev.source === "AgentCandidate" && ev.sourceId && task.candidates.some((c) => c.id === ev.sourceId)) {
        const list = candidateIdsByEvidence.get(ev.id) ?? [];
        if (!list.includes(ev.sourceId)) list.push(ev.sourceId);
        candidateIdsByEvidence.set(ev.id, list);
      }
    }

    const taskCandidates = task.candidates;
    const taskEvidence = task.evidence;

    function evidenceSpatial(ev: (typeof taskEvidence)[number]): { spatial: EvidenceSpatialRef | null; candidateIds: string[] } {
      const candidateIds = candidateIdsByEvidence.get(ev.id) ?? [];
      if (ev.kind === "candidates" && candidateIds.length > 0) {
        return {
          candidateIds,
          spatial: {
            type: "candidates",
            label: `候选区域筛选结果（${candidateIds.length} 个候选）`,
            lng: null,
            lat: null,
            radiusM: null,
            candidateIds,
            basis: "AgentCandidate.evidenceId → 本证据；地图高亮全部候选，不伪造单一中心",
          },
        };
      }
      if (ev.source === "AgentCandidate" && ev.sourceId) {
        const c = taskCandidates.find((x) => x.id === ev.sourceId);
        if (c) {
          return {
            candidateIds: [c.id],
            spatial: {
              type: "point",
              label: `候选 #${c.rank} ${c.name}`,
              lng: c.centerLng,
              lat: c.centerLat,
              radiusM: c.cellM,
              candidateIds: [c.id],
              basis: "AgentEvidence.sourceId → AgentCandidate.id（数据库真实外键值）",
            },
          };
        }
      }

      const rid = analysisIdForEvidence(ev);
      if (rid && analysis.opportunity?.resultId === rid && analysis.opportunity.areas.length > 0) {
        const top = analysis.opportunity.areas[0]!;
        return {
          candidateIds,
          spatial: {
            type: "area",
            label: "机会评分区域（Top 1 中心）",
            lng: top.centerLng,
            lat: top.centerLat,
            radiusM: top.cellM,
            candidateIds,
            basis: "AgentEvidence.sourceId → SpatialAnalysisResult.id → result.areas[0] 的真实中心点",
          },
        };
      }
      if (rid && analysis.blindspots?.resultId === rid) {
        return {
          candidateIds,
          spatial: {
            type: "cells",
            label: `服务盲区分析格网（${analysis.blindspots.totalCells} 个单元）`,
            lng: analysis.blindspots.cells[0]?.lng ?? null,
            lat: analysis.blindspots.cells[0]?.lat ?? null,
            radiusM: analysis.blindspots.cells[0]?.cellM ?? null,
            candidateIds,
            basis: "AgentEvidence.sourceId → SpatialAnalysisResult.id → result.blindspots 格网",
          },
        };
      }
      if (rid && analysis.density?.resultId === rid && analysis.density.hotspots.length > 0) {
        const top = analysis.density.hotspots[0]!;
        return {
          candidateIds,
          spatial: {
            type: "area",
            label: "需求密度热点中心",
            lng: top.lng,
            lat: top.lat,
            radiusM: top.cellM,
            candidateIds,
            basis: "AgentEvidence.sourceId → SpatialAnalysisResult.id → result.hotspots[0]（需求代理，不是订单）",
          },
        };
      }
      if (rid && analysis.coverage?.resultId === rid) {
        return {
          candidateIds,
          spatial: analysis.coverage.target
            ? {
                type: "area",
                label: "多半径覆盖分析目标点",
                lng: analysis.coverage.target.lng,
                lat: analysis.coverage.target.lat,
                radiusM: analysis.coverage.radii[0]?.radiusM ?? null,
                candidateIds,
                basis: "AgentEvidence.sourceId → SpatialAnalysisResult.id → params.target",
              }
            : {
                type: "city",
                label: "全市多半径覆盖分析",
                lng: null,
                lat: null,
                radiusM: null,
                candidateIds,
                basis: "该分析未记录 target，仅能确认是城市级结果，不能伪造一个定位点",
              },
        };
      }
      if (rid && analysis.competition?.resultId === rid) {
        return {
          candidateIds,
          spatial: analysis.competition.target
            ? {
                type: "area",
                label: "竞争设施分析目标点",
                lng: analysis.competition.target.lng,
                lat: analysis.competition.target.lat,
                radiusM: analysis.competition.radii[0]?.radiusM ?? null,
                candidateIds,
                basis: "AgentEvidence.sourceId → SpatialAnalysisResult.id → result.target",
              }
            : {
                type: "city",
                label: "全市竞争设施分析",
                lng: null,
                lat: null,
                radiusM: null,
                candidateIds,
                basis: "该分析未记录 target，仅能确认是城市级结果，不能伪造一个定位点",
              },
        };
      }
      if (ev.kind === "data_quality" || ev.kind === "dataset") {
        return {
          candidateIds,
          spatial: {
            type: "city",
            label: "城市级数据质量/数据集证据",
            lng: null,
            lat: null,
            radiusM: null,
            candidateIds,
            basis: "城市级记录，没有单点坐标；只展示数据质量，不在地图定位",
          },
        };
      }
      return { candidateIds, spatial: null };
    }

    const evidence: SpatialEvidenceDto[] = task.evidence.map((ev) => {
      const linked = evidenceSpatial(ev);
      const tool = ev.toolCallId ? toolById.get(ev.toolCallId) : null;
      return {
        id: ev.id,
        kind: ev.kind,
        label: ev.label,
        source: ev.source,
        sourceId: ev.sourceId,
        toolCallId: ev.toolCallId,
        strategyTaskId: ev.strategyTaskId,
        algorithmVersion: ev.algorithmVersion,
        datasetVersion: ev.datasetVersion,
        dataFingerprint: ev.dataFingerprint,
        attributionStatus: ev.attributionStatus,
        attributionReason: ev.attributionReason,
        createdAt: ev.createdAt.toISOString(),
        summary: compact(ev.summary),
        params: compact(ev.params),
        tool: tool
          ? {
              id: tool.id,
              tool: tool.tool,
              status: tool.status,
              resultSummary: tool.resultSummary,
              durationMs: tool.durationMs,
              createdAt: tool.createdAt.toISOString(),
            }
          : null,
        spatial: linked.spatial,
        candidateIds: linked.candidateIds,
        hypotheses: hypothesesByEvidence.get(ev.id) ?? [],
        adjustments: adjustmentsByEvidence.get(ev.id) ?? [],
      };
    });

    const algorithmVersions = [...new Set(resultRows.map((r) => r.algorithmVersion).filter(Boolean))];
    const generatedAt = resultRows
      .map((r) => r.createdAt)
      .sort((a, b) => b.getTime() - a.getTime())[0]
      ?.toISOString() ?? null;
    const completeness = resultRows.length > 0
      ? Math.min(...resultRows.map((r) => r.completeness))
      : dataset?.completeness ?? null;

    const data: SpatialContextDto = {
      taskId: task.id,
      investigationId: task.investigationId,
      revision: task.revision,
      cityAdcode: city,
      hasSpatialData: candidates.length > 0,
      coordinateSystem: "GCJ02",
      radiusM,
      bbox,
      charging,
      demand,
      counts,
      truncated,
      quality,
      dataset: dataset
        ? {
            cityDatasetVersion: dataset.datasetVersion,
            datasetStatus: dataset.status,
            completeness: dataset.completeness,
            lastCollectedAt: dataset.lastCollectedAt?.toISOString() ?? null,
            sourceSummary: compact(dataset.sourceSummary),
            failedCategories: compact(dataset.failedCategories),
            missingCategories: compact(dataset.missingCategories),
            recordCount: dataset.recordCount,
          }
        : null,
      candidates,
      evidence,
      analysis,
      meta: {
        taskDatasetVersion: task.datasetVersion,
        taskDataFingerprint: task.dataFingerprint,
        cityDatasetVersion: dataset?.datasetVersion ?? null,
        algorithmVersions,
        generatedAt,
        dataCompleteness: completeness,
      },
      note: "充电站/需求 POI 均来自库内高德数据（GCJ02）；需求 POI 是空间代理，不等于真实市场需求。所有空间定位只使用数据库真实关联，没有坐标的证据不定位。",
    };

    return ok(data);
  } catch (e) {
    return handleApiError(e, "map.context");
  }
}
