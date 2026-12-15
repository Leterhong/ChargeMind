import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";

export async function listStrategyLearningRecords(input: {
  taskId: string;
  cityAdcode: string;
  status?: string | null;
}) {
  if (input.status && !["candidate", "validated", "rejected", "deprecated"].includes(input.status)) {
    throw Errors.invalid("经验状态必须是 candidate | validated | rejected | deprecated");
  }
  const rows = await prisma.strategyLearningRecord.findMany({
    where: {
      taskId: input.taskId,
      cityAdcode: input.cityAdcode,
      ...(input.status ? { status: input.status } : {}),
    },
    orderBy: { createdAt: "desc" },
    include: { execution: { select: { id: true, status: true, scenarioId: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    taskId: row.taskId,
    cityAdcode: row.cityAdcode,
    scenarioId: row.scenarioId,
    approvalId: row.approvalId,
    executionId: row.executionId,
    status: row.status,
    title: row.title,
    effectivenessResult: row.effectivenessResult,
    confidence: row.confidence,
    validationStatus: row.validationStatus,
    businessScenario: row.businessScenario,
    dataVersion: row.dataVersion,
    executionStatus: row.execution?.status ?? null,
    createdAt: row.createdAt,
  }));
}

export async function getStrategyLearningRecord(input: { taskId: string; cityAdcode: string; learningId: string }) {
  const row = await prisma.strategyLearningRecord.findUnique({
    where: { id: input.learningId },
    include: {
      execution: { include: { calls: { orderBy: { stepIndex: "asc" } }, outcome: true, effectiveness: true } },
    },
  });
  if (!row) throw Errors.notFound("策略经验");
  if (row.taskId !== input.taskId || row.cityAdcode !== input.cityAdcode) throw Errors.forbidden("策略经验不属于当前任务或城市");
  return {
    id: row.id,
    taskId: row.taskId,
    cityAdcode: row.cityAdcode,
    scenarioId: row.scenarioId,
    approvalId: row.approvalId,
    executionId: row.executionId,
    status: row.status,
    title: row.title,
    originalStrategy: row.originalStrategy,
    alternativeStrategy: row.alternativeStrategy,
    observedResult: row.observedResult,
    effectivenessResult: row.effectivenessResult,
    supportingEvidence: row.supportingEvidence,
    failureReason: row.failureReason,
    applicableConditions: row.applicableConditions,
    inapplicableConditions: row.inapplicableConditions,
    businessScenario: row.businessScenario,
    dataVersion: row.dataVersion,
    confidence: row.confidence,
    validationStatus: row.validationStatus,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    execution: row.execution,
  };
}
