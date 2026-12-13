/**
 * V2.7 Phase 3 候选生命周期/匹配/对比测试（本地真实 PostgreSQL）。
 * 运行：npx tsx scripts/verify-v27-phase3.ts
 */
import { prisma } from "@/lib/prisma";
import { matchCandidates, finalizeCandidateLifecycle, getCandidateComparison, getCandidateHistory } from "@/services/candidate-lifecycle";

let pass = 0;
let fail = 0;
const ck = (n: string, ok: boolean, d = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "✓" : "✗"} ${n}${d ? ` — ${d}` : ""}`); };

const baseReq = {
  cityKey: "440300", cityName: "深圳市", districts: [], budgetWan: 100, targetCount: 3,
  facilityType: "charging_station", categories: ["residential"], radiusM: 1000, gridM: 500,
  constraints: [], notes: "phase3 test", sources: {}, missing: [], questions: [], updatedAt: new Date().toISOString(),
};

async function candidate(taskId: string, rank: number, name: string, lng: number, lat: number, score: number, cellM = 800) {
  return prisma.agentCandidate.create({
    data: {
      taskId, rank, name, cityAdcode: "440300", centerLng: lng, centerLat: lat, cellM,
      score, grade: score >= 60 ? "B" : "C", confidence: "low",
      metrics: { demandScore: score, supplyGapScore: 10, competitionScore: 5, nearestFacilityM: 100, facilityWithinRadius: 10 } as unknown as object,
      coverage: {} as unknown as object, competition: {} as unknown as object,
      strengths: ["测试"] as unknown as object, risks: ["测试风险"] as unknown as object, investigations: [] as unknown as object,
    },
  });
}

async function task(investigationId: string, revision: number, requirement = baseReq) {
  return prisma.agentTask.create({
    data: {
      investigationId, revision, rawInput: `V${revision}`, requirementVersion: revision,
      cityAdcode: "440300", requirement: requirement as unknown as object, status: "running",
    },
  });
}

async function main() {
  // 纯算法
  const p = [{ id: "p1", name: "同名", centerLng: 113.93, centerLat: 22.52, cellM: 800 }];
  const n = [{ id: "n1", name: "同名", centerLng: 113.9303, centerLat: 22.52, cellM: 800 }];
  const m = matchCandidates(p, n);
  ck("同位置候选自动匹配", m.length === 1 && m[0]!.status === "auto" && m[0]!.confidence >= 0.78, JSON.stringify(m[0]));
  const farSameName = matchCandidates(p, [{ id: "n2", name: "同名", centerLng: 114.5, centerLat: 22.9, cellM: 800 }]);
  ck("名称相同但距离远不匹配", farSameName.length === 0);
  const pending = matchCandidates(p, [{ id: "n3", name: "偏移", centerLng: 113.9318, centerLat: 22.52, cellM: 800 }]);
  ck("中等置信度进入待确认", pending.length === 1 && pending[0]!.status === "pending", JSON.stringify(pending[0]));
  const split = matchCandidates(
    [{ id: "p1", name: "A", centerLng: 113.93, centerLat: 22.52, cellM: 1000 }],
    [
      { id: "n1", name: "A1", centerLng: 113.9301, centerLat: 22.52, cellM: 1000 },
      { id: "n2", name: "A2", centerLng: 113.9302, centerLat: 22.52, cellM: 1000 },
    ],
  );
  ck("一个旧候选最多自动匹配一个新候选", split.length === 1, JSON.stringify(split));

  const session = await prisma.chatSession.create({ data: { title: "phase3-test" } });
  const inv = await prisma.investigation.create({ data: { title: "Phase3 测试", cityAdcode: "440300", cityName: "深圳市", rootRequirement: baseReq as unknown as object } });
  const inv2 = await prisma.investigation.create({ data: { title: "Phase3 隔离", cityAdcode: "440300", cityName: "深圳市", rootRequirement: baseReq as unknown as object } });
  const tasks: string[] = []; const candidates: string[] = [];
  try {
    const t1 = await task(inv.id, 1); tasks.push(t1.id);
    const a1 = await candidate(t1.id, 1, "候选 A", 113.93, 22.52, 50); candidates.push(a1.id);
    const b1 = await candidate(t1.id, 2, "候选 B", 114.05, 22.55, 60); candidates.push(b1.id);
    await prisma.agentDecision.create({ data: { taskId: t1.id, recommendedCandidateId: a1.id, rationale: "A", uncertainty: [] as unknown as object, evidenceIds: [] as unknown as object } });
    await prisma.agentEvidence.create({ data: { taskId: t1.id, kind: "data_quality", label: "q", source: "test", cityAdcode: "440300", summary: { level: "low", poiTotal: 100 } as unknown as object } });
    const f1 = await finalizeCandidateLifecycle(t1.id);
    const c1 = await prisma.agentCandidate.findMany({ where: { taskId: t1.id }, orderBy: { rank: "asc" } });
    ck("V1 建立候选身份", f1.newCandidates === 2 && c1.every((c) => c.candidateKey && c.lifecycle === "new"), JSON.stringify(c1.map((c) => [c.rank, c.candidateKey, c.lifecycle])));
    const keyA = c1[0]!.candidateKey!;
    const keyB = c1[1]!.candidateKey!;
    const again = await finalizeCandidateLifecycle(t1.id);
    ck("finalize 幂等", again.skipped === "already_finalized");

    const t2 = await task(inv.id, 2, { ...baseReq, budgetWan: 150 }); tasks.push(t2.id);
    const a2 = await candidate(t2.id, 1, "候选 A（偏移）", 113.9304, 22.5202, 70); candidates.push(a2.id);
    const c2 = await candidate(t2.id, 2, "候选 C", 113.95, 22.53, 55); candidates.push(c2.id);
    await prisma.agentDecision.create({ data: { taskId: t2.id, recommendedCandidateId: a2.id, rationale: "A2", uncertainty: [] as unknown as object, evidenceIds: [] as unknown as object } });
    await prisma.agentEvidence.create({ data: { taskId: t2.id, kind: "data_quality", label: "q", source: "test", cityAdcode: "440300", summary: { level: "low", poiTotal: 120 } as unknown as object } });
    await prisma.agentRequirementRevision.create({ data: { investigationId: inv.id, taskId: t2.id, revision: 2, previousRequirement: baseReq as unknown as object, currentRequirement: { ...baseReq, budgetWan: 150 } as unknown as object, changedFields: ["budgetWan"] as unknown as object, changeSummary: "预算 100→150" } });
    await finalizeCandidateLifecycle(t2.id);
    const v2 = await prisma.agentCandidate.findMany({ where: { taskId: t2.id }, orderBy: { rank: "asc" } });
    ck("相同候选跨版本保持 key", v2[0]!.candidateKey === keyA, `${v2[0]!.candidateKey} vs ${keyA}`);
    ck("偏移候选标记 changed", v2[0]!.lifecycle === "changed", v2[0]!.lifecycle ?? "");
    ck("新增候选 new", v2[1]!.lifecycle === "new" && v2[1]!.candidateKey !== keyA);
    const elim = await prisma.agentCandidate.findUnique({ where: { id: b1.id } });
    ck("旧候选行保留且身份淘汰", elim?.id === b1.id && (await prisma.candidateIdentity.findUnique({ where: { candidateKey: keyB } }))?.currentLifecycle === "eliminated");

    const t3 = await task(inv.id, 3); tasks.push(t3.id);
    const a3 = await candidate(t3.id, 1, "候选 A", 113.9304, 22.5202, 72); candidates.push(a3.id);
    const b3 = await candidate(t3.id, 2, "候选 B 回归", 114.05, 22.55, 65); candidates.push(b3.id);
    await prisma.agentDecision.create({ data: { taskId: t3.id, recommendedCandidateId: b3.id, rationale: "B3", uncertainty: [] as unknown as object, evidenceIds: [] as unknown as object } });
    await finalizeCandidateLifecycle(t3.id);
    const v3 = await prisma.agentCandidate.findMany({ where: { taskId: t3.id }, orderBy: { rank: "asc" } });
    ck("淘汰后重新出现 → reactivated", v3[1]!.candidateKey === keyB && v3[1]!.lifecycle === "reactivated", `${v3[1]!.candidateKey}/${v3[1]!.lifecycle}`);
    await prisma.agentTask.updateMany({ where: { id: { in: tasks }, status: "running" }, data: { status: "succeeded" } });
    const cmp = await getCandidateComparison(inv.id, "440300", t2.id, t3.id);
    ck("对比服务返回变化记录", cmp.hasPrevious && cmp.changes.length >= 2, JSON.stringify(cmp.summary));
    const hist = await getCandidateHistory(inv.id, "440300", keyB);
    ck("候选轨迹覆盖 V1/V3", hist.history.length >= 2, JSON.stringify(hist.history.map((h) => h.revision)));

    const other = await task(inv2.id, 1); tasks.push(other.id);
    const o = await candidate(other.id, 1, "候选 A", 113.9304, 22.5202, 70); candidates.push(o.id);
    await finalizeCandidateLifecycle(other.id);
    const oRow = await prisma.agentCandidate.findUnique({ where: { id: o.id } });
    ck("不同 Investigation 同坐标不共享 key", oRow?.candidateKey !== keyA, `${oRow?.candidateKey} vs ${keyA}`);
  } finally {
    await prisma.candidateMatch.deleteMany({ where: { investigationId: { in: [inv.id, inv2.id] } } });
    await prisma.candidateChange.deleteMany({ where: { investigationId: { in: [inv.id, inv2.id] } } });
    await prisma.agentCandidate.deleteMany({ where: { id: { in: candidates } } });
    await prisma.candidateIdentity.deleteMany({ where: { investigationId: { in: [inv.id, inv2.id] } } });
    await prisma.agentDecision.deleteMany({ where: { taskId: { in: tasks } } });
    await prisma.agentEvidence.deleteMany({ where: { taskId: { in: tasks } } });
    await prisma.agentTask.deleteMany({ where: { id: { in: tasks } } });
    await prisma.investigation.deleteMany({ where: { id: { in: [inv.id, inv2.id] } } });
    await prisma.chatSession.delete({ where: { id: session.id } }).catch(() => undefined);
  }
  console.log(`\n== Phase3 候选生命周期：通过 ${pass}，失败 ${fail} ==`);
  if (fail > 0) process.exitCode = 1;
}

void main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
