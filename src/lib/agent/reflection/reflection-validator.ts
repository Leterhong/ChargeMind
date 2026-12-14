import type { ReflectionContext } from "./reflection-context";
import type { ReflectionOutput } from "./reflection-schema";

export interface ReflectionValidationIssue {
  code: string;
  message: string;
  path?: string;
}

export interface ReflectionValidationResult {
  ok: boolean;
  errors: ReflectionValidationIssue[];
  warnings: ReflectionValidationIssue[];
}

type JsonObject = Record<string, unknown>;

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value as JsonObject)) collectStrings(item, out);
}

function collectNumbers(value: unknown, out: Set<number>): void {
  if (typeof value === "number" && Number.isFinite(value)) out.add(value);
  else if (typeof value === "string") {
    for (const match of value.matchAll(/-?\d+(?:\.\d+)?/g)) {
      const n = Number(match[0]);
      if (Number.isFinite(n)) out.add(n);
    }
  } else if (Array.isArray(value)) for (const item of value) collectNumbers(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value as JsonObject)) collectNumbers(item, out);
}

function textOf(value: unknown): string {
  const out: string[] = [];
  collectStrings(value, out);
  return out.join("\n");
}

function addIssue(list: ReflectionValidationIssue[], code: string, message: string, path?: string): void {
  list.push({ code, message, ...(path ? { path } : {}) });
}

/**
 * AI 复盘输出的事实校验。
 *
 * 校验依据全部来自 deterministic context；AI 的建议只能通过该函数后才写 findings。
 * 任何不存在的 ID、被改写的决策类型、把历史未知写成确定结论、虚构工具/数字/关系
 * 都会导致 validation_failed，而不是被“修正后接受”。
 */
export function validateReflectionOutput(output: ReflectionOutput, context: ReflectionContext): ReflectionValidationResult {
  const errors: ReflectionValidationIssue[] = [];
  const warnings: ReflectionValidationIssue[] = [];
  const inventory = context.factInventory;
  const taskIds = new Set([context.task.id, ...inventory.strategyTaskIds]);
  const evidenceIds = new Set(inventory.evidenceIds);
  const hypothesisCodes = new Set(inventory.hypothesisCodes);
  const revisionIds = new Set(inventory.decisionRevisionIds);
  const registeredTools = new Set(inventory.registeredToolNames);
  const executableTools = new Set(inventory.toolNames);
  const evidenceById = new Map(context.evidence.map((e) => [e.id, e]));
  const hypothesisByCode = new Map(context.hypotheses.map((h) => [h.code, h]));

  const allText = textOf(output);
  const allowedNumbers = new Set<number>();
  collectNumbers(context, allowedNumbers);
  for (let i = 0; i <= 20; i += 1) allowedNumbers.add(i);

  // 1. 事实 ID 归属
  for (const [index, finding] of output.findings.entries()) {
    const path = `findings[${index}]`;
    const allRefs = [
      ...finding.relatedTaskIds,
      ...finding.relatedEvidenceIds,
      ...finding.relatedHypothesisCodes,
      ...finding.relatedDecisionRevisionIds,
    ];
    if (allRefs.length === 0) addIssue(errors, "FINDING_WITHOUT_FACT_REFERENCE", "finding 至少关联一个真实 task/evidence/hypothesis/revision", path);
    for (const id of finding.relatedTaskIds) {
      if (!taskIds.has(id)) addIssue(errors, "UNKNOWN_TASK_ID", `finding 引用了不属于当前任务的 taskId: ${id}`, path);
    }
    for (const id of finding.relatedEvidenceIds) {
      if (!evidenceIds.has(id)) addIssue(errors, "UNKNOWN_EVIDENCE_ID", `finding 引用了不存在的 evidenceId: ${id}`, path);
    }
    for (const code of finding.relatedHypothesisCodes) {
      if (!hypothesisCodes.has(code)) addIssue(errors, "UNKNOWN_HYPOTHESIS_CODE", `finding 引用了不存在的 hypothesisCode: ${code}`, path);
    }
    for (const id of finding.relatedDecisionRevisionIds) {
      if (!revisionIds.has(id)) addIssue(errors, "UNKNOWN_REVISION_ID", `finding 引用了不属于当前任务的 decisionRevisionId: ${id}`, path);
    }

    // 证据—假设关系一致性：只在 finding 明确一对一引用并写出支持/反对时检查，避免把
    // “同时引用多条证据做总体判断”误判成逐对关系声明。
    if (finding.relatedEvidenceIds.length === 1 && finding.relatedHypothesisCodes.length === 1) {
      const evidenceId = finding.relatedEvidenceIds[0]!;
      const hypothesisCode = finding.relatedHypothesisCodes[0]!;
      const claim = `${finding.title}\n${finding.description}\n${finding.factualBasis}`;
      const supportClaim = /支持|证实|验证通过|support(?:ing|ed)?/i.test(claim);
      const opposeClaim = /反对|反驳|否定|oppos(?:ing|ed)?/i.test(claim);
      const relation = evidenceById.get(evidenceId)?.relations.find((r) => r.hypothesisCode === hypothesisCode);
      if ((supportClaim || opposeClaim) && !relation) {
        addIssue(errors, "EVIDENCE_HYPOTHESIS_RELATION_MISSING", `finding 声称 ${hypothesisCode} 与 ${evidenceId} 有支持/反对关系，但事实快照没有该关系`, path);
      } else if (relation && supportClaim && relation.relationType !== "supporting") {
        addIssue(errors, "EVIDENCE_HYPOTHESIS_RELATION_MISMATCH", `关系类型为 ${relation.relationType}，却被描述为支持`, path);
      } else if (relation && opposeClaim && relation.relationType !== "opposing") {
        addIssue(errors, "EVIDENCE_HYPOTHESIS_RELATION_MISMATCH", `关系类型为 ${relation.relationType}，却被描述为反对`, path);
      }
    }
  }

  for (const [index, review] of output.hypothesis_review.entries()) {
    if (!hypothesisCodes.has(review.hypothesisCode)) {
      addIssue(errors, "UNKNOWN_HYPOTHESIS_CODE", `hypothesis_review 引用了不存在的 hypothesisCode: ${review.hypothesisCode}`, `hypothesis_review[${index}]`);
    }
  }

  for (const [index, gap] of output.data_gaps.entries()) {
    for (const id of gap.relatedTaskIds) if (!taskIds.has(id)) addIssue(errors, "UNKNOWN_TASK_ID", `data_gap 引用了不存在的 taskId: ${id}`, `data_gaps[${index}]`);
    for (const id of gap.relatedEvidenceIds) if (!evidenceIds.has(id)) addIssue(errors, "UNKNOWN_EVIDENCE_ID", `data_gap 引用了不存在的 evidenceId: ${id}`, `data_gaps[${index}]`);
    for (const code of gap.relatedHypothesisCodes) if (!hypothesisCodes.has(code)) addIssue(errors, "UNKNOWN_HYPOTHESIS_CODE", `data_gap 引用了不存在的 hypothesisCode: ${code}`, `data_gaps[${index}]`);
  }

  for (const [index, rec] of output.next_investigation_recommendations.entries()) {
    const path = `next_investigation_recommendations[${index}]`;
    for (const id of rec.relatedTaskIds) if (!taskIds.has(id)) addIssue(errors, "UNKNOWN_TASK_ID", `recommendation 引用了不存在的 taskId: ${id}`, path);
    for (const id of rec.relatedEvidenceIds) if (!evidenceIds.has(id)) addIssue(errors, "UNKNOWN_EVIDENCE_ID", `recommendation 引用了不存在的 evidenceId: ${id}`, path);
    for (const code of rec.relatedHypothesisCodes) if (!hypothesisCodes.has(code)) addIssue(errors, "UNKNOWN_HYPOTHESIS_CODE", `recommendation 引用了不存在的 hypothesisCode: ${code}`, path);

    if (rec.proposedTool) {
      const exists = registeredTools.has(rec.proposedTool) || executableTools.has(rec.proposedTool);
      if (!exists && rec.toolAvailability !== "unavailable") {
        addIssue(errors, "UNKNOWN_TOOL", `建议工具不存在，必须标记 unavailable: ${rec.proposedTool}`, path);
      }
      if (exists && rec.toolAvailability === "unavailable") {
        addIssue(warnings, "TOOL_AVAILABILITY_MISMATCH", `工具存在但被标记 unavailable: ${rec.proposedTool}`, path);
      }
    } else if (rec.toolAvailability === "available") {
      addIssue(errors, "EMPTY_TOOL_MARKED_AVAILABLE", "未给出 proposedTool，却标记工具可用", path);
    }
  }

  // 2. 最终决策不可被 AI 改写
  const selectedDecisionType = context.decisions.selected?.decisionType ?? null;
  if (selectedDecisionType && output.decision_review.decisionType !== selectedDecisionType) {
    addIssue(
      errors,
      "DECISION_TYPE_MUTATED",
      `AI 复盘改变了最终决策类型：事实为 ${selectedDecisionType}，输出为 ${output.decision_review.decisionType}`,
      "decision_review.decisionType",
    );
  }

  // 3. 历史未知/inconclusive 不得被写成确定结论
  for (const evidence of context.evidence) {
    const isLegacy = evidence.attributionStatus === "legacy_unknown";
    const isInconclusive = evidence.attributionStatus === "inconclusive";
    const isNotUsed = evidence.attributionStatus === "not_used";
    const isUnresolved = evidence.attributionStatus === "pending" || evidence.attributionStatus === "unattributable";
    if (!isLegacy && !isInconclusive && !isNotUsed && !isUnresolved) continue;
    if (!allText.includes(evidence.id)) continue;
    const contextAround = allText
      .split(/\n+/)
      .filter((line) => line.includes(evidence.id))
      .join("\n");
    const claimsKnown = isLegacy
      ? /支持|证实|验证通过|已确认|成立|support(?:ing|ed)?|confirm(?:ed|s)?/i.test(contextAround) && !/未知|无法|不能确认|未确认|不可确认/i.test(contextAround)
      : /支持|反对|反驳|已验证|证实|验证通过|已确认|成立|support(?:ing|ed)?|confirm(?:ed|s)?/i.test(contextAround) && !/未知|无法|不足|未使用|不能确认|未确认/i.test(contextAround);
    if (claimsKnown) {
      addIssue(
        errors,
        isLegacy
          ? "LEGACY_EVIDENCE_AS_CONFIRMED"
          : isNotUsed
            ? "NOT_USED_EVIDENCE_AS_CONFIRMED"
            : isUnresolved
              ? "UNATTRIBUTED_EVIDENCE_AS_CONFIRMED"
              : "INCONCLUSIVE_EVIDENCE_AS_CONFIRMED",
        `${evidence.id} 的归因状态为 ${evidence.attributionStatus}，但 AI 将其描述为确定的支持/验证结论`,
      );
    }
  }

  for (const hypothesis of context.hypotheses) {
    if (!allText.includes(hypothesis.code)) continue;
    const lines = allText.split(/\n+/).filter((line) => line.includes(hypothesis.code)).join("\n");
    if (hypothesis.status !== "supported" && /已验证|验证通过|已确认|成立|support(?:ed)?|confirm(?:ed)?/i.test(lines) && !/未验证|未确认|无法验证|不成立|inconclusive|rejected/i.test(lines)) {
      addIssue(errors, "HYPOTHESIS_STATUS_OVERSTATED", `${hypothesis.code} 状态为 ${hypothesis.status}，但 AI 写成已验证/成立`);
    }
  }

  // 4. 建议不得写成已执行
  if (/(^|[^未没无])(已执行|已调用|执行成功|已运行|已经执行)/.test(allText)) {
    addIssue(errors, "SUGGESTION_AS_EXECUTED", "AI 复盘把建议/工具描述成已执行；只能写“建议/未执行”");
  }

  // 5. 不得编造事实快照中不存在的数字（大数字严格检查；0–20 允许作为通用序数）
  for (const [index, finding] of output.findings.entries()) {
    for (const match of finding.factualBasis.matchAll(/-?\d+(?:\.\d+)?/g)) {
      const raw = match[0];
      const n = Number(raw);
      if (Number.isFinite(n) && Math.abs(n) >= 100 && !allowedNumbers.has(n)) {
        addIssue(errors, "UNSUPPORTED_NUMBER", `finding 引用了事实快照中不存在的数字: ${raw}`, `findings[${index}].factualBasis`);
      }
    }
  }

  // 6. 假设关系状态与数据充分性提示（warning，不阻断）
  for (const hypothesis of context.hypotheses) {
    if (hypothesis.validationCapability.status === "unavailable" && ["supported", "rejected"].includes(hypothesis.status)) {
      addIssue(warnings, "UNVERIFIABLE_HYPOTHESIS_CLAIM", `${hypothesis.code} 没有服务端验证规则，却处于 ${hypothesis.status}`);
    }
    if (hypothesis.evidenceConsistency === "invalid") {
      addIssue(warnings, "HYPOTHESIS_EVIDENCE_INCONSISTENT", `${hypothesis.code} 的状态与显式证据关系不一致`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}
