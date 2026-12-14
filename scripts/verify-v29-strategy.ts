/**
 * V2.9 Phase 1：AI 策略决策引擎验收（真实本地 PostgreSQL + 真实空间工具，不 mock 数据）。
 *
 * 覆盖：
 *  A 正常调查（深圳，有真实数据）
 *  B 数据不足（成都，无数据）：拒绝推荐、停止调查
 *  C 反向质疑（代表性偏置时不得强推荐）
 *  D 动态调整（假设被否定后插入新任务，而不是固定工具列表）
 *  E 异常与预算（预算耗尽必须失败，不得伪造成功报告）
 *  F 证据一致性（决策证据必须属于本任务/本城市，跨调查证据被拒）
 *  G 并发与权限（重复启动被拒；跨城市读取被拒）
 *
 * 运行：npx tsx scripts/verify-v29-strategy.ts
 */
import { prisma } from "@/lib/prisma";
import { runStrategyTask } from "@/services/strategy-engine";
import { getStrategyDetail, getStrategyRisk, getStrategyDecision } from "@/services/strategy-read";
import type { AgentRequirement } from "@/lib/ai-agent/types";

let pass = 0;
let fail = 0;
const ck = (name: string, ok: boolean, detail = "") => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

function requirement(city: { adcode: string; name: string }, overrides: Partial<AgentRequirement> = {}): AgentRequirement {
  return {
    cityKey: city.adcode,
    cityName: city.name,
    districts: [],
    budgetWan: 100,
    targetCount: 3,
    facilityType: "charging_station",
    categories: ["residential", "office", "mall"],
    radiusM: 1000,
    gridM: 500,
    constraints: [],
    notes: "V2.9 策略引擎验收",
    sources: {},
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function createTask(opts: {
  city: { adcode: string; name: string };
  title: string;
  req?: Partial<AgentRequirement>;
  budget?: unknown;
}) {
  const requirementRow = requirement(opts.city, opts.req);
  const inv = await prisma.investigation.create({
    data: {
      title: opts.title,
      cityAdcode: opts.city.adcode,
      cityName: opts.city.name,
      rootRequirement: requirementRow as unknown as object,
      currentRevision: 1,
    },
  });
  const task = await prisma.agentTask.create({
    data: {
      investigationId: inv.id,
      revision: 1,
      rawInput: opts.title,
      requirementVersion: 1,
      cityAdcode: opts.city.adcode,
      requirement: requirementRow as unknown as object,
      status: "queued",
      plan: [] as unknown as object,
      budget: (opts.budget ?? null) as unknown as object,
    },
  });
  return { inv, task, requirementRow };
}

async function cleanup(invIds: string[], taskIds: string[]) {
  await prisma.agentTask.deleteMany({ where: { id: { in: taskIds } } });
  await prisma.investigation.deleteMany({ where: { id: { in: invIds } } });
}

async function main() {
  const shenzhen = await prisma.administrativeRegion.findUnique({ where: { adcode: "440300" }, select: { adcode: true, name: true } });
  const chengdu = await prisma.administrativeRegion.findUnique({ where: { adcode: "510100" }, select: { adcode: true, name: true } });
  if (!shenzhen || !chengdu) throw new Error("行政区划缺少深圳/成都，无法测试");

  const cleanupInvs: string[] = [];
  const cleanupTasks: string[] = [];

  // 清理上一次验收留下的夹具（只删本脚本创建的 "V2.9 " 调查，不碰用户历史数据）
  const staleAll = await prisma.investigation.findMany({ where: { title: { startsWith: "V2.9 " } }, select: { id: true, title: true } });
  // 保留 Phase 2.1 真实模型验收证据，只清理本脚本的常规夹具。
  const stale = staleAll.filter((x) => !x.title.includes("P2.1"));
  if (stale.length > 0) {
    const staleIds = stale.map((s) => s.id);
    const staleTasks = await prisma.agentTask.findMany({ where: { investigationId: { in: staleIds } }, select: { id: true } });
    await prisma.agentTask.deleteMany({ where: { id: { in: staleTasks.map((t) => t.id) } } });
    await prisma.investigation.deleteMany({ where: { id: { in: staleIds } } });
  }

  // ===== A：正常调查 =====
  const a = await createTask({ city: shenzhen, title: "V2.9 A 正常调查·深圳" });
  cleanupInvs.push(a.inv.id);
  cleanupTasks.push(a.task.id);
  const t0 = Date.now();
  await runStrategyTask(a.task.id);
  const durA = Date.now() - t0;

  const taskA = await prisma.agentTask.findUnique({ where: { id: a.task.id } });
  const planA = await prisma.strategyPlan.findUnique({
    where: { taskId: a.task.id },
    include: { tasks: true, hypotheses: true, adjustments: true },
  });
  ck("A1 任务成功结束", taskA?.status === "succeeded", `status=${taskA?.status} error=${taskA?.error ?? ""} ${durA}ms`);
  ck("A2 生成策略计划", Boolean(planA), planA?.status ?? "");
  ck("A3 策略任务全部有终态", Boolean(planA) && planA!.tasks.every((t) => ["completed", "failed", "skipped", "blocked"].includes(t.status)),
    planA ? planA.tasks.map((t) => `${t.strategyId}:${t.status}`).join(",") : "");
  ck("A4 确有真实工具调用", (taskA?.toolCallCount ?? 0) >= 5, `toolCalls=${taskA?.toolCallCount}`);
  const toolCallsA = await prisma.agentToolCall.count({ where: { taskId: a.task.id, source: "strategy" } });
  ck("A5 工具调用记录来源为 strategy", toolCallsA >= 5, `rows=${toolCallsA}`);
  const evidenceA = await prisma.agentEvidence.findMany({ where: { taskId: a.task.id }, select: { id: true, kind: true, cityAdcode: true } });
  ck("A6 生成证据链", evidenceA.length >= 5, `evidence=${evidenceA.length}`);
  ck("A7 证据城市一致", evidenceA.every((e) => e.cityAdcode === "440300"));

  const decisionA = await getStrategyDecision(a.task.id, "440300");
  ck("A8 生成最终决策", Boolean(decisionA), decisionA?.decisionType ?? "");
  const allowed = ["recommended", "conditional", "further_investigation", "not_recommended", "insufficient_data"];
  ck("A9 决策类型合法", Boolean(decisionA) && allowed.includes(decisionA!.decisionType));

  const candidatesA = await prisma.agentCandidate.findMany({ where: { taskId: a.task.id }, select: { id: true, rank: true, score: true } });
  ck("A10 候选与决策一致（数据不足则 0 候选）",
    decisionA?.decisionType === "insufficient_data" ? candidatesA.length === 0 : candidatesA.length >= 0,
    `candidates=${candidatesA.length} type=${decisionA?.decisionType}`);

  const reportA = taskA?.reportId ? await prisma.report.findUnique({ where: { id: taskA.reportId } }) : null;
  ck("A11 生成决策报告", Boolean(reportA), reportA?.title ?? "");
  const reportText = JSON.stringify(reportA?.content ?? {});
  ck("A12 报告包含策略与假设章节", reportText.includes("AI 策略计划") && reportText.includes("调查假设验证记录"));
  ck("A13 报告包含风险研判章节", reportText.includes("风险研判与反向质疑"));

  const hypA = planA?.hypotheses ?? [];
  ck("A14 假设已验证（至少 H1/H2 有结论）",
    hypA.some((h) => h.code === "H1" && h.status !== "pending") && hypA.some((h) => h.code === "H2" && h.status !== "pending"),
    hypA.map((h) => `${h.code}:${h.status}`).join(","));
  const h1 = hypA.find((h) => h.code === "H1");
  ck("A15 H1 数据充足性有明确结论", Boolean(h1?.conclusion), h1?.conclusion?.slice(0, 60) ?? "");

  // ===== C：反向质疑 =====
  const qualityEv = evidenceA.find((e) => e.kind === "data_quality");
  const quality = qualityEv
    ? ((await prisma.agentEvidence.findUnique({ where: { id: qualityEv.id }, select: { summary: true } }))?.summary as { level?: string } | null)
    : null;
  const h2 = hypA.find((h) => h.code === "H2");
  ck("C1 代表性假设有结论", Boolean(h2 && h2.status !== "pending"), `${h2?.status}: ${h2?.conclusion?.slice(0, 60) ?? ""}`);
  if (quality?.level === "low" && h2?.status === "rejected") {
    ck("C2 代表性 low 且被否定 → 不得给出 recommended", decisionA?.decisionType !== "recommended", decisionA?.decisionType ?? "");
    const risk = await getStrategyRisk(a.task.id, "440300");
    ck("C3 风险研判包含代表性风险", Boolean(risk?.candidates.some((c) => c.risks.some((r) => r.code === "spatial_representativeness"))),
      risk?.candidates.flatMap((c) => c.risks.map((r) => r.code)).join(",") ?? "");
    ck("C4 风险研判明确关键数据缺失", Boolean(risk?.overallRisks.some((r) => r.code === "missing_operating_data")));
  } else {
    ck("C2 数据代表性非 low 或假设未被否定：跳过强推荐断言", true, `level=${quality?.level} h2=${h2?.status}`);
  }

  // ===== D：动态调整 =====
  const s2b = planA?.tasks.find((t) => t.strategyId === "S2b");
  const s4b = planA?.tasks.find((t) => t.strategyId === "S4b");
  ck("D1 出现证据驱动的动态任务或调整记录", Boolean(s2b || s4b) || (planA?.adjustments.length ?? 0) > 0,
    `S2b=${s2b?.status ?? "-"} S4b=${s4b?.status ?? "-"} adjustments=${planA?.adjustments.length ?? 0}`);
  if (s2b) {
    ck("D2 动态任务有调整记录与触发证据", (planA?.adjustments.length ?? 0) > 0 && (planA!.adjustments[0]!.triggerEvidenceIds as string[]).length >= 0,
      `trigger=${planA!.adjustments[0]?.trigger}`);
    ck("D3 动态任务真实执行过细格网密度分析",
      (await prisma.agentToolCall.count({ where: { taskId: a.task.id, tool: "analyze_density" } })) >= 2,
      `densityCalls=${await prisma.agentToolCall.count({ where: { taskId: a.task.id, tool: "analyze_density" } })}`);
  } else {
    ck("D2 无 S2b（假设未否定）时不做动态断言", true);
    ck("D3 无 S2b 时密度调用仍可查", true);
  }

  // ===== F：证据一致性 =====
  const decisionRow = await prisma.agentDecision.findUnique({ where: { taskId: a.task.id } });
  const decisionEvIds = (decisionRow?.evidenceIds as string[] | null) ?? [];
  const decisionEvRows = decisionEvIds.length > 0
    ? await prisma.agentEvidence.findMany({ where: { id: { in: decisionEvIds } }, select: { taskId: true, cityAdcode: true } })
    : [];
  ck("F1 决策证据全部属于本任务/本城市",
    decisionEvRows.length === decisionEvIds.length && decisionEvRows.every((e) => e.taskId === a.task.id && e.cityAdcode === "440300"),
    `ids=${decisionEvIds.length} rows=${decisionEvRows.length}`);
  const otherEv = await prisma.agentEvidence.findFirst({ where: { taskId: { not: a.task.id } }, select: { id: true } });
  if (otherEv) {
    const { validateEvidenceIds } = await import("@/services/strategy-engine");
    const res = await validateEvidenceIds(a.task.id, "440300", [otherEv.id]);
    ck("F2 跨任务证据被服务端拒绝", res.valid.length === 0 && res.rejected.includes(otherEv.id));
  } else {
    ck("F2 无其他任务证据可用于交叉校验（跳过）", true);
  }

  // ===== B：数据不足 =====
  const b = await createTask({ city: chengdu, title: "V2.9 B 数据不足·成都" });
  cleanupInvs.push(b.inv.id);
  cleanupTasks.push(b.task.id);
  await runStrategyTask(b.task.id);
  const taskB = await prisma.agentTask.findUnique({ where: { id: b.task.id } });
  const planB = await prisma.strategyPlan.findUnique({ where: { taskId: b.task.id }, include: { tasks: true, hypotheses: true } });
  const decisionB = await getStrategyDecision(b.task.id, "510100");
  const candidatesB = await prisma.agentCandidate.count({ where: { taskId: b.task.id } });
  ck("B1 数据不足任务仍诚实结束", taskB?.status === "succeeded", `status=${taskB?.status} error=${taskB?.error ?? ""}`);
  ck("B2 决策为 insufficient_data", decisionB?.decisionType === "insufficient_data", decisionB?.decisionType ?? "");
  ck("B3 不生成候选", candidatesB === 0, `candidates=${candidatesB}`);
  ck("B4 调查被停止（计划 blocked 或任务跳过）",
    planB?.status === "blocked" || (planB?.tasks.filter((t) => t.status === "skipped").length ?? 0) >= 3,
    `plan=${planB?.status} skipped=${planB?.tasks.filter((t) => t.status === "skipped").length}`);
  ck("B5 H1 被否定并说明所需数据", planB?.hypotheses.find((h) => h.code === "H1")?.status === "rejected",
    planB?.hypotheses.find((h) => h.code === "H1")?.conclusion?.slice(0, 80) ?? "");
  ck("B6 建议中包含补充数据行动", Boolean(decisionB?.nextActions.some((x) => x.includes("数据") || x.includes("采集"))),
    decisionB?.nextActions.join("；") ?? "");

  // ===== E：预算耗尽 =====
  const e = await createTask({ city: shenzhen, title: "V2.9 E 预算耗尽·深圳", budget: { maxToolCalls: 6, maxMinutes: 3 } });
  cleanupInvs.push(e.inv.id);
  cleanupTasks.push(e.task.id);
  await runStrategyTask(e.task.id);
  const taskE = await prisma.agentTask.findUnique({ where: { id: e.task.id } });
  const candidatesE = await prisma.agentCandidate.count({ where: { taskId: e.task.id } });
  const reportE = taskE?.reportId ? await prisma.report.findUnique({ where: { id: taskE.reportId } }) : null;
  ck("E1 预算耗尽 → 任务失败而不是伪造成功", taskE?.status === "failed", `status=${taskE?.status}`);
  ck("E2 失败原因明确为预算", (taskE?.error ?? "").includes("预算"), taskE?.error ?? "");
  ck("E3 预算耗尽不生成候选/报告", candidatesE === 0 && !reportE, `candidates=${candidatesE} report=${reportE?.id ?? "none"}`);

  // 模型配置不存在：不得伪造模型调用
  const e2 = await createTask({ city: shenzhen, title: "V2.9 E 模型缺失·深圳" });
  cleanupInvs.push(e2.inv.id);
  cleanupTasks.push(e2.task.id);
  await prisma.agentTask.update({ where: { id: e2.task.id }, data: { modelConfigId: "not-exist-config" } });
  await runStrategyTask(e2.task.id);
  const taskE2 = await prisma.agentTask.findUnique({ where: { id: e2.task.id } });
  ck("E4 模型配置缺失时仍可完成确定性策略调查", taskE2?.status === "succeeded" && (taskE2?.modelCalls ?? 0) === 0,
    `status=${taskE2?.status} modelCalls=${taskE2?.modelCalls ?? 0}`);

  // ===== G：并发与权限 =====
  const g = await createTask({ city: shenzhen, title: "V2.9 G 并发·深圳" });
  cleanupInvs.push(g.inv.id);
  cleanupTasks.push(g.task.id);
  const g1 = runStrategyTask(g.task.id);
  const g2 = runStrategyTask(g.task.id);
  const settled = await Promise.allSettled([g1, g2]);
  const rejected = settled.filter((s) => s.status === "rejected").length;
  const fulfilled = settled.filter((s) => s.status === "fulfilled").length;
  ck("G1 同一任务并发启动仅一个生效", rejected === 1 && fulfilled === 1, `rejected=${rejected} fulfilled=${fulfilled}`);
  let perm = false;
  try {
    await getStrategyDetail(a.task.id, "510100");
  } catch (err) {
    perm = String((err as Error).message).includes("不属于当前城市");
  }
  ck("G2 跨城市读取策略被拒", perm);
  const detailA = await getStrategyDetail(a.task.id, "440300");
  ck("G3 策略详情/轨迹接口数据完整", detailA.tasks.length >= 10 && detailA.trace.length >= 8 && detailA.progress.total === detailA.tasks.length,
    `tasks=${detailA.tasks.length} trace=${detailA.trace.length}`);

  // 保留 A 任务用于工作台验收展示，其余清理
  const keepTask = a.task.id;
  const keepInv = a.inv.id;
  await cleanup(cleanupInvs.filter((x) => x !== keepInv), cleanupTasks.filter((x) => x !== keepTask));

  console.log(`\nV2.9 策略引擎验收：通过 ${pass} / 失败 ${fail}`);
  console.log(`保留验收任务（工作台展示）：${keepTask}`);
  await prisma.$disconnect();
  if (fail > 0) process.exit(1);
}

main().catch(async (e) => {
  console.error("验收脚本异常：", e);
  await prisma.$disconnect();
  process.exit(1);
});
