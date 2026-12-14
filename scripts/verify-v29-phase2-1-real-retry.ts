/**
 * V2.9 Phase 2.1 真实模型预算失败 → 检查点续跑验收。
 * 先以低工具预算制造真实失败，确认候选/证据已落库；再提高预算 retry，确认同一 plan、无重复工具/候选/决策。
 */
import { prisma } from "@/lib/prisma";
import { runStrategyTask } from "@/services/strategy-engine";
import { retryAgentTask } from "@/lib/ai-agent/executor";
import type { AgentRequirement } from "@/lib/ai-agent/types";

let pass = 0;
let fail = 0;
const ck = (name: string, ok: boolean, detail = "") => {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function main() {
  const shenzhen = await prisma.administrativeRegion.findUnique({ where: { adcode: "440300" }, select: { adcode: true, name: true } });
  const cfg = await prisma.modelConfig.findFirst({ where: { displayName: "DeepSeek", modelId: "deepseek-chat", enabled: true } });
  if (!shenzhen || !cfg) throw new Error("缺少深圳或 DeepSeek 配置");

  const requirement: AgentRequirement = {
    cityKey: "440300", cityName: shenzhen.name, districts: [], budgetWan: 500, targetCount: 3,
    facilityType: "charging_station", categories: ["residential", "office", "mall"],
    radiusM: 1000, gridM: 500, constraints: ["优先住宅和商业"], notes: "V2.9 P2.1 real retry",
    sources: {}, missing: [], questions: [], updatedAt: new Date().toISOString(),
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const inv = await prisma.investigation.create({
    data: { title: `V2.9 P2.1 RealModel 预算重试 ${stamp}`, cityAdcode: "440300", cityName: shenzhen.name, rootRequirement: requirement as unknown as object, currentRevision: 1 },
  });
  const task = await prisma.agentTask.create({
    data: {
      investigationId: inv.id, revision: 1, rawInput: "深圳 500 万建 3 个充电站，优先住宅和商业",
      requirementVersion: 1, cityAdcode: "440300", requirement: requirement as unknown as object,
      status: "queued", plan: [] as unknown as object, modelConfigId: cfg.id,
      budget: { maxToolCalls: 11, maxMinutes: 5, maxRounds: 3, maxInputTokens: 80000 } as unknown as object,
    },
  });
  console.log(JSON.stringify({ step: "created", taskId: task.id, investigationId: inv.id, configId: cfg.id }));

  await runStrategyTask(task.id);
  const failed = await prisma.agentTask.findUnique({ where: { id: task.id } });
  const planBefore = await prisma.strategyPlan.findUnique({ where: { taskId: task.id }, select: { id: true, status: true, driver: true, maxToolCalls: true } });
  const evidenceBefore = await prisma.agentEvidence.count({ where: { taskId: task.id } });
  const candidatesBefore = await prisma.agentCandidate.count({ where: { taskId: task.id } });
  const candidateNamesBefore = await prisma.agentCandidate.findMany({ where: { taskId: task.id }, select: { name: true } });
  const callsBefore = await prisma.agentToolCall.findMany({ where: { taskId: task.id }, select: { stepIndex: true, tool: true, status: true } });
  console.log(JSON.stringify({ step: "first_failure", status: failed?.status, error: failed?.error, plan: planBefore, evidence: evidenceBefore, candidates: candidatesBefore, toolCalls: callsBefore.length }));
  ck("R1 预算耗尽真实失败，不伪成功", failed?.status === "failed" && (failed?.error ?? "").includes("预算"), failed?.error ?? "");
  ck("R2 失败时策略计划存在", Boolean(planBefore?.id), planBefore?.id ?? "");
  ck("R3 失败时证据保留", evidenceBefore >= 5, `evidence=${evidenceBefore}`);
  ck("R4 失败时无重复候选", new Set(candidateNamesBefore.map((c) => c.name)).size === candidateNamesBefore.length, `candidates=${candidatesBefore}`);

  await prisma.agentTask.update({ where: { id: task.id }, data: { budget: { maxToolCalls: 28, maxMinutes: 6, maxRounds: 4, maxInputTokens: 80000 } as unknown as object } });
  if (planBefore) await prisma.strategyPlan.update({ where: { id: planBefore.id }, data: { maxToolCalls: 28 } });
  await retryAgentTask(task.id);

  let done = null as Awaited<ReturnType<typeof prisma.agentTask.findUnique>>;
  for (let i = 0; i < 180; i += 1) {
    await new Promise((r) => setTimeout(r, 1000));
    done = await prisma.agentTask.findUnique({ where: { id: task.id } });
    if (done && ["succeeded", "failed", "cancelled"].includes(done.status)) break;
  }
  const planAfter = await prisma.strategyPlan.findUnique({ where: { taskId: task.id }, select: { id: true, status: true, driver: true } });
  const evidenceAfter = await prisma.agentEvidence.count({ where: { taskId: task.id } });
  const candidates = await prisma.agentCandidate.findMany({ where: { taskId: task.id }, orderBy: { rank: "asc" }, select: { rank: true, name: true } });
  const decisions = await prisma.agentDecision.count({ where: { taskId: task.id } });
  const reports = await prisma.report.count({ where: { taskId: task.id } });
  const callsAfter = await prisma.agentToolCall.findMany({ where: { taskId: task.id }, select: { stepIndex: true, tool: true, status: true } });
  const keys = callsAfter.filter((c) => c.status === "ok").map((c) => `${c.stepIndex}:${c.tool}`);
  const dup = keys.length - new Set(keys).size;
  console.log(JSON.stringify({ step: "retry_done", status: done?.status, error: done?.error, plan: planAfter, evidence: evidenceAfter, candidates: candidates.length, decisions, reports, toolCalls: callsAfter.length, duplicateSuccessfulStepTool: dup }));
  ck("R5 重试成功结束", done?.status === "succeeded", `status=${done?.status} error=${done?.error ?? ""}`);
  ck("R6 复用同一策略计划", planAfter?.id === planBefore?.id, `${planBefore?.id} → ${planAfter?.id}`);
  ck("R7 原有证据未丢失", evidenceAfter >= evidenceBefore, `${evidenceBefore} → ${evidenceAfter}`);
  ck("R8 候选保留且无重复", candidates.length >= candidatesBefore && candidates.length > 0 && new Set(candidates.map((c) => c.rank)).size === candidates.length, `candidates=${candidates.length}`);
  ck("R9 决策唯一", decisions === 1, `decisions=${decisions}`);
  ck("R10 报告唯一", reports === 1, `reports=${reports}`);
  ck("R11 无重复成功工具步骤", dup === 0, `duplicate=${dup}`);
  console.log(`\n真实模型预算失败续跑：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}
main().finally(() => prisma.$disconnect());
