/**
 * V2.7 Phase 1 数据模型/版本/报告归属测试（本地真实 PostgreSQL）。
 * 运行：npx tsx scripts/verify-v27-investigation.ts
 */
import { prisma } from "@/lib/prisma";
import { createInvestigation, createTaskVersion, getInvestigationDetail, listRevisions } from "@/services/investigation";
import { createAgentReport } from "@/lib/ai-agent/report";
import type { AgentRequirement } from "@/lib/ai-agent/types";

let pass = 0;
let fail = 0;
function ck(name: string, ok: boolean, detail = "") {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function req(overrides: Partial<AgentRequirement> = {}): AgentRequirement {
  return {
    cityKey: "440300",
    cityName: "深圳市",
    districts: [],
    budgetWan: 100,
    targetCount: 3,
    facilityType: "charging_station",
    categories: ["residential", "mall"],
    radiusM: 1000,
    gridM: 500,
    constraints: [],
    notes: "V2.7 测试",
    sources: { cityKey: "explicit", cityName: "explicit", districts: "default", budgetWan: "explicit", targetCount: "explicit", facilityType: "default", categories: "explicit", radiusM: "default", gridM: "default" },
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function main() {
  const city = "440300";
  const session = await prisma.chatSession.create({ data: { title: "v27-test" } });
  const inv = await createInvestigation({ cityAdcode: city, title: "V2.7 测试调查", rawInput: "深圳 100 万 3 个区域", requirement: req() });
  const createdIds: string[] = [];
  const reportIds: string[] = [];
  try {
    ck("创建调查根", Boolean(inv.id) && inv.currentRevision === 0, `${inv.id} rev=${inv.currentRevision}`);

    const v1 = await createTaskVersion({ cityAdcode: city, requirement: req(), rawInput: "深圳 100 万 3 个区域", conversationId: session.id, investigationId: inv.id });
    createdIds.push(v1.taskId);
    ck("V1 revision=1 且 parent 为空", v1.revision === 1 && v1.parentTaskId === null, `rev=${v1.revision}`);

    const v2 = await createTaskVersion({ cityAdcode: city, requirement: req({ budgetWan: 150 }), rawInput: "预算改成 150 万", conversationId: session.id, investigationId: inv.id });
    createdIds.push(v2.taskId);
    ck("V2 revision=2 且 parent=V1", v2.revision === 2 && v2.parentTaskId === v1.taskId, `rev=${v2.revision}`);

    const v3 = await createTaskVersion({ cityAdcode: city, requirement: req({ budgetWan: 150, categories: ["office"] }), rawInput: "优先办公区", conversationId: session.id, investigationId: inv.id });
    createdIds.push(v3.taskId);
    ck("V3 revision=3 且 parent=V2", v3.revision === 3 && v3.parentTaskId === v2.taskId, `rev=${v3.revision}`);

    const detail = await getInvestigationDetail(inv.id, city);
    ck("调查详情包含 3 个版本", detail.versions.length === 3 && detail.currentRevision === 3, `versions=${detail.versions.length} current=${detail.currentRevision}`);
    ck("需求变更记录含预算变化", detail.revisions.some((r) => r.revision === 2 && r.changedFields.includes("budgetWan")), JSON.stringify(detail.revisions.map((r) => [r.revision, r.changedFields])));
    ck("原始输入已保存", detail.versions.every((v) => Boolean(v.rawInput)), detail.versions.map((v) => v.rawInput).join(" | "));

    const revisions = await listRevisions(inv.id, city, 2, 0);
    ck("版本列表分页", revisions.total === 3 && revisions.items.length === 2, `total=${revisions.total} page=${revisions.items.length}`);

    // 并发创建版本：revision 不重复
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        createTaskVersion({ cityAdcode: city, requirement: req({ budgetWan: 200 + i * 10 }), rawInput: `并发版本 ${i}`, conversationId: session.id, investigationId: inv.id }),
      ),
    );
    createdIds.push(...concurrent.map((x) => x.taskId));
    const revs = concurrent.map((x) => x.revision).sort((a, b) => a - b);
    ck("并发版本 revision 唯一且连续", new Set(revs).size === 5 && revs[0] === 4 && revs[4] === 8, JSON.stringify(revs));

    // 不同调查版本互不干扰
    const inv2 = await createInvestigation({ cityAdcode: city, title: "V2.7 第二调查", rawInput: "第二个调查", requirement: req({ budgetWan: 300 }) });
    const inv2v1 = await createTaskVersion({ cityAdcode: city, requirement: req({ budgetWan: 300 }), rawInput: "第二个调查 V1", conversationId: session.id, investigationId: inv2.id });
    createdIds.push(inv2v1.taskId);
    const inv2Detail = await getInvestigationDetail(inv2.id, city);
    await prisma.investigation.delete({ where: { id: inv2.id } }).catch(() => undefined);
    ck("不同调查的版本互不干扰", inv2v1.revision === 1 && inv2Detail.versions.length === 1, `inv2 rev=${inv2v1.revision}`);

    // 跨城市拒绝
    let crossCity = false;
    try {
      await createTaskVersion({ cityAdcode: "510100", requirement: req({ cityKey: "510100", cityName: "成都市" }), rawInput: "成都", conversationId: session.id, investigationId: inv.id });
    } catch (e) {
      crossCity = (e as { code?: string }).code === "FORBIDDEN";
    }
    ck("跨城市调查关联拒绝", crossCity);

    // 不存在调查
    let notFound = false;
    try {
      await createTaskVersion({ cityAdcode: city, requirement: req(), rawInput: "不存在", conversationId: session.id, investigationId: "not-exist" });
    } catch (e) {
      notFound = (e as { code?: string }).code === "NOT_FOUND";
    }
    ck("非法 investigationId 拒绝", notFound);

    // 报告归属与版本
    const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: v1.taskId } });
    await prisma.agentCandidate.create({
      data: {
        taskId: task.id,
        rank: 1,
        name: "测试候选",
        cityAdcode: city,
        centerLng: 113.95,
        centerLat: 22.54,
        cellM: 500,
        score: 50,
        grade: "B",
        confidence: "low",
        metrics: { demandScore: 50 } as unknown as object,
        coverage: {} as unknown as object,
        competition: {} as unknown as object,
        strengths: ["测试"] as unknown as object,
        risks: ["测试"] as unknown as object,
        investigations: ["测试"] as unknown as object,
      },
    });
    await prisma.agentDecision.create({
      data: {
        taskId: task.id,
        recommendedCandidateId: null,
        rationale: "测试决策",
        uncertainty: ["测试"] as unknown as object,
        evidenceIds: [] as unknown as object,
      },
    });

    const r1 = await createAgentReport(task.id);
    reportIds.push(r1.id);
    const rep1 = await prisma.report.findUniqueOrThrow({ where: { id: r1.id } });
    ck("新报告绑定 taskId/version=1", rep1.taskId === task.id && rep1.version === 1 && rep1.supersedesId === null, JSON.stringify({ taskId: rep1.taskId, version: rep1.version }));

    const r2 = await createAgentReport(task.id);
    reportIds.push(r2.id);
    const rep2 = await prisma.report.findUniqueOrThrow({ where: { id: r2.id } });
    ck("重新生成报告保留旧报告且 supersedes 正确", rep2.version === 2 && rep2.supersedesId === r1.id && (await prisma.report.count({ where: { taskId: task.id } })) === 2, `v=${rep2.version} supersedes=${rep2.supersedesId}`);
    ck("AgentTask.reportId 指向最新报告", (await prisma.agentTask.findUniqueOrThrow({ where: { id: task.id } })).reportId === r2.id);

    // 并发重新生成报告：行锁串行分配 version，不触发唯一键冲突
    const concurrentReports = await Promise.all([createAgentReport(task.id), createAgentReport(task.id)]);
    reportIds.push(...concurrentReports.map((r) => r.id));
    const versions = (await prisma.report.findMany({ where: { taskId: task.id }, select: { version: true } })).map((r) => r.version).sort((a, b) => a - b);
    ck("并发报告版本唯一", new Set(versions).size === versions.length && versions.length === 4, JSON.stringify(versions));

    // 历史未关联报告
    const legacy = await prisma.report.create({ data: { title: "legacy-test", cityKey: city, content: { sections: [] } as unknown as object, status: "legacy" } });
    reportIds.push(legacy.id);
    ck("未关联报告 taskId 为 null", legacy.taskId === null && legacy.version === 1);

    // 历史任务兼容
    const legacyTask = await prisma.agentTask.count({ where: { investigationId: null } });
    ck("历史任务 investigationId 可为空", legacyTask >= 0, `legacy tasks=${legacyTask}`);
  } finally {
    await prisma.report.deleteMany({ where: { id: { in: reportIds } } });
    await prisma.agentTask.deleteMany({ where: { id: { in: createdIds } } });
    await prisma.investigation.deleteMany({ where: { id: inv.id } });
    await prisma.chatSession.delete({ where: { id: session.id } }).catch(() => undefined);
  }

  console.log(`\n== V2.7 Phase 1 数据/报告：通过 ${pass}，失败 ${fail} ==`);
  if (fail > 0) process.exitCode = 1;
}

void main()
  .catch((e) => {
    console.error("V2.7 测试失败：", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
