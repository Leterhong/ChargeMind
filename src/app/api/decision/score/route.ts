import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { nearbyAnalysis, accessibility } from "@/services/spatial-analysis";
import {
  buildMetricsSnapshot, computeDimensions, scoreWithWeights, normalizeWeights,
  DEFAULT_WEIGHTS, DIMENSIONS, MODEL_VERSION, type Weights, type MetricsSnapshot,
} from "@/services/decision-engine";
import { randomUUID } from "node:crypto";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const weightsSchema = z.object({
  demand: z.number().min(0).max(1),
  coverage: z.number().min(0).max(1),
  competition: z.number().min(0).max(1),
  accessibility: z.number().min(0).max(1),
  commercial: z.number().min(0).max(1),
  feasibility: z.number().min(0).max(1),
});

const runSchema = z.object({
  candidateIds: z.array(z.string().min(1)).min(1).max(10),
  weights: weightsSchema.optional(),
  /** true=强制重新取数；false=复用已有指标快照 */
  refreshMetrics: z.boolean().default(false),
  /** 可达性锚点（poiId，最多3个，对每个候选实测） */
  accessAnchorIds: z.array(z.string()).max(3).default([]),
});

/**
 * 批量评分流水线（确定性）：取数 → 指标快照 → 六维计算 → 加权总分 → 排名 → 变化归因。
 * 缺失维度不计入总分（权重按可评估维度归一），绝不当满分。
 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = runSchema.parse(await req.json());
    // 权重强制归一为 100%：输入可为任意非负配比
    const weights: Weights = normalizeWeights(body.weights ?? DEFAULT_WEIGHTS);
    const batchId = randomUUID();
    const dbCharging = await prisma.poi.findMany({ where: { category: "charging_station" } });

    const rows: Array<{
      candidateId: string; candidateName: string; total: number; evaluableWeight: number;
      dimensions: ReturnType<typeof computeDimensions>; scoreId: string; reason: string | null;
    }> = [];

    for (const cid of body.candidateIds) {
      const candidate = await prisma.candidate.findUnique({ where: { id: cid }, include: { feasibility: true, metricsSnapshot: true } });
      if (!candidate) throw Errors.notFound(`候选 ${cid}`);

      // 1. 指标快照：刷新或复用
      let snapshot: MetricsSnapshot | null = candidate.metricsSnapshot
        ? (candidate.metricsSnapshot.metrics as unknown as MetricsSnapshot)
        : null;
      if (body.refreshMetrics || !snapshot) {
        try {
          const nearby = await nearbyAnalysis({ lng: candidate.lng, lat: candidate.lat }, [500, 1000, 2000]);
          snapshot = buildMetricsSnapshot(nearby, dbCharging);
          const completeness =
            snapshot.sourceMode === "amap_webservice" ? 1 : snapshot.sourceMode === "partial_amap" ? 0.85 : 0.6;
          await prisma.candidateMetrics.upsert({
            where: { candidateId: cid },
            update: { metrics: snapshot as object, dataSources: snapshot.sources, missing: [], completeness, computedAt: new Date() },
            create: { candidateId: cid, metrics: snapshot as object, dataSources: snapshot.sources, missing: [], completeness },
          });
        } catch (e) {
          // 取数失败（如未配置 Key）：保留旧快照或置空，缺失维度如实标记
          if (!snapshot) snapshot = null;
          if (!(e instanceof Error && e.message.includes("未配置"))) throw e;
        }
      }

      // 2. 可达性实测（可选）
      let access: Array<{ anchorName: string; drivingDistanceM: number; drivingDurationS: number }> | null = null;
      if (body.accessAnchorIds.length > 0) {
        try {
          const a = await accessibility(cid, body.accessAnchorIds);
          const okRows = a.results.filter((r) => r.drivingDistanceM !== null && r.drivingDurationS !== null);
          access = okRows.length > 0
            ? okRows.map((r) => ({ anchorName: r.anchorName, drivingDistanceM: r.drivingDistanceM!, drivingDurationS: r.drivingDurationS! }))
            : null;
        } catch {
          access = null; // 未配置 Key：可达性维度标记不可评估
        }
      }

      // 3. 六维确定性计算
      const dims = computeDimensions({
        candidateId: cid,
        metrics: snapshot,
        access,
        feasibility: candidate.feasibility
          ? { powerCapacityOk: candidate.feasibility.powerCapacityOk, landLeaseYears: candidate.feasibility.landLeaseYears, fireCompliant: candidate.feasibility.fireCompliant }
          : null,
      });
      const out = scoreWithWeights(dims, weights);

      // 4. 变化归因：与上一批次比较
      const prev = await prisma.decisionScore.findFirst({ where: { candidateId: cid }, orderBy: { createdAt: "desc" } });
      let reason: string | null = null;
      if (prev) {
        const prevDims = prev.dimensions as unknown as ReturnType<typeof computeDimensions>;
        const prevWeights = prev.weights as unknown as Weights;
        const changes: string[] = [];
        for (const d of dims) {
          const pd = prevDims.find((x) => x.key === d.key);
          if (!pd) continue;
          if (pd.evaluable !== d.evaluable) {
            changes.push(`${d.label}由${pd.evaluable ? "可评估" : "缺失"}变为${d.evaluable ? "可评估" : "缺失"}`);
          } else if (d.evaluable && pd.normalized !== null && d.normalized !== null && Math.abs(pd.normalized - d.normalized) >= 1) {
            changes.push(`${d.label} ${pd.normalized}→${d.normalized}`);
          }
          if (Math.abs((prevWeights[d.key] ?? 0) - weights[d.key]) > 0.001) {
            changes.push(`${d.label}权重 ${prevWeights[d.key]}→${weights[d.key]}`);
          }
        }
        const delta = Math.round((out.total - prev.total) * 10) / 10;
        reason = changes.length > 0 ? `总分 ${prev.total}→${out.total}（${delta >= 0 ? "+" : ""}${delta}）：${changes.slice(0, 5).join("；")}` : `总分不变（${out.total}）`;
      }

      const score = await prisma.decisionScore.create({
        data: {
          candidateId: cid, model: MODEL_VERSION, weights: weights as object,
          dimensions: dims as object, total: out.total, evaluableWeight: out.evaluableWeight,
          batchId, reason,
        },
      });
      rows.push({ candidateId: cid, candidateName: candidate.name, total: out.total, evaluableWeight: out.evaluableWeight, dimensions: dims, scoreId: score.id, reason });
    }

    // 5. 排名（同批次内）
    rows.sort((a, b) => b.total - a.total);
    for (let i = 0; i < rows.length; i++) {
      await prisma.decisionScore.update({ where: { id: rows[i]!.scoreId }, data: { rank: i + 1 } });
    }

    return ok({
      batchId, weights, model: MODEL_VERSION, weightsNormalized: true,
      caliberNote: "six_dim_v2：权重强制归一为100%；标准化函数与饱和阈值为演示口径，未经业务验证；实时与库内POI按ID去重；缺失维度不计入总分且权重归一；评分全部由确定性代码计算",
      ranking: rows.map((r, i) => ({ ...r, rank: i + 1 })),
      recommended: rows[0] ? { candidateId: rows[0].candidateId, name: rows[0].candidateName, note: "建议优先评估（总分最高；数据完整度见 evaluableWeight）" } : null,
    }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "decision.score");
  }
}

/** 查询最新批次评分与维度定义 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const latest = await prisma.decisionScore.findFirst({ orderBy: { createdAt: "desc" } });
    if (!latest) return ok({ dimensions: DIMENSIONS, defaultWeights: DEFAULT_WEIGHTS, batch: null });
    const batch = await prisma.decisionScore.findMany({
      where: { batchId: latest.batchId },
      orderBy: { rank: "asc" },
      include: { candidate: { select: { name: true, lng: true, lat: true } } },
    });
    return ok({
      dimensions: DIMENSIONS,
      defaultWeights: DEFAULT_WEIGHTS,
      batch: batch.map((b) => ({
        scoreId: b.id, candidateId: b.candidateId, candidateName: b.candidate.name,
        total: b.total, rank: b.rank, evaluableWeight: b.evaluableWeight,
        weights: b.weights, dimensions: b.dimensions, reason: b.reason, createdAt: b.createdAt.toISOString(),
      })),
    });
  } catch (e) {
    return handleApiError(e, "decision.score.get");
  }
}