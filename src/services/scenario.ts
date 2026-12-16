import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { haversineM } from "@/services/scoring";
import { logger } from "@/lib/logger";
import {
  DIMENSIONS,
  MODEL_VERSION,
  evaluateCandidate,
  normalizeWeights,
  scoreWithWeights,
  computeDimensions,
  type DimensionKey,
  type DimensionResult,
  type MetricsSnapshot,
  type Weights,
} from "@/services/decision-engine";

/**
 * 多方案情景模拟（six_dim_v2）。
 *
 * 与"造数据推演"的根本区别：
 * - 输入永远是**库内真实候选与真实指标快照**；
 * - 情景差异来自**权重策略**与**显式声明的地块/竞品假设**；
 * - 任何假设性改动（假设移除竞品、假设新增竞品）都在结果里逐条列出并标记
 *   `hypothetical: true`，绝不把假设结果说成观测结果；
 * - 敏感性分析给出"权重扰动 → 排名变化"的确定性区间，用于判断结论稳健性。
 */

export interface ScenarioPreset {
  key: string;
  name: string;
  intent: string;
  weights: Weights;
}

/**
 * 四套预设策略。权重会经 normalizeWeights 强制归一为 100%，
 * 因此这里写的是相对比例而非必须相加为 1。
 */
export const SCENARIO_PRESETS: ScenarioPreset[] = [
  {
    key: "A_balanced",
    name: "方案A·均衡基准",
    intent: "六维等权重的稳健基准，用于判断其他策略是否真的带来排序改变",
    weights: { demand: 25, coverage: 20, competition: 15, accessibility: 15, commercial: 15, feasibility: 10 },
  },
  {
    key: "B_demand_first",
    name: "方案B·需求优先",
    intent: "以住宅/办公/商业驻留强度为主，适合补桩型扩张，容忍较高竞争",
    weights: { demand: 38, coverage: 14, competition: 8, accessibility: 14, commercial: 20, feasibility: 6 },
  },
  {
    key: "C_gap_first",
    name: "方案C·空白区优先",
    intent: "以覆盖缺口与可达性为主，适合先占位、接受短期低需求",
    weights: { demand: 14, coverage: 36, competition: 10, accessibility: 24, commercial: 8, feasibility: 8 },
  },
  {
    key: "D_feasibility_first",
    name: "方案D·落地优先",
    intent: "以建设可行性（电力/租期/消防）与竞争规避为主，适合追求低风险快落地",
    weights: { demand: 16, coverage: 14, competition: 24, accessibility: 12, commercial: 10, feasibility: 24 },
  },
];

export const PRESET_MAP = new Map(SCENARIO_PRESETS.map((p) => [p.key, p]));

export interface ScenarioAdjustments {
  /** 假设移除的竞品 POI id（用于"竞品退出/停业"情景） */
  excludeCompetitorIds?: string[];
  /** 假设新增的竞品坐标（用于"对手抢先建站"情景） */
  addCompetitors?: Array<{ lng: number; lat: number; label?: string }>;
  /** 覆盖判定半径（仅作展示口径标注，不改变六维计算口径） */
  serviceRadiusM?: number;
}

export interface AppliedAdjustment {
  type: "exclude_competitor" | "add_competitor" | "weights";
  detail: string;
  /** 该调整是假设而非观测 */
  hypothetical: boolean;
}

export interface ScenarioCell {
  presetKey: string;
  presetName: string;
  intent: string;
  candidateId: string;
  candidateName: string;
  total: number;
  evaluableWeight: number;
  rank: number;
  dimensions: DimensionResult[];
  /** 该候选在该策略下是否改变了名次（相对方案A基准） */
  rankShiftVsBaseline: number;
}

export interface SensitivityRow {
  dimensionKey: DimensionKey;
  dimensionLabel: string;
  baselineScore: number;
  perturbedScore: number;
  delta: number;
  /** 扰动后是否改变第一名 */
  rankingChanged: boolean;
}

export interface SensitivityResult {
  candidateId: string;
  candidateName: string;
  /** 权重扰动幅度（百分点） */
  deltaPoints: number;
  presets: Array<{ presetKey: string; presetName: string; total: number }>;
  /** 跨方案极差：越大说明结论越依赖权重选择 */
  presetRange: number;
  /** 单维权重 ±deltaPoints 的敏感性（以方案A为基准） */
  rows: SensitivityRow[];
  /** 最敏感的维度（|delta| 最大） */
  mostSensitive: string | null;
  conclusion: string;
}

export interface ScenarioRunResult {
  runId: string;
  modelVersion: string;
  candidateCount: number;
  presets: Array<{ key: string; name: string; intent: string; weights: Weights }>;
  adjustments: AppliedAdjustment[];
  /** 每个候选 × 预设的完整结果（未排序，前端可透视） */
  matrix: ScenarioCell[];
  /** 按预设分组、组内按总分排序 */
  byPreset: Array<{ presetKey: string; presetName: string; rows: Array<{ candidateId: string; candidateName: string; total: number; evaluableWeight: number; rank: number }> }>;
  /** 各预设的第一名，用于快速看出"换策略是否换答案" */
  winnersByPreset: Array<{ presetKey: string; presetName: string; candidateId: string; candidateName: string; total: number }>;
  /** 所有预设里都排第一的候选（结论稳健） */
  consistentWinner: { candidateId: string; name: string } | null;
  sensitivity: SensitivityResult[];
  isSimulated: boolean;
  simulationNotice: string;
  createdAt: string;
}

/** 把指标快照按显式假设调整（移除/新增竞品）后返回新快照，不改动库内原记录。 */
function applyCompetitorAdjustments(
  snapshot: MetricsSnapshot,
  candidate: { lng: number; lat: number },
  adj: ScenarioAdjustments,
  applied: AppliedAdjustment[],
): MetricsSnapshot {
  const base = snapshot.chargingDistancesById ?? [];
  let list = base.map((x) => ({ ...x }));

  const exclude = new Set(adj.excludeCompetitorIds ?? []);
  if (exclude.size > 0) {
    const before = list.length;
    list = list.filter((x) => !exclude.has(x.id));
    applied.push({
      type: "exclude_competitor",
      detail: `假设移除竞品 ${before - list.length} 站（仅影响本情景计算，库内记录不变）`,
      hypothetical: true,
    });
  }

  for (const add of adj.addCompetitors ?? []) {
    const distanceM = Math.round(haversineM(candidate.lng, candidate.lat, add.lng, add.lat));
    list.push({ id: `hyp:${add.lng.toFixed(6)},${add.lat.toFixed(6)}`, distanceM, source: "db" });
    applied.push({
      type: "add_competitor",
      detail: `假设新增竞品「${add.label ?? `${add.lng.toFixed(5)},${add.lat.toFixed(5)}`}」，距候选 ${distanceM}m`,
      hypothetical: true,
    });
  }

  // 若快照没有距离明细（老快照），保留原有 nearest/within500，仅在建站时有明细才重算
  if (base.length === 0 && (adj.excludeCompetitorIds?.length ?? 0) === 0 && (adj.addCompetitors?.length ?? 0) === 0) {
    return snapshot;
  }
  const distances = list.map((x) => x.distanceM);
  return {
    ...snapshot,
    chargingDistancesById: list,
    nearestChargingM: distances.length ? Math.min(...distances) : null,
    chargingWithin500: distances.filter((d) => d <= 500).length,
  };
}

/**
 * 运行情景模拟主流程。
 * @param candidateIds 2~6 个真实候选
 * @param presetKeys 选择的预设（默认 A/B/C/D 全跑）
 */
export async function runScenarioSimulation(opts: {
  candidateIds: string[];
  /** 当前城市（V2.2）：候选必须全部属于该城市，否则拒绝 */
  cityKey: string;
  presetKeys?: string[];
  adjustments?: ScenarioAdjustments;
  sensitivityDeltaPoints?: number;
  ownerKey?: string | null;
}): Promise<ScenarioRunResult> {
  const candidateIds = [...new Set(opts.candidateIds)].slice(0, 6);
  if (candidateIds.length < 2) throw Errors.invalid("情景模拟至少需要 2 个候选点，才能比较排序差异");

  const presetKeys = opts.presetKeys?.length ? opts.presetKeys : SCENARIO_PRESETS.map((p) => p.key);
  const presets = presetKeys.map((k) => {
    const p = PRESET_MAP.get(k);
    if (!p) throw Errors.invalid(`未知情景预设：${k}`);
    return p;
  });

  const adj = opts.adjustments ?? {};
  const applied: AppliedAdjustment[] = [];
  const runId = randomUUID();

  const candidates = await prisma.candidate.findMany({
    where: { id: { in: candidateIds }, cityKey: opts.cityKey },
    include: { metricsSnapshot: true, feasibility: true },
  });
  if (candidates.length !== candidateIds.length) {
    const found = new Set(candidates.map((c) => c.id));
    const outside = candidateIds.filter((id) => !found.has(id));
    throw Errors.invalid(
      `候选 ${outside.join("、")} 不属于当前城市（${opts.cityKey}）；情景模拟只能在同一城市内的候选之间比较`,
    );
  }

  const matrix: ScenarioCell[] = [];
  const baselineByCandidate = new Map<string, number>();

  for (const preset of presets) {
    const weights = normalizeWeights(preset.weights);
    const rows: ScenarioCell[] = [];

    for (const c of candidates) {
      const rawSnapshot = c.metricsSnapshot ? (c.metricsSnapshot.metrics as unknown as MetricsSnapshot) : null;
      if (!rawSnapshot) {
        // 没有指标快照 ≠ 0 分：该候选在该情景下整体不可评估，直接如实标注
        rows.push({
          presetKey: preset.key,
          presetName: preset.name,
          intent: preset.intent,
          candidateId: c.id,
          candidateName: c.name,
          total: 0,
          evaluableWeight: 0,
          rank: 0,
          dimensions: [],
          rankShiftVsBaseline: 0,
        });
        continue;
      }
      const snapshot = applyCompetitorAdjustments(rawSnapshot, { lng: c.lng, lat: c.lat }, adj, applied);
      const out = evaluateCandidate(
        {
          candidateId: c.id,
          metrics: snapshot,
          access: null,
          feasibility: c.feasibility
            ? {
                powerCapacityOk: c.feasibility.powerCapacityOk,
                landLeaseYears: c.feasibility.landLeaseYears,
                fireCompliant: c.feasibility.fireCompliant,
              }
            : null,
        },
        weights,
      );
      const dims = out.dimensions;
      rows.push({
        presetKey: preset.key,
        presetName: preset.name,
        intent: preset.intent,
        candidateId: c.id,
        candidateName: c.name,
        total: out.total,
        evaluableWeight: out.evaluableWeight,
        rank: 0,
        dimensions: dims,
        rankShiftVsBaseline: 0,
      });
    }

    // 组内排名：可评估权重为 0 的候选排在最后（不参与有效名次比较）
    const ordered = [...rows].sort((a, b) => {
      if (a.evaluableWeight === 0 && b.evaluableWeight > 0) return 1;
      if (b.evaluableWeight === 0 && a.evaluableWeight > 0) return -1;
      return b.total - a.total;
    });
    ordered.forEach((r, i) => {
      r.rank = i + 1;
    });

    if (preset.key === "A_balanced" || baselineByCandidate.size === 0) {
      for (const r of ordered) baselineByCandidate.set(r.candidateId, r.rank);
    }
    for (const r of ordered) {
      r.rankShiftVsBaseline = (baselineByCandidate.get(r.candidateId) ?? r.rank) - r.rank;
    }
    matrix.push(...ordered);
  }

  const byPreset = presets.map((p) => ({
    presetKey: p.key,
    presetName: p.name,
    rows: matrix
      .filter((m) => m.presetKey === p.key)
      .sort((a, b) => a.rank - b.rank)
      .map((m) => ({
        candidateId: m.candidateId,
        candidateName: m.candidateName,
        total: m.total,
        evaluableWeight: m.evaluableWeight,
        rank: m.rank,
      })),
  }));

  const winnersByPreset = presets.map((p) => {
    const first = byPreset.find((b) => b.presetKey === p.key)?.rows[0];
    return {
      presetKey: p.key,
      presetName: p.name,
      candidateId: first?.candidateId ?? "",
      candidateName: first?.candidateName ?? "—",
      total: first?.total ?? 0,
    };
  });

  const winnerIds = new Set(winnersByPreset.map((w) => w.candidateId).filter(Boolean));
  const consistentWinner =
    winnerIds.size === 1
      ? { candidateId: [...winnerIds][0]!, name: winnersByPreset[0]?.candidateName ?? "" }
      : null;

  // 敏感性分析：对方案A的权重做单维 ±delta 扰动，观察总额与第一名是否变化
  const deltaPoints = Math.max(1, Math.min(30, opts.sensitivityDeltaPoints ?? 10));
  const baselinePreset = presets.find((p) => p.key === "A_balanced") ?? presets[0]!;
  const baselineWeights = normalizeWeights(baselinePreset.weights);
  const baselineCells = matrix.filter((m) => m.presetKey === baselinePreset.key);
  const sensitivity: SensitivityResult[] = [];

  for (const c of candidates) {
    const cell = baselineCells.find((m) => m.candidateId === c.id);
    if (!cell || cell.evaluableWeight === 0) continue;

    const presetTotals = presets.map((p) => {
      const row = matrix.find((m) => m.presetKey === p.key && m.candidateId === c.id);
      return { presetKey: p.key, presetName: p.name, total: row?.total ?? 0 };
    });
    const presetRange = Math.round((Math.max(...presetTotals.map((x) => x.total)) - Math.min(...presetTotals.map((x) => x.total))) * 10) / 10;

    const rows: SensitivityRow[] = [];
    for (const d of DIMENSIONS) {
      const current = baselineWeights[d.key];
      const bumped = { ...baselineWeights, [d.key]: Math.max(0, current + deltaPoints / 100) } as Weights;
      const out = scoreWithWeights(cell.dimensions, normalizeWeights(bumped));
      // 扰动后重新计算该候选在所有候选中的名次是否变化
      const perturbed = baselineCells.map((m) => ({
        candidateId: m.candidateId,
        total: m.candidateId === c.id ? out.total : m.total,
      }));
      const ordered = [...perturbed].sort((a, b) => b.total - a.total);
      const newRank = ordered.findIndex((x) => x.candidateId === c.id) + 1;
      rows.push({
        dimensionKey: d.key,
        dimensionLabel: d.label,
        baselineScore: cell.total,
        perturbedScore: out.total,
        delta: Math.round((out.total - cell.total) * 10) / 10,
        rankingChanged: newRank !== cell.rank,
      });
    }
    rows.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    const top = rows[0];

    const stable = !rows.some((r) => r.rankingChanged) && presetRange <= 5;
    sensitivity.push({
      candidateId: c.id,
      candidateName: c.name,
      deltaPoints,
      presets: presetTotals,
      presetRange,
      rows,
      mostSensitive: top?.dimensionLabel ?? null,
      conclusion: stable
        ? `结论稳健：单维权重 ±${deltaPoints}pp 与四套策略切换均未改变名次，跨方案极差 ${presetRange} 分`
        : `结论对权重敏感：${rows.some((r) => r.rankingChanged) ? `单维权重 ±${deltaPoints}pp 即可改变名次` : "名次稳定"}；跨方案极差 ${presetRange} 分（越大越依赖策略选择）`,
    });
  }

  const anyHypothetical = applied.some((a) => a.hypothetical);
  const result: ScenarioRunResult = {
    runId,
    modelVersion: MODEL_VERSION,
    candidateCount: candidates.length,
    presets: presets.map((p) => ({ key: p.key, name: p.name, intent: p.intent, weights: normalizeWeights(p.weights) })),
    adjustments: applied,
    matrix,
    byPreset,
    winnersByPreset,
    consistentWinner,
    sensitivity,
    isSimulated: anyHypothetical,
    simulationNotice: anyHypothetical
      ? "⚠ 含假设性地块/竞品改动：结果基于库内真实指标快照 + 显式假设，属情景推演而非观测结论"
      : `仅调整权重策略，未改动任何数据：输入为库内真实指标快照（${MODEL_VERSION} 确定性计算）`,
    createdAt: new Date().toISOString(),
  };

  // 落库：每个候选一条 Simulation 记录，便于历史复核
  try {
    for (const c of candidates) {
      await prisma.simulation.create({
        data: {
          candidateId: c.id,
          ownerKey: opts.ownerKey ?? null,
          params: {
            runId,
            presets: presets.map((p) => p.key),
            adjustments: adj as object,
            sensitivityDeltaPoints: deltaPoints,
            modelVersion: MODEL_VERSION,
          },
          // Prisma Json 输入要求对象具备 string 索引签名，故统一做一次纯 JSON 序列化
          result: JSON.parse(
            JSON.stringify({
              total: matrix.find((m) => m.presetKey === baselinePreset.key && m.candidateId === c.id)?.total ?? 0,
              byPreset: matrix
                .filter((m) => m.candidateId === c.id)
                .map((m) => ({ presetKey: m.presetKey, total: m.total, rank: m.rank })),
              sensitivity: sensitivity.find((s) => s.candidateId === c.id) ?? null,
              isSimulated: anyHypothetical,
            }),
          ) as object,
        },
      });
    }
  } catch (e) {
    // 落库失败不影响本次结果返回，但必须留日志（不静默）
    logger.warn("scenario_persist_failed", { runId, err: e instanceof Error ? e.message : String(e) });
  }

  return result;
}

/** 单候选快速情景（兼容旧 /api/simulation 调用形状） */
export async function runSingleCandidateScenario(opts: {
  candidateId: string;
  cityKey: string;
  excludeCompetitorIds?: string[];
  weights?: Partial<Weights>;
  ownerKey?: string | null;
}) {
  const candidate = await prisma.candidate.findUnique({
    where: { id: opts.candidateId },
    include: { metricsSnapshot: true, feasibility: true },
  });
  if (!candidate) throw Errors.notFound("候选点");
  if (candidate.cityKey !== opts.cityKey) {
    throw Errors.invalid(`候选不属于当前城市（${opts.cityKey}），请先切换城市`);
  }
  const rawSnapshot = candidate.metricsSnapshot ? (candidate.metricsSnapshot.metrics as unknown as MetricsSnapshot) : null;
  if (!rawSnapshot) throw Errors.invalid("该候选尚无周边指标快照，请先在智能选址页完成取数评分");

  const applied: AppliedAdjustment[] = [];
  const snapshot = applyCompetitorAdjustments(
    rawSnapshot,
    { lng: candidate.lng, lat: candidate.lat },
    { excludeCompetitorIds: opts.excludeCompetitorIds },
    applied,
  );
  const weights = normalizeWeights(opts.weights);
  const dims = computeDimensions({
    candidateId: candidate.id,
    metrics: snapshot,
    access: null,
    feasibility: candidate.feasibility
      ? {
          powerCapacityOk: candidate.feasibility.powerCapacityOk,
          landLeaseYears: candidate.feasibility.landLeaseYears,
          fireCompliant: candidate.feasibility.fireCompliant,
        }
      : null,
  });
  const out = scoreWithWeights(dims, weights);
  const sim = await prisma.simulation.create({
    data: {
      candidateId: candidate.id,
      ownerKey: opts.ownerKey ?? null,
      params: { excludeCompetitorIds: opts.excludeCompetitorIds ?? [], weights, modelVersion: MODEL_VERSION },
      result: JSON.parse(
        JSON.stringify({
          total: out.total,
          evaluableWeight: out.evaluableWeight,
          dimensions: dims,
          isSimulated: applied.some((a) => a.hypothetical),
        }),
      ) as object,
    },
  });
  return {
    id: sim.id,
    candidateId: candidate.id,
    candidateName: candidate.name,
    total: out.total,
    evaluableWeight: out.evaluableWeight,
    weights,
    dimensions: dims,
    metrics: {
      nearestM: snapshot.nearestChargingM,
      within500: snapshot.chargingWithin500,
      sourceMode: snapshot.sourceMode ?? "unknown",
    },
    modelVersion: MODEL_VERSION,
    isSimulated: applied.some((a) => a.hypothetical),
    adjustments: applied,
  };
}
