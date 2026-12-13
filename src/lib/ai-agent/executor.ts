import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { Errors, AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireCity } from "@/lib/city";
import { runTool, type ToolContext, type ToolName } from "@/lib/ai-agent/tools";
import { createAgentReport } from "@/lib/ai-agent/report";
import { finalizeCandidateLifecycle, clearCandidateLifecycleForTask } from "@/services/candidate-lifecycle";
import type {
  AgentPlanStep,
  AgentRequirement,
  AgentTaskDetailDto,
  CandidateDraft,
  RequirementParseResult,
} from "@/lib/ai-agent/types";
import { parseRequirement, normalizeConfirmedRequirement, finalizeRequirement } from "@/lib/ai-agent/requirements";
import { chatWithUserModel } from "@/services/model-client";
import { capabilitiesAllowTools } from "@/lib/ai-agent/capabilities";
import { runModelDrivenTask, ModelFallbackError } from "@/lib/ai-agent/model-runner";
import { computeTrust } from "@/lib/ai-agent/trust";
import { createTaskVersion } from "@/services/investigation";

const TOOL_TIMEOUT_MS = 25000;
const TASK_TIMEOUT_MS = 180000;

function hashRequirement(req: AgentRequirement): string {
  const clone = { ...req } as Partial<AgentRequirement>;
  delete clone.updatedAt;
  return createHash("sha256").update(JSON.stringify(clone)).digest("hex").slice(0, 24);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Errors.upstream(`${label}（超时 ${ms}ms）`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

function errorMessage(e: unknown): string {
  if (e instanceof AppError) return e.message;
  if (e instanceof Error) return e.message.slice(0, 300);
  return "任务执行失败（未知错误）";
}

function buildPlan(): AgentPlanStep[] {
  return [
    { key: "dataset", title: "检查城市数据集", tool: "get_city_dataset", status: "pending" },
    { key: "quality", title: "评估数据质量与代表性", tool: "get_city_data_quality", status: "pending" },
    { key: "coverage", title: "执行多半径覆盖分析", tool: "analyze_coverage", status: "pending" },
    { key: "density", title: "执行需求密度分析", tool: "analyze_density", status: "pending" },
    { key: "competition", title: "执行竞争设施分析", tool: "analyze_competition", status: "pending" },
    { key: "blindspots", title: "执行服务盲区分析", tool: "analyze_blindspots", status: "pending" },
    { key: "opportunity", title: "执行投资机会评分", tool: "analyze_opportunities", status: "pending" },
    { key: "candidates", title: "筛选候选区域", tool: "search_candidate_areas", status: "pending" },
    { key: "compare", title: "比较候选区域并形成决策", tool: "compare_candidate_areas", status: "pending" },
    { key: "report", title: "生成可追溯决策报告", tool: "create_decision_report", status: "pending" },
  ];
}

/**
 * 运行代次校验：取消或重试会改变 status/startedAt；
 * 旧协程发现代次不一致立即退出，避免"取消后重试"时旧运行继续写候选/报告。
 */
async function isRunSuperseded(taskId: string, startedAt: Date): Promise<boolean> {
  const row = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { status: true, startedAt: true } });
  if (!row) return true;
  if (row.status !== "running") return true;
  if (!row.startedAt || row.startedAt.getTime() !== startedAt.getTime()) return true;
  return false;
}

function planProgress(plan: AgentPlanStep[]): number {
  const counted = plan.filter((s) => ["done", "skipped", "failed"].includes(s.status)).length;
  return Math.round((counted / plan.length) * 100);
}

/** 创建任务（内部调度执行；不阻塞 HTTP 请求）。 */
export async function startAgentTask(opts: {
  message: string;
  conversationId?: string | null;
  requirement?: AgentRequirement | null;
  modelConfigId?: string | null;
  budget?: { maxModelCalls?: number; maxToolCalls?: number; maxInputTokens?: number; maxMinutes?: number } | null;
  /** V2.7：已有调查 → 创建下一版本；不传 → 创建新调查 */
  investigationId?: string | null;
  /** V2.7：用户本次原始自然语言输入（不丢失） */
  rawInput?: string | null;
}): Promise<{ taskId?: string; conversationId: string; investigationId?: string; revision?: number; parentTaskId?: string | null; needsConfirmation?: boolean; requirement?: AgentRequirement; questions?: string[]; parse?: RequirementParseResult }> {
  const currentCity = await getCurrentCityKey();
  const city = await requireCity(currentCity);

  let req: AgentRequirement;
  if (opts.requirement) {
    req = finalizeRequirement(normalizeConfirmedRequirement(opts.requirement, city.adcode, city.name));
  } else {
    const parsed = await parseRequirement(opts.message, city.adcode);
    if (parsed.cityMismatch) {
      throw Errors.invalid(`当前城市为「${parsed.cityMismatch.current}」，需求中提到「${parsed.cityMismatch.requested}」。请先在顶栏切换城市后再发起分析，避免跨城混用数据`);
    }
    req = parsed.requirement;
  }

  // 未确认/缺关键条件：只返回需求与追问，不创建任务
  if (req.missing.length > 0) {
    return { conversationId: opts.conversationId ?? "", needsConfirmation: true, requirement: req, questions: req.questions };
  }

  let conversationId = opts.conversationId ?? null;
  if (conversationId) {
    const exists = await prisma.chatSession.findUnique({ where: { id: conversationId }, select: { id: true } });
    if (!exists) conversationId = null;
  }
  if (!conversationId) {
    const session = await prisma.chatSession.create({ data: { title: opts.message.slice(0, 40) || "AI 选址任务" } });
    conversationId = session.id;
  }

  // 防止重复任务：同调查/同会话 + 同需求 + 活跃状态 → 复用
  const active = await prisma.agentTask.findMany({
    where: {
      cityAdcode: city.adcode,
      status: { in: ["queued", "running"] },
      ...(opts.investigationId ? { investigationId: opts.investigationId } : { conversationId }),
    },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  const hash = hashRequirement(req);
  const dup = active.find((t) => hashRequirement(t.requirement as unknown as AgentRequirement) === hash);
  if (dup) return { taskId: dup.id, conversationId, investigationId: dup.investigationId ?? undefined, revision: dup.revision, parentTaskId: dup.parentTaskId };

  if (opts.modelConfigId) {
    const cfg = await prisma.modelConfig.findUnique({ where: { id: opts.modelConfigId }, select: { id: true } });
    if (!cfg) throw Errors.notFound("模型配置");
  }

  const created = await createTaskVersion({
    cityAdcode: city.adcode,
    requirement: req,
    rawInput: opts.rawInput ?? opts.message,
    conversationId,
    investigationId: opts.investigationId ?? null,
    modelConfigId: opts.modelConfigId ?? null,
    budget: opts.budget ?? null,
  });

  await prisma.chatMessage.create({
    data: {
      sessionId: conversationId,
      role: "user",
      content: opts.rawInput ?? opts.message,
      payload: { requirement: req, investigationId: created.investigationId, revision: created.revision } as unknown as object,
    },
  });

  // 进程内调度（单副本可靠机制；重启由 recoverStaleTasks 标记中断）
  setTimeout(() => {
    void runAgentTask(created.taskId).catch((e: unknown) => logger.error("agent_task_crash", { taskId: created.taskId, err: e }));
  }, 30);

  return { taskId: created.taskId, conversationId, investigationId: created.investigationId, revision: created.revision, parentTaskId: created.parentTaskId };
}

/** 执行任务：逐步调用真实工具、落库证据、失败即失败。 */
export async function runAgentTask(taskId: string): Promise<void> {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId } });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.status === "cancelled") return;

  const req = task.requirement as unknown as AgentRequirement;
  const city = await requireCity(task.cityAdcode).catch(() => null);
  if (!city) {
    await prisma.agentTask.update({
      where: { id: taskId },
      data: { status: "failed", error: "城市不存在或未启用，任务无法执行", finishedAt: new Date() },
    });
    return;
  }

  // V2.6：有模型配置且通过能力探测 → 真实模型自主工具调用；否则显式降级。
  if (task.modelConfigId) {
    const cfg = await prisma.modelConfig.findUnique({ where: { id: task.modelConfigId } });
    if (!cfg) {
      await prisma.agentTask.update({ where: { id: taskId }, data: { mode: "fallback", modelError: "模型配置不存在，已降级为确定性分析" } });
    } else if (!cfg.enabled) {
      await prisma.agentTask.update({ where: { id: taskId }, data: { mode: "fallback", modelError: "模型配置已停用，已降级为确定性分析" } });
    } else if (!capabilitiesAllowTools(cfg.capabilities)) {
      await prisma.agentTask.update({
        where: { id: taskId },
        data: { mode: "fallback", modelName: `${cfg.displayName} / ${cfg.modelId}`, modelError: "该模型未通过 Tool Calling/工具结果回传能力探测，已降级为确定性分析" },
      });
    } else {
      try {
        await runModelDrivenTask(taskId);
        return;
      } catch (e) {
        if (e instanceof ModelFallbackError) {
          await prisma.agentTask.update({
            where: { id: taskId },
            data: { mode: "fallback", modelName: `${cfg.displayName} / ${cfg.modelId}`, modelError: `模型不可用：${e.reason}；已降级为确定性分析` },
          });
        } else {
          // 模型任务已在 runner 内标记失败，避免把失败伪装成成功
          return;
        }
      }
    }
  }
  const plan = buildPlan();
  const ctx: ToolContext = { taskId, cityAdcode: task.cityAdcode, cityName: city.name, requirement: req, artifacts: {} };
  const evidenceIds: string[] = [];
  const started = Date.now();
  let toolCalls = 0;

  const runStartedAt = new Date();
  await prisma.agentTask.update({
    where: { id: taskId },
    data: { status: "running", startedAt: runStartedAt, plan: plan as unknown as object, progress: 0, error: null },
  });

  try {
    for (let i = 0; i < plan.length; i += 1) {
      if (await isRunSuperseded(taskId, runStartedAt)) return;
      if (Date.now() - started > TASK_TIMEOUT_MS) throw Errors.upstream("任务总时长超时");

      const step = plan[i]!;
      step.status = "running";
      step.startedAt = new Date().toISOString();
      await prisma.agentTask.update({ where: { id: taskId }, data: { plan: plan as unknown as object } });
      const stepStarted = Date.now();

      // 数据不足：在质量评估后短路，绝不生成候选/推荐
      if (step.key === "coverage") {
        const q = ctx.artifacts.quality;
        if (!q || !q.sufficient) {
          if (await isRunSuperseded(taskId, runStartedAt)) return;
          for (const later of plan.slice(i)) {
            later.status = "skipped";
            later.summary = "数据不足，跳过分析";
          }
          const decision = await prisma.agentDecision.create({
            data: {
              taskId,
              recommendedCandidateId: null,
              rationale: `城市数据不足（设施 ${q?.facilityCount ?? 0} 个 / 需求 POI ${q?.demandPoiCount ?? 0} 条 / 代表性 ${q?.level ?? "low"}），无法可靠推荐候选区域；系统拒绝在数据不足时生成候选。`,
              uncertainty: ["缺少真实车流/订单数据", "需求 POI 空间覆盖不足", "未做任何投资回报测算"] as unknown as object,
              evidenceIds: evidenceIds as unknown as object,
            },
          });
          const trust = computeTrust({
            quality: ctx.artifacts.quality ?? null,
            datasetCompleteness: ctx.artifacts.dataset?.completeness ?? 0,
            datasetUpdatedAt: ctx.artifacts.dataset?.lastCollectedAt ?? null,
            evidenceCount: evidenceIds.length,
            spatialEvidenceCount: Math.max(0, evidenceIds.length - 2),
            candidateCount: 0,
            modelJudgementComplete: false,
            mode: task.modelConfigId ? "fallback" : "deterministic",
          });
          await prisma.agentTask.update({ where: { id: taskId }, data: { trust: trust as unknown as object } });
          try { await finalizeCandidateLifecycle(taskId); } catch (e) { logger.error("candidate_lifecycle_failed", { taskId, err: e }); }
          const report = await createAgentReport(taskId);
          const summary = `数据不足，未生成推荐。${decision.rationale} 报告已生成：${report.title}`;
          await prisma.agentTask.update({
            where: { id: taskId },
            data: {
              status: "succeeded",
              progress: 100,
              finishedAt: new Date(),
              plan: plan as unknown as object,
              summary,
              reportId: report.id,
              toolCallCount: toolCalls,
              trust: trust as unknown as object,
            },
          });
          await prisma.chatMessage.create({
            data: { sessionId: task.conversationId!, role: "assistant", content: summary, payload: { taskId, reportId: report.id } as unknown as object },
          });
          return;
        }
      }

      const toolCall = await prisma.agentToolCall.create({
        data: {
          taskId,
          stepIndex: i,
          tool: step.tool ?? step.key,
          args: { requirement: { cityKey: req.cityKey, radiusM: req.radiusM, categories: req.categories } } as unknown as object,
          cityKey: task.cityAdcode,
          status: "ok",
          resultSummary: "",
          evidence: {} as unknown as object,
          sources: [] as unknown as object,
          durationMs: 0,
        },
      });

      toolCalls += 1;
      try {
        if (step.key === "report") {
          const preTrust = computeTrust({
            quality: ctx.artifacts.quality ?? null,
            datasetCompleteness: ctx.artifacts.dataset?.completeness ?? 0,
            datasetUpdatedAt: ctx.artifacts.dataset?.lastCollectedAt ?? null,
            evidenceCount: evidenceIds.length,
            spatialEvidenceCount: Math.max(0, evidenceIds.length - 2),
            candidateCount: (ctx.artifacts.candidates ?? []).length,
            modelJudgementComplete: false,
            mode: task.modelConfigId ? "fallback" : "deterministic",
          });
          await prisma.agentTask.update({ where: { id: taskId }, data: { trust: preTrust as unknown as object } });
          try { await finalizeCandidateLifecycle(taskId); } catch (e) { logger.error("candidate_lifecycle_failed", { taskId, err: e }); }
          const report = await withTimeout(createAgentReport(taskId), TOOL_TIMEOUT_MS, "生成报告");
          // 报告生成期间被取消：删除刚生成的报告，不留下"成功结果"
          if (await isRunSuperseded(taskId, runStartedAt)) {
            await prisma.report.deleteMany({ where: { id: report.id } });
            await prisma.agentTask.update({ where: { id: taskId }, data: { reportId: null } });
            return;
          }
          step.status = "done";
          step.summary = `报告 ${report.title}`;
          step.finishedAt = new Date().toISOString();
          step.durationMs = Date.now() - stepStarted;
          await prisma.agentToolCall.update({
            where: { id: toolCall.id },
            data: { status: "ok", resultSummary: step.summary, durationMs: step.durationMs, sources: [report.id] as unknown as object },
          });
          await prisma.agentTask.update({ where: { id: taskId }, data: { plan: plan as unknown as object, progress: planProgress(plan) } });
          continue;
        }

        const result = await withTimeout(
          runTool(step.tool as ToolName, {}, ctx),
          TOOL_TIMEOUT_MS,
          `工具 ${step.tool}`,
        );
        const evidence = await prisma.agentEvidence.create({
          data: {
            taskId,
            toolCallId: toolCall.id,
            kind: result.evidence.kind,
            label: result.evidence.label,
            source: result.evidence.source,
            sourceId: result.evidence.sourceId ?? null,
            cityAdcode: task.cityAdcode,
            algorithmVersion: result.evidence.algorithmVersion ?? null,
            params: (result.evidence.params ?? {}) as unknown as object,
            summary: (result.evidence.summary ?? {}) as unknown as object,
          },
        });
        evidenceIds.push(evidence.id);

        if (step.key === "candidates") {
          if (await isRunSuperseded(taskId, runStartedAt)) return;
          const drafts = ctx.artifacts.candidates ?? [];
          for (const c of drafts) {
            await prisma.agentCandidate.create({
              data: {
                taskId,
                rank: c.rank,
                name: c.name,
                cityAdcode: task.cityAdcode,
                districtName: c.districtName,
                districtBasis: c.districtBasis,
                centerLng: c.centerLng,
                centerLat: c.centerLat,
                cellM: c.cellM,
                score: c.score,
                grade: c.grade,
                confidence: c.confidence,
                metrics: c.metrics as unknown as object,
                coverage: (c.coverage ?? {}) as unknown as object,
                competition: (c.competition ?? {}) as unknown as object,
                strengths: c.strengths as unknown as object,
                risks: c.risks as unknown as object,
                investigations: c.investigations as unknown as object,
                evidenceId: evidence.id,
              },
            });
          }
        }

        if (step.key === "compare") {
          const data = result.data as { recommendedRank: number | null; rationale: string };
          const candidateRows = await prisma.agentCandidate.findMany({ where: { taskId }, orderBy: { rank: "asc" } });
          const recommended = data.recommendedRank ? candidateRows.find((c) => c.rank === data.recommendedRank) ?? null : null;
          const q = ctx.artifacts.quality;
          await prisma.agentDecision.create({
            data: {
              taskId,
              recommendedCandidateId: recommended?.id ?? null,
              rationale: data.rationale,
              uncertainty: [
                "机会评分为空间代理指标，不代表收益",
                `需求 POI 代表性：${q?.level ?? "unknown"}`,
                "未获取车流、订单、成本、电价与场站运营数据",
              ] as unknown as object,
              evidenceIds: evidenceIds as unknown as object,
            },
          });
        }

        step.status = "done";
        step.summary = result.summary;
        step.finishedAt = new Date().toISOString();
        step.durationMs = Date.now() - stepStarted;
        await prisma.agentToolCall.update({
          where: { id: toolCall.id },
          data: {
            status: "ok",
            resultSummary: result.summary,
            evidence: { citations: result.citations } as unknown as object,
            sources: result.citations as unknown as object,
            durationMs: step.durationMs,
          },
        });
        await prisma.agentTask.update({
          where: { id: taskId },
          data: { progress: planProgress(plan), plan: plan as unknown as object, toolCallCount: toolCalls },
        });
      } catch (e) {
        const msg = errorMessage(e);
        step.status = "failed";
        step.error = msg;
        step.finishedAt = new Date().toISOString();
        step.durationMs = Date.now() - stepStarted;
        await prisma.agentToolCall.update({
          where: { id: toolCall.id },
          data: { status: "error", errorMessage: msg, resultSummary: "", durationMs: step.durationMs },
        });
        await prisma.agentTask.update({ where: { id: taskId }, data: { plan: plan as unknown as object } });
        throw e;
      }
    }

    // 成功收尾：读取报告与候选，给出可核对的摘要
    const [candidates, decision, report] = await Promise.all([
      prisma.agentCandidate.findMany({ where: { taskId }, orderBy: { rank: "asc" } }),
      prisma.agentDecision.findUnique({ where: { taskId } }),
      prisma.agentTask.findUnique({ where: { id: taskId }, select: { reportId: true } }),
    ]);
    let summary = candidates.length
      ? `已完成 ${candidates.length} 个候选区域分析。推荐优先考察 #${candidates[0]!.rank} ${candidates[0]!.name}（机会分 ${candidates[0]!.score}，${candidates[0]!.grade} 级）。结论仅为空间代理指标，需实地核验。`
      : "未筛选到满足条件的候选区域。";
    // 可选模型解读：只允许定性、不得补数字；失败不影响任务
    if (task.modelConfigId) {
      try {
        const interpretation = await withTimeout(
          chatWithUserModel(task.modelConfigId, [
            {
              role: "system",
              content:
                "你是充电设施选址分析助手。只基于给定工具结果做定性解读，禁止编造数字、投资回报、盈利预测；不得声称工具未返回的数据。输出 3 条以内中文要点。",
            },
            {
              role: "user",
              content: `城市=${city.name}；候选数=${candidates.length}；数据代表性=${ctx.artifacts.quality?.level}；推荐=${decision?.rationale ?? "无"}。请给出需要人工核实的关键点。`,
            },
          ]),
          20000,
          "模型解读",
        );
        summary += `\n\n模型解读（基于上述工具结果，未新增数据）：\n${interpretation.slice(0, 800)}`;
        await prisma.agentToolCall.create({
          data: {
            taskId,
            tool: "model_interpretation",
            args: { modelConfigId: task.modelConfigId } as unknown as object,
            cityKey: task.cityAdcode,
            status: "ok",
            resultSummary: "模型解读完成",
            evidence: {} as unknown as object,
            sources: [] as unknown as object,
            durationMs: 0,
          },
        });
      } catch (e) {
        logger.warn("agent_model_interpretation_failed", { taskId, message: errorMessage(e) });
      }
    }

    if (await isRunSuperseded(taskId, runStartedAt)) return;
    const trust = computeTrust({
      quality: ctx.artifacts.quality ?? null,
      datasetCompleteness: ctx.artifacts.dataset?.completeness ?? 0,
      datasetUpdatedAt: ctx.artifacts.dataset?.lastCollectedAt ?? null,
      evidenceCount: evidenceIds.length,
      spatialEvidenceCount: Math.max(0, evidenceIds.length - 2),
      candidateCount: candidates.length,
      modelJudgementComplete: false,
      mode: task.modelConfigId ? "fallback" : "deterministic",
    });
    await prisma.agentTask.update({
      where: { id: taskId },
      data: {
        status: "succeeded",
        progress: 100,
        finishedAt: new Date(),
        summary,
        plan: plan as unknown as object,
        toolCallCount: toolCalls,
        reportId: report?.reportId ?? null,
        trust: trust as unknown as object,
      },
    });
    if (task.conversationId) {
      await prisma.chatMessage.create({
        data: {
          sessionId: task.conversationId,
          role: "assistant",
          content: summary,
          payload: { taskId, candidates: candidates.length, reportId: report?.reportId ?? null } as unknown as object,
        },
      });
    }
  } catch (e) {
    const msg = errorMessage(e);
    logger.warn("agent_task_failed", { taskId, message: msg });
    await prisma.agentTask.update({
      where: { id: taskId },
      data: { status: "failed", error: msg, finishedAt: new Date(), plan: plan as unknown as object, toolCallCount: toolCalls },
    });
    if (task.conversationId) {
      await prisma.chatMessage.create({
        data: { sessionId: task.conversationId, role: "assistant", content: `分析失败：${msg}。未生成任何候选或报告，可重试。`, payload: { taskId, failed: true } as unknown as object },
      });
    }
  }
}

export async function cancelAgentTask(taskId: string): Promise<{ status: string }> {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { status: true, reportId: true } });
  if (!task) throw Errors.notFound("智能体任务");
  if (!["queued", "running"].includes(task.status)) throw Errors.invalid(`任务状态 ${task.status} 不可取消`);
  const updated = await prisma.agentTask.update({
    where: { id: taskId },
    data: { status: "cancelled", finishedAt: new Date(), summary: "用户已取消任务；未写入候选/报告结果。", reportId: null },
  });
  // 取消后不得留下“成功结果”（候选/决策/报告）；证据与工具调用保留用于审计
  if (task.reportId) await prisma.report.deleteMany({ where: { id: task.reportId } });
  await prisma.$transaction([
    prisma.agentCandidate.deleteMany({ where: { taskId } }),
    prisma.agentDecision.deleteMany({ where: { taskId } }),
  ]);
  await clearCandidateLifecycleForTask(taskId).catch(() => undefined);
  return { status: updated.status };
}

export async function retryAgentTask(taskId: string): Promise<{ status: string }> {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { status: true } });
  if (!task) throw Errors.notFound("智能体任务");
  if (!["failed", "cancelled"].includes(task.status)) throw Errors.invalid(`任务状态 ${task.status} 不可重试`);
  await prisma.$transaction([
    prisma.agentCandidate.deleteMany({ where: { taskId } }),
    prisma.agentDecision.deleteMany({ where: { taskId } }),
    prisma.agentTask.update({
      where: { id: taskId },
      data: { status: "queued", progress: 0, error: null, summary: null, finishedAt: null, reportId: null, plan: buildPlan() as unknown as object },
    }),
  ]);
  await clearCandidateLifecycleForTask(taskId).catch(() => undefined);
  setTimeout(() => {
    void runAgentTask(taskId).catch((e: unknown) => logger.error("agent_task_retry_crash", { taskId, err: e }));
  }, 30);
  return { status: "queued" };
}

/** 服务器重启/进程崩溃后的状态恢复：把僵死任务标记失败，不伪装成功。 */
export async function recoverStaleAgentTasks(): Promise<number> {
  const cutoff = new Date(Date.now() - 10 * 60 * 1000);
  const res = await prisma.agentTask.updateMany({
    where: { status: { in: ["queued", "running"] }, updatedAt: { lt: cutoff } },
    data: { status: "failed", error: "服务重启或任务中断，已标记失败，可重试", finishedAt: new Date() },
  });
  return res.count;
}

export async function getAgentTaskDetail(taskId: string, cityAdcode?: string): Promise<AgentTaskDetailDto> {
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    include: {
      candidates: { orderBy: { rank: "asc" } },
      toolCalls: { orderBy: { createdAt: "asc" } },
      evidence: { orderBy: { createdAt: "asc" } },
      decision: true,
      reports: { orderBy: { version: "desc" }, select: { id: true, title: true, version: true, supersedesId: true, createdAt: true } },
      requirementRevision: true,
    },
  });
  if (!task) throw Errors.notFound("智能体任务");
  if (cityAdcode && task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const evidence = task.evidence;
  const quality = (evidence.find((e) => e.kind === "data_quality")?.summary ?? null) as AgentTaskDetailDto["dataQuality"];
  const duplicates = (evidence.find((e) => e.kind === "data_quality")?.summary as { duplicates?: unknown } | null)?.duplicates ?? null;
  const report = task.reportId
    ? await prisma.report.findUnique({ where: { id: task.reportId }, select: { id: true, title: true, createdAt: true, version: true, supersedesId: true } })
    : null;

  return {
    id: task.id,
    conversationId: task.conversationId,
    investigationId: task.investigationId,
    parentTaskId: task.parentTaskId,
    revision: task.revision,
    rawInput: task.rawInput,
    requirementVersion: task.requirementVersion,
    datasetVersion: task.datasetVersion,
    dataFingerprint: task.dataFingerprint,
    cityAdcode: task.cityAdcode,
    status: task.status as AgentTaskDetailDto["status"],
    progress: task.progress,
    requirement: task.requirement as unknown as AgentRequirement,
    plan: (task.plan as unknown as AgentPlanStep[] | null) ?? null,
    summary: task.summary,
    error: task.error,
    reportId: task.reportId,
    modelConfigId: task.modelConfigId,
    toolCallCount: task.toolCallCount,
    mode: (task.mode as "model" | "deterministic" | "fallback") ?? "deterministic",
    modelName: task.modelName,
    modelError: task.modelError,
    modelCalls: task.modelCalls,
    inputTokens: task.inputTokens,
    outputTokens: task.outputTokens,
    budget: (task.budget as unknown as AgentTaskDetailDto["budget"]) ?? null,
    trust: (task.trust as unknown as AgentTaskDetailDto["trust"]) ?? null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    startedAt: task.startedAt?.toISOString() ?? null,
    finishedAt: task.finishedAt?.toISOString() ?? null,
    candidates: task.candidates.map((c) => ({
      id: c.id,
      rank: c.rank,
      name: c.name,
      districtName: c.districtName,
      districtBasis: c.districtBasis,
      centerLng: c.centerLng,
      centerLat: c.centerLat,
      cellM: c.cellM,
      score: c.score,
      grade: c.grade,
      confidence: c.confidence,
      metrics: c.metrics as Record<string, number | string | null>,
      coverage: c.coverage as Record<string, unknown>,
      competition: c.competition as Record<string, unknown>,
      strengths: c.strengths as string[],
      risks: c.risks as string[],
      investigations: c.investigations as string[],
      aiJudgement: c.aiJudgement as AgentTaskDetailDto["candidates"][number]["aiJudgement"],
      evidenceId: c.evidenceId,
      candidateKey: c.candidateKey,
      lifecycle: c.lifecycle,
      matchStatus: c.matchStatus,
      matchConfidence: c.matchConfidence,
    })),
    toolCalls: task.toolCalls.map((t) => ({
      id: t.id,
      tool: t.tool,
      stepIndex: t.stepIndex,
      status: t.status,
      args: t.args,
      resultSummary: t.resultSummary,
      errorMessage: t.errorMessage,
      durationMs: t.durationMs,
      createdAt: t.createdAt.toISOString(),
    })),
    evidence: evidence.map((e) => ({
      id: e.id,
      kind: e.kind,
      label: e.label,
      source: e.source,
      sourceId: e.sourceId,
      cityAdcode: e.cityAdcode,
      algorithmVersion: e.algorithmVersion,
      params: e.params,
      summary: e.summary,
      createdAt: e.createdAt.toISOString(),
    })),
    decision: task.decision
      ? {
          recommendedCandidateId: task.decision.recommendedCandidateId,
          rationale: task.decision.rationale,
          uncertainty: task.decision.uncertainty as string[],
          evidenceIds: task.decision.evidenceIds as string[],
          modelNarrative: task.decision.modelNarrative,
          counterQuestions: (task.decision.counterQuestions as string[] | null) ?? [],
          confidence: task.decision.confidence,
        }
      : null,
    dataQuality: quality,
    duplicateAssessment: duplicates as AgentTaskDetailDto["duplicateAssessment"],
    report: report ? { id: report.id, title: report.title, createdAt: report.createdAt.toISOString() } : null,
    reports: task.reports.map((r) => ({ id: r.id, title: r.title, version: r.version, supersedesId: r.supersedesId, createdAt: r.createdAt.toISOString() })),
    change: task.requirementRevision
      ? {
          changedFields: (task.requirementRevision.changedFields as string[]) ?? [],
          changeSummary: task.requirementRevision.changeSummary,
          previousRequirement: (task.requirementRevision.previousRequirement as unknown as AgentRequirement | null) ?? null,
        }
      : null,
  };
}

export async function listAgentTasks(cityAdcode: string, limit = 20) {
  await recoverStaleAgentTasks();
  return prisma.agentTask.findMany({
    where: { cityAdcode },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      status: true,
      progress: true,
      requirement: true,
      summary: true,
      reportId: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { candidates: true, toolCalls: true } },
    },
  });
}
