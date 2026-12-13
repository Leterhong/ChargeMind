import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { haversineM, isValidLngLat } from "@/lib/spatial-engine/geo";

/**
 * V2.7 Phase 3：候选区域稳定身份 / 跨版本匹配 / 生命周期 / 变化。
 *
 * 设计约束：
 * - 身份只在同一 Investigation 内匹配；不跨调查按坐标合并；
 * - 名称不参与身份判定；
 * - 高置信度自动沿用 candidateKey；中置信度新 key + pending_review；低置信度新 key；
 * - 旧候选/旧证据/旧报告不覆盖；
 * - 历史候选 candidateKey=null，保守不回填；
 * - 模型不参与匹配与状态计算。
 */

export type CandidateLifecycle = "new" | "active" | "changed" | "eliminated" | "reactivated" | "pending_review";

export interface SpatialCandidate {
  id: string;
  name: string;
  centerLng: number;
  centerLat: number;
  cellM: number;
  districtName?: string | null;
}

export interface CandidateMatchResult {
  fromId: string;
  toId: string;
  confidence: number;
  status: "auto" | "pending";
  distanceM: number;
  overlapRatio: number;
  distanceScore: number;
  overlapScore: number;
  cellScore: number;
}

function cellsBounds(c: SpatialCandidate): { minLng: number; minLat: number; maxLng: number; maxLat: number; widthM: number; heightM: number } | null {
  if (!isValidLngLat({ lng: c.centerLng, lat: c.centerLat }) || !(c.cellM > 0)) return null;
  const dLat = c.cellM / 2 / 111320;
  const dLng = c.cellM / 2 / (111320 * Math.max(0.05, Math.cos((c.centerLat * Math.PI) / 180)));
  return {
    minLng: c.centerLng - dLng,
    minLat: c.centerLat - dLat,
    maxLng: c.centerLng + dLng,
    maxLat: c.centerLat + dLat,
    widthM: c.cellM,
    heightM: c.cellM,
  };
}

/** 确定性正方形候选匹配。名称不参与；一对一贪心，防止旧候选被多个新候选重复使用。 */
export function matchCandidates(prev: SpatialCandidate[], next: SpatialCandidate[]): CandidateMatchResult[] {
  const prevValid = prev.filter((c) => cellsBounds(c));
  const nextValid = next.filter((c) => cellsBounds(c));
  const pairs: CandidateMatchResult[] = [];
  for (const n of nextValid) {
    for (const p of prevValid) {
      const distanceM = haversineM({ lng: p.centerLng, lat: p.centerLat }, { lng: n.centerLng, lat: n.centerLat });
      const threshold = Math.max(300, Math.max(p.cellM, n.cellM) * 0.75);
      if (distanceM > threshold) continue;
      const a = cellsBounds(p)!;
      const b = cellsBounds(n)!;
      const iw = Math.max(0, Math.min(a.maxLng, b.maxLng) - Math.max(a.minLng, b.minLng));
      const ih = Math.max(0, Math.min(a.maxLat, b.maxLat) - Math.max(a.minLat, b.minLat));
      const interM2 = iw * 111320 * Math.cos((n.centerLat * Math.PI) / 180) * ih * 111320;
      const minArea = Math.min(a.widthM * a.heightM, b.widthM * b.heightM);
      const overlapRatio = minArea > 0 ? Math.min(1, interM2 / minArea) : 0;
      const distanceScore = Math.max(0, 1 - distanceM / threshold);
      const cellScore = Math.max(0, 1 - Math.abs(p.cellM - n.cellM) / Math.max(p.cellM, n.cellM));
      const districtBonus = p.districtName && n.districtName && p.districtName === n.districtName ? 0.03 : 0;
      const confidence = Math.min(1, 0.55 * distanceScore + 0.3 * overlapRatio + 0.15 * cellScore + districtBonus);
      if (confidence < 0.55) continue;
      pairs.push({
        fromId: p.id,
        toId: n.id,
        confidence: Number(confidence.toFixed(4)),
        status: confidence >= 0.78 ? "auto" : "pending",
        distanceM: Number(distanceM.toFixed(1)),
        overlapRatio: Number(overlapRatio.toFixed(4)),
        distanceScore: Number(distanceScore.toFixed(4)),
        overlapScore: Number(overlapRatio.toFixed(4)),
        cellScore: Number(cellScore.toFixed(4)),
      });
    }
  }
  pairs.sort((a, b) => b.confidence - a.confidence);
  const usedFrom = new Set<string>();
  const usedTo = new Set<string>();
  const chosen: CandidateMatchResult[] = [];
  for (const p of pairs) {
    if (usedFrom.has(p.fromId) || usedTo.has(p.toId)) continue;
    usedFrom.add(p.fromId);
    usedTo.add(p.toId);
    chosen.push(p);
  }
  return chosen;
}

function keyFor(investigationId: string, c: SpatialCandidate): string {
  const hash = createHash("sha1")
    .update(`${investigationId}|${c.centerLng.toFixed(5)}|${c.centerLat.toFixed(5)}|${Math.round(c.cellM)}`)
    .digest("hex")
    .slice(0, 10)
    .toUpperCase();
  return `CK-${investigationId.slice(0, 8).toUpperCase()}-${hash}`;
}

function snapshot(c: {
  id: string;
  candidateKey: string | null;
  rank: number;
  name: string;
  centerLng: number;
  centerLat: number;
  cellM: number;
  score: number;
  grade: string;
  confidence: string;
  metrics: unknown;
  coverage: unknown;
  competition: unknown;
  strengths: unknown;
  risks: unknown;
  aiJudgement: unknown;
  evidenceId: string | null;
  districtName: string | null;
}) {
  return {
    candidateId: c.id,
    candidateKey: c.candidateKey,
    rank: c.rank,
    name: c.name,
    centerLng: c.centerLng,
    centerLat: c.centerLat,
    cellM: c.cellM,
    score: c.score,
    grade: c.grade,
    confidence: c.confidence,
    metrics: c.metrics,
    coverage: c.coverage,
    competition: c.competition,
    strengths: c.strengths,
    risks: c.risks,
    aiJudgement: c.aiJudgement,
    evidenceId: c.evidenceId,
    districtName: c.districtName,
  };
}

function jsonEq(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function diffFields(before: ReturnType<typeof snapshot> | null, after: ReturnType<typeof snapshot>) {
  const fields: Record<string, { before: unknown; after: unknown; delta?: number }> = {};
  if (!before) return fields;
  if (before.score !== after.score) fields.score = { before: before.score, after: after.score, delta: Number((after.score - before.score).toFixed(2)) };
  if (before.grade !== after.grade) fields.grade = { before: before.grade, after: after.grade };
  if (before.confidence !== after.confidence) fields.confidence = { before: before.confidence, after: after.confidence };
  if (!jsonEq(before.metrics, after.metrics)) fields.metrics = { before: before.metrics, after: after.metrics };
  if (!jsonEq(before.risks, after.risks)) fields.risks = { before: before.risks, after: after.risks };
  if (!jsonEq(before.strengths, after.strengths)) fields.strengths = { before: before.strengths, after: after.strengths };
  if (!jsonEq(before.aiJudgement, after.aiJudgement)) fields.aiJudgement = { before: before.aiJudgement, after: after.aiJudgement };
  if (!jsonEq(before.coverage, after.coverage)) fields.coverage = { before: before.coverage, after: after.coverage };
  if (!jsonEq(before.competition, after.competition)) fields.competition = { before: before.competition, after: after.competition };
  return fields;
}

function changeSummary(type: string, fields: Record<string, { before: unknown; after: unknown; delta?: number }>, name: string): string {
  if (type === "new") return `新增候选：${name}`;
  if (type === "eliminated") return `本版本淘汰候选：${name}`;
  if (type === "pending_review") return `候选匹配待确认：${name}`;
  const parts: string[] = [];
  if (fields.score) parts.push(`机会分 ${fields.score.before} → ${fields.score.after}（${fields.score.delta! >= 0 ? "+" : ""}${fields.score.delta}）`);
  if (fields.grade) parts.push(`等级 ${fields.grade.before} → ${fields.grade.after}`);
  if (fields.metrics) parts.push("指标结构变化");
  if (fields.risks) parts.push("风险变化");
  if (fields.aiJudgement) parts.push("模型研判变化");
  return `${type === "reactivated" ? "重新激活" : type === "changed" ? "持续候选（有变化）" : "持续候选"}：${name}${parts.length ? `；${parts.join("；")}` : ""}`;
}

function qualityLevel(evidence: Array<{ kind: string; summary: unknown }>): string | null {
  const q = evidence.find((e) => e.kind === "data_quality")?.summary as { level?: string } | null;
  return q?.level ?? null;
}

function algorithmVersions(evidence: Array<{ algorithmVersion: string | null }>): string[] {
  return [...new Set(evidence.map((e) => e.algorithmVersion).filter((x): x is string => Boolean(x)))].sort();
}

function classifyCause(input: {
  changedFields: string[];
  prevFingerprint: string | null;
  fingerprint: string | null;
  prevQuality: string | null;
  quality: string | null;
  prevAlgorithms: string[];
  algorithms: string[];
  prevMode: string;
  mode: string;
  prevModel: string | null;
  model: string | null;
}): { cause: string; confidence: "high" | "medium" | "low" } {
  const reqChanged = input.changedFields.length > 0;
  const dataChanged = Boolean(input.prevFingerprint && input.fingerprint && input.prevFingerprint !== input.fingerprint);
  const qualityChanged = Boolean(input.prevQuality !== input.quality);
  const algoChanged = JSON.stringify(input.prevAlgorithms) !== JSON.stringify(input.algorithms);
  const modelChanged = input.prevMode !== input.mode || input.prevModel !== input.model;
  const factors = [reqChanged, dataChanged, qualityChanged, algoChanged, modelChanged].filter(Boolean).length;
  if (factors === 0) return { cause: "unknown", confidence: "low" };
  if (factors > 1) return { cause: "mixed", confidence: "medium" };
  if (reqChanged) return { cause: "requirement", confidence: "high" };
  if (dataChanged) return { cause: "data", confidence: "high" };
  if (qualityChanged) return { cause: "quality", confidence: "medium" };
  if (algoChanged) return { cause: "algorithm", confidence: "high" };
  if (modelChanged) return { cause: "model", confidence: "medium" };
  return { cause: "unknown", confidence: "low" };
}

/** 清空某任务生成的匹配/变化（重试/取消前调用），历史版本不动。 */
export async function clearCandidateLifecycleForTask(taskId: string): Promise<void> {
  await prisma.$transaction([
    prisma.candidateMatch.deleteMany({ where: { OR: [{ toTaskId: taskId }, { fromTaskId: taskId }] } }),
    prisma.candidateChange.deleteMany({ where: { OR: [{ toTaskId: taskId }, { fromTaskId: taskId }] } }),
    prisma.candidateIdentity.deleteMany({ where: { firstTaskId: taskId, candidates: { none: {} } } }),
  ]);
}

/** 任务成功后计算候选身份/生命周期；幂等。 */
export async function finalizeCandidateLifecycle(taskId: string): Promise<{ skipped?: string; changes: number; newCandidates: number; matched: number; eliminated: number }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "AgentTask" WHERE id = ${taskId} FOR UPDATE`;
    const task = await tx.agentTask.findUnique({
      where: { id: taskId },
      include: {
        candidates: { orderBy: { rank: "asc" } },
        decision: true,
        evidence: true,
        requirementRevision: true,
      },
    });
    if (!task) throw Errors.notFound("智能体任务");
    if (!task.investigationId || task.revision <= 0) return { skipped: "legacy_task", changes: 0, newCandidates: 0, matched: 0, eliminated: 0 };
    if (task.candidates.length > 0 && task.candidates.every((c) => c.candidateKey)) {
      return { skipped: "already_finalized", changes: 0, newCandidates: 0, matched: 0, eliminated: 0 };
    }
    if (task.status !== "succeeded" && task.status !== "running") return { skipped: "not_success", changes: 0, newCandidates: 0, matched: 0, eliminated: 0 };

    const prevTask = await tx.agentTask.findFirst({
      where: { investigationId: task.investigationId, revision: { lt: task.revision }, candidates: { some: {} } },
      orderBy: { revision: "desc" },
      include: { candidates: { orderBy: { rank: "asc" } }, decision: true, evidence: true },
    });

    const evidence = task.evidence;
    const quality = qualityLevel(evidence);
    const algorithms = algorithmVersions(evidence);
    const prevQuality = prevTask ? qualityLevel(prevTask.evidence) : null;
    const prevAlgorithms = prevTask ? algorithmVersions(prevTask.evidence) : [];
    const fingerprint = createHash("sha1")
      .update(JSON.stringify({ city: task.cityAdcode, fingerprint: (evidence.find((e) => e.kind === "data_quality")?.summary ?? null), algorithms }))
      .digest("hex");
    const prevFingerprint = prevTask
      ? createHash("sha1")
          .update(JSON.stringify({ city: prevTask.cityAdcode, fingerprint: (prevTask.evidence.find((e) => e.kind === "data_quality")?.summary ?? null), algorithms: prevAlgorithms }))
          .digest("hex")
      : null;
    await tx.agentTask.update({ where: { id: taskId }, data: { dataFingerprint: fingerprint } });

    const changedFields = (task.requirementRevision?.changedFields as string[] | undefined) ?? [];
    const cause = classifyCause({
      changedFields,
      prevFingerprint,
      fingerprint,
      prevQuality,
      quality,
      prevAlgorithms,
      algorithms,
      prevMode: prevTask?.mode ?? "unknown",
      mode: task.mode,
      prevModel: prevTask?.modelConfigId ?? null,
      model: task.modelConfigId ?? null,
    });

    // 匹配池取“每个 candidateKey 最近一次出现的候选”（含已淘汰身份），
    // 这样 V1 出现 → V2 消失 → V3 再出现时可以正确 reactivated；不会因为只看上一版而丢失。
    const priorTasks = await tx.agentTask.findMany({
      where: { investigationId: task.investigationId, revision: { lt: task.revision } },
      orderBy: { revision: "desc" },
      select: { id: true, revision: true, candidates: { orderBy: { rank: "asc" } } },
    });
    const priorByKey = new Map<string, (typeof priorTasks)[number]["candidates"][number] & { fromTaskId: string }>();
    for (const t of priorTasks) {
      for (const c of t.candidates) {
        if (!c.candidateKey || !c.identityId || priorByKey.has(c.candidateKey)) continue;
        priorByKey.set(c.candidateKey, { ...c, fromTaskId: t.id });
      }
    }
    const prevCandidates = [...priorByKey.values()];
    const spatialPrev: SpatialCandidate[] = prevCandidates.map((c) => ({
      id: c.id, name: c.name, centerLng: c.centerLng, centerLat: c.centerLat, cellM: c.cellM, districtName: c.districtName,
    }));
    const spatialNext: SpatialCandidate[] = task.candidates.map((c) => ({
      id: c.id, name: c.name, centerLng: c.centerLng, centerLat: c.centerLat, cellM: c.cellM, districtName: c.districtName,
    }));
    const matches = matchCandidates(spatialPrev, spatialNext);
    const matchByTo = new Map(matches.map((m) => [m.toId, m]));
    const matchedFrom = new Set(matches.map((m) => m.fromId));
    const prevDecisionKey = prevTask?.decision?.recommendedCandidateId
      ? prevCandidates.find((c) => c.id === prevTask.decision!.recommendedCandidateId)?.candidateKey ?? null
      : null;
    let currentDecisionKey: string | null = null;

    let newCandidates = 0;
    let matched = 0;
    let changes = 0;

    for (const c of task.candidates) {
      const m = matchByTo.get(c.id);
      const prev = m ? prevCandidates.find((p) => p.id === m.fromId) : null;
      let candidateKey: string;
      let identityId: string;
      let lifecycle: CandidateLifecycle;
      let matchStatus: string;
      let confidence: number | null = null;

      if (m && m.status === "auto" && prev?.candidateKey && prev.identityId) {
        candidateKey = prev.candidateKey;
        identityId = prev.identityId;
        const identity = await tx.candidateIdentity.findUnique({ where: { id: identityId } });
        const beforeSnap = snapshot(prev);
        const afterSnap = snapshot({ ...c, candidateKey });
        const fields = diffFields(beforeSnap, afterSnap);
        lifecycle = identity?.currentLifecycle === "eliminated" ? "reactivated" : identity?.currentLifecycle === "pending_review" ? "pending_review" : Object.keys(fields).length > 0 ? "changed" : "active";
        matchStatus = "matched";
        confidence = m.confidence;
        await tx.agentCandidate.update({ where: { id: c.id }, data: { candidateKey, identityId, lifecycle, matchConfidence: confidence, matchStatus } });
        await tx.candidateIdentity.update({ where: { id: identityId }, data: { currentLifecycle: lifecycle, lastTaskId: taskId, lastRevision: task.revision } });
        await tx.candidateMatch.create({
          data: {
            investigationId: task.investigationId, fromTaskId: prev!.fromTaskId, toTaskId: taskId,
            fromCandidateId: prev!.id, toCandidateId: c.id, candidateKey, confidence, status: "auto",
            distanceM: m.distanceM, overlapRatio: m.overlapRatio,
            details: { distanceScore: m.distanceScore, overlapScore: m.overlapScore, cellScore: m.cellScore, nameIgnored: true, method: "spatial_square_v1" } as unknown as object,
          },
        });
        await tx.candidateChange.create({
          data: {
            investigationId: task.investigationId, candidateKey, fromTaskId: prev!.fromTaskId, toTaskId: taskId,
            changeType: lifecycle, before: beforeSnap as unknown as object, after: afterSnap as unknown as object,
            fields: fields as unknown as object, summary: changeSummary(lifecycle, fields, c.name),
            cause: cause.cause, causeConfidence: cause.confidence,
            decisionImpact: "unknown", evidenceIds: (c.evidenceId ? [c.evidenceId] : []) as unknown as object,
          },
        });
        matched += 1;
        changes += 1;
      } else {
        candidateKey = keyFor(task.investigationId, { id: c.id, name: c.name, centerLng: c.centerLng, centerLat: c.centerLat, cellM: c.cellM });
        // 理论上同一位置 key 相同；若历史已存在则沿用
        const existing = await tx.candidateIdentity.findUnique({ where: { candidateKey } });
        const identity = existing ?? (await tx.candidateIdentity.create({
          data: { investigationId: task.investigationId, candidateKey, currentLifecycle: m?.status === "pending" ? "pending_review" : "new", firstTaskId: taskId, firstRevision: task.revision, lastTaskId: taskId, lastRevision: task.revision },
        }));
        identityId = identity.id;
        lifecycle = m?.status === "pending" ? "pending_review" : "new";
        matchStatus = m?.status === "pending" ? "pending" : "new";
        confidence = m?.confidence ?? null;
        await tx.agentCandidate.update({ where: { id: c.id }, data: { candidateKey, identityId, lifecycle, matchConfidence: confidence, matchStatus } });
        await tx.candidateIdentity.update({ where: { id: identityId }, data: { currentLifecycle: lifecycle, lastTaskId: taskId, lastRevision: task.revision } });
        if (m && prev && prev.identityId) {
          await tx.candidateMatch.create({
            data: { investigationId: task.investigationId, fromTaskId: prev.fromTaskId, toTaskId: taskId, fromCandidateId: prev.id, toCandidateId: c.id, candidateKey, confidence: m.confidence, status: "pending", distanceM: m.distanceM, overlapRatio: m.overlapRatio, details: { reroutedToNewKey: true, method: "spatial_square_v1" } as unknown as object },
          });
          await tx.candidateIdentity.update({ where: { id: prev.identityId }, data: { currentLifecycle: "pending_review" } });
        }
        await tx.candidateChange.create({
          data: {
            investigationId: task.investigationId, candidateKey: candidateKey as string, fromTaskId: prevTask?.id, toTaskId: taskId,
            changeType: lifecycle, after: snapshot({ ...c, candidateKey }) as unknown as object,
            fields: {} as unknown as object,
            summary: lifecycle === "pending_review" ? `待确认匹配：${c.name}` : `新增候选：${c.name}`,
            cause: cause.cause, causeConfidence: cause.confidence, decisionImpact: "unknown",
            evidenceIds: (c.evidenceId ? [c.evidenceId] : []) as unknown as object,
          } as never,
        });
        newCandidates += 1;
        changes += 1;
      }
      if (task.decision?.recommendedCandidateId === c.id) currentDecisionKey = candidateKey;
    }

    // 上一版未被匹配的身份：淘汰（旧候选行保留，不覆盖）
    let eliminated = 0;
    for (const p of prevCandidates) {
      if (matchedFrom.has(p.id) || !p.candidateKey || !p.identityId) continue;
      const identity = await tx.candidateIdentity.findUnique({ where: { id: p.identityId } });
      if (!identity || identity.currentLifecycle === "eliminated") continue;
      await tx.candidateIdentity.update({ where: { id: p.identityId }, data: { currentLifecycle: "eliminated", lastTaskId: taskId, lastRevision: task.revision } });
      await tx.candidateChange.create({
        data: {
          investigationId: task.investigationId, candidateKey: p.candidateKey, fromTaskId: prevTask!.id, toTaskId: taskId,
          changeType: "eliminated", before: snapshot(p) as unknown as object,
          fields: {} as unknown as object, summary: `本版本淘汰候选：${p.name}`,
          cause: cause.cause, causeConfidence: cause.confidence, decisionImpact: "unknown",
          evidenceIds: (p.evidenceId ? [p.evidenceId] : []) as unknown as object,
        } as never,
      });
      eliminated += 1;
      changes += 1;
    }

    // 决策影响：推荐 key 是否变化
    const decisionImpact = currentDecisionKey && prevDecisionKey ? (currentDecisionKey === prevDecisionKey ? "unchanged" : "affects_decision") : "unknown";
    if (decisionImpact !== "unknown") {
      await tx.candidateChange.updateMany({ where: { toTaskId: taskId }, data: { decisionImpact } });
    }

    return { changes, newCandidates, matched, eliminated };
  }, { timeout: 30000 });
}

export interface CandidateComparison {
  investigationId: string;
  fromTask: { id: string; revision: number; status: string; rawInput: string | null; requirement: unknown } | null;
  toTask: { id: string; revision: number; status: string; rawInput: string | null; requirement: unknown };
  hasPrevious: boolean;
  hasIdentity: boolean;
  summary: Record<string, number>;
  changes: Array<{
    id: string; candidateKey: string; changeType: string; before: unknown; after: unknown; fields: unknown;
    summary: string; cause: string; causeConfidence: string; decisionImpact: string; evidenceIds: unknown;
  }>;
  candidates: Array<{
    candidateKey: string; candidateId: string; name: string; lifecycle: string; score: number; grade: string;
    centerLng: number; centerLat: number; cellM: number; changeType: string | null; summary: string | null;
  }>;
  note: string;
}

export async function getCandidateComparison(investigationId: string, cityAdcode: string, fromTaskId?: string, toTaskId?: string): Promise<CandidateComparison> {
  const inv = await prisma.investigation.findUnique({ where: { id: investigationId } });
  if (!inv) throw Errors.notFound("投资调查");
  if (inv.cityAdcode !== cityAdcode) throw Errors.forbidden("调查不属于当前城市");
  const tasks = await prisma.agentTask.findMany({
    where: { investigationId, status: "succeeded" },
    orderBy: { revision: "asc" },
    select: { id: true, revision: true, status: true, rawInput: true, requirement: true },
  });
  if (tasks.length === 0) throw Errors.invalid("该调查没有成功版本可对比");
  const to = tasks.find((t) => t.id === toTaskId) ?? tasks[tasks.length - 1]!;
  const from = tasks.find((t) => t.id === fromTaskId) ?? [...tasks].reverse().find((t) => t.revision < to.revision) ?? null;

  const [currentCandidates, changes] = await Promise.all([
    prisma.agentCandidate.findMany({ where: { taskId: to.id }, orderBy: { rank: "asc" } }),
    prisma.candidateChange.findMany({ where: { toTaskId: to.id }, orderBy: { createdAt: "asc" } }),
  ]);
  const hasIdentity = currentCandidates.length > 0 && currentCandidates.every((c) => Boolean(c.candidateKey));
  const summary: Record<string, number> = { new: 0, active: 0, changed: 0, eliminated: 0, reactivated: 0, pending_review: 0 };
  for (const c of changes) if (c.changeType in summary) summary[c.changeType]! += 1;
  const changeByKey = new Map(changes.map((c) => [c.candidateKey, c]));
  const candidates = currentCandidates.map((c) => {
    const ch = c.candidateKey ? changeByKey.get(c.candidateKey) : undefined;
    return {
      candidateKey: c.candidateKey ?? "",
      candidateId: c.id, name: c.name, lifecycle: c.lifecycle ?? "unknown",
      score: c.score, grade: c.grade, centerLng: c.centerLng, centerLat: c.centerLat, cellM: c.cellM,
      changeType: ch?.changeType ?? null, summary: ch?.summary ?? null,
    };
  });
  return {
    investigationId,
    fromTask: from,
    toTask: to,
    hasPrevious: Boolean(from),
    hasIdentity,
    summary,
    changes: changes.map((c) => ({
      id: c.id, candidateKey: c.candidateKey, changeType: c.changeType, before: c.before, after: c.after,
      fields: c.fields, summary: c.summary, cause: c.cause, causeConfidence: c.causeConfidence,
      decisionImpact: c.decisionImpact, evidenceIds: c.evidenceIds,
    })),
    candidates,
    note: hasIdentity ? "候选身份按同一调查内的空间匹配生成；名称不参与身份判定。" : "历史版本没有 candidateKey，系统不猜测回填，无法生成对比。",
  };
}

export async function getCandidateHistory(investigationId: string, cityAdcode: string, candidateKey: string) {
  const inv = await prisma.investigation.findUnique({ where: { id: investigationId } });
  if (!inv) throw Errors.notFound("投资调查");
  if (inv.cityAdcode !== cityAdcode) throw Errors.forbidden("调查不属于当前城市");
  const rows = await prisma.agentCandidate.findMany({
    where: { candidateKey, task: { investigationId } },
    include: { task: { select: { id: true, revision: true, status: true, createdAt: true } } },
    orderBy: { task: { revision: "asc" } },
  });
  const changes = await prisma.candidateChange.findMany({ where: { investigationId, candidateKey }, orderBy: { createdAt: "asc" } });
  return {
    candidateKey,
    history: rows.map((c) => ({
      taskId: c.task.id, revision: c.task.revision, status: c.task.status, createdAt: c.task.createdAt,
      candidateId: c.id, lifecycle: c.lifecycle, score: c.score, grade: c.grade, confidence: c.confidence,
      metrics: c.metrics, risks: c.risks, evidenceId: c.evidenceId,
    })),
    changes: changes.map((c) => ({ id: c.id, fromTaskId: c.fromTaskId, toTaskId: c.toTaskId, changeType: c.changeType, summary: c.summary, cause: c.cause, causeConfidence: c.causeConfidence, fields: c.fields, before: c.before, after: c.after })),
  };
}

/** 报告只读取已计算的对比，不在报告阶段重新匹配。 */
export async function getCandidateChangesForTask(taskId: string) {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { investigationId: true, revision: true } });
  if (!task?.investigationId) return { hasPrevious: false, changes: [] as Array<Record<string, unknown>>, summary: {} as Record<string, number> };
  const changes = await prisma.candidateChange.findMany({ where: { toTaskId: taskId }, orderBy: { createdAt: "asc" } });
  const prev = await prisma.agentTask.findFirst({ where: { investigationId: task.investigationId, revision: { lt: task.revision }, candidates: { some: {} } }, orderBy: { revision: "desc" }, select: { id: true, revision: true } });
  const summary: Record<string, number> = {};
  for (const c of changes) summary[c.changeType] = (summary[c.changeType] ?? 0) + 1;
  return { hasPrevious: Boolean(prev), previousRevision: prev?.revision ?? null, changes, summary };
}
