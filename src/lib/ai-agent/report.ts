import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { dimensionLegend } from "@/services/evidence";
import type { ReportContent, ReportSection } from "@/services/report";
import type { AgentRequirement } from "@/lib/ai-agent/types";
import { getCandidateChangesForTask } from "@/services/candidate-lifecycle";

const DISCLAIMER =
  "本报告由 ChargeMind V2.5 AI 选址智能体依据真实工具调用结果生成；" +
  "机会评分只反映空间代理指标（需求 POI 密度、服务缺口、竞争分布、数据完整度），不代表投资收益、回本周期或盈利能力；" +
  "需求 POI 存在空间偏置，数据不足的区域不参与推荐；所有关键数值可在证据清单中回溯到分析结果 ID。";

function zhSource(label: string) {
  return label;
}

/**
 * 生成 AI 选址决策报告（落库为 Report，可复用现有 HTML 导出）。
 * 只读取本任务真实落库的候选、决策、证据；不修改任何底层指标。
 */
export async function createAgentReport(taskId: string): Promise<{ id: string; title: string }> {
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    include: {
      candidates: { orderBy: { rank: "asc" } },
      decision: true,
      evidence: { orderBy: { createdAt: "asc" } },
      toolCalls: { orderBy: { createdAt: "asc" } },
      strategyPlan: {
        include: {
          tasks: { orderBy: { orderIndex: "asc" } },
          hypotheses: { orderBy: { code: "asc" } },
          adjustments: { orderBy: { createdAt: "asc" } },
          modelCalls: { orderBy: { createdAt: "asc" } },
        },
      },
    },
  });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.candidates.length === 0 && !task.decision) {
    throw Errors.invalid("任务尚无可用于报告的真实结果");
  }
  const req = task.requirement as unknown as AgentRequirement;
  const quality = task.evidence.find((e) => e.kind === "data_quality")?.summary as
    | { level?: string; occupancy500m?: number; topGridShare?: number }
    | undefined;
  const dataset = task.evidence.find((e) => e.kind === "dataset")?.summary as Record<string, unknown> | undefined;

  const sections: ReportSection[] = [];
  sections.push({
    heading: "报告基本信息",
    body:
      `任务 ${task.id}；调查 ${task.investigationId ?? "legacy"} / 版本 ${task.revision}；城市 ${req.cityName}（${req.cityKey}）；生成时间 ${new Date().toLocaleString("zh-CN")}；` +
      `算法 spatial_v1；本报告由 ${task.toolCallCount} 次真实工具调用产生。`,
    table: {
      headers: ["字段", "值"],
      rows: [
        ["任务状态", task.status],
        ["调查 ID", task.investigationId ?? "未关联（legacy）"],
        ["调查版本", task.revision > 0 ? `V${task.revision}` : "legacy"],
        ["原始输入", (task.rawInput ?? "未保存").slice(0, 120)],
        ["候选区域数", String(task.candidates.length)],
        ["数据处理", "V2.4 空间引擎（并集覆盖 / 需求密度 / 竞争 / 盲区 / 机会评分）"],
        ["报告版本", "V2.7 Phase 1"],
      ],
    },
  });

  sections.push({
    heading: "用户原始投资需求与结构化条件",
    body: `原始描述：${req.notes || "（用户未填写补充说明）"}`,
    table: {
      headers: ["条件", "值", "来源"],
      rows: [
        ["城市", req.cityName, req.sources.cityKey === "explicit" ? "用户明确" : "当前城市上下文"],
        ["区县", req.districts.length > 0 ? req.districts.join("、") : "未限定", req.sources.districts === "explicit" ? "用户明确" : "未指定"],
        ["预算（万元）", req.budgetWan === null ? "未提供" : String(req.budgetWan), req.sources.budgetWan === "explicit" ? "用户明确" : "缺失"],
        ["候选数量", req.targetCount === null ? "未提供" : String(req.targetCount), req.sources.targetCount === "explicit" ? "用户明确" : "缺失"],
        ["偏好场景", req.categories.join("、"), req.sources.categories === "explicit" ? "用户明确" : "默认全部需求类别"],
        ["服务半径（m）", String(req.radiusM), req.sources.radiusM === "explicit" ? "用户明确" : "默认 1000"],
        ["建设类型", req.constraints.join("；") || "充电站（未细分）", req.constraints.length > 0 ? "用户明确" : "默认"],
      ],
    },
    note: "预算仅作为约束记录；缺少建设成本、电价、订单数据，报告不做投资回报测算。",
  });

  sections.push({
    heading: "城市数据情况",
    body: `数据来源：库内高德 POI（amap_webservice / amap_cache）与城市数据集；最后采集时间以证据清单为准。`,
    table: {
      headers: ["指标", "值"],
      rows: [
        ["数据集状态", String(dataset?.status ?? "unknown")],
        ["POI 记录数", String(dataset?.recordCount ?? "-")],
        ["类别完整度", dataset?.completeness !== undefined ? `${(Number(dataset.completeness) * 100).toFixed(0)}%` : "-"],
        ["最后采集时间", String(dataset?.lastCollectedAt ?? "-")],
        ["充电设施数", String(task.candidates.length > 0 ? (task.evidence.find((e) => e.kind === "spatial_coverage")?.summary as { facilityCount?: number } | undefined)?.facilityCount ?? "-" : "-")],
      ],
    },
    note: "完整度是类别覆盖口径，不等于空间覆盖率；需求 POI 主要来自站点周边检索缓存。",
  });

  sections.push({
    heading: "数据质量与代表性",
    body:
      quality?.level === "high"
        ? "需求 POI 空间代表性为高，但仍不能替代真实车流/订单数据。"
        : "需求 POI 空间代表性不足或存在集中分布，机会结论应降级使用。",
    table: {
      headers: ["指标", "值"],
      rows: [
        ["代表性等级", String(quality?.level ?? "unknown")],
        ["500m 格网占用率", quality?.occupancy500m !== undefined ? `${(Number(quality.occupancy500m) * 100).toFixed(1)}%` : "-"],
        ["头部 5% 格网集中度", quality?.topGridShare !== undefined ? `${(Number(quality.topGridShare) * 100).toFixed(0)}%` : "-"],
      ],
    },
    note: "数据不足的区域保留『数据不足』，不参与推荐，也不通过降低阈值制造高潜力盲区。",
  });

  sections.push({
    heading: "AI 分析策略与工具调用",
    body:
      `执行模式：${
        task.mode === "model"
          ? "真实模型自主工具调用（已接入统一策略计划/假设/证据结构）"
          : task.mode === "strategy"
            ? "AI 策略决策引擎（策略计划 → 假设验证 → 动态调整 → 风险研判 → 证据决策）"
            : task.mode === "fallback"
              ? "确定性降级（模型不可用/未通过能力探测）"
              : "确定性分析"
      }；` +
      `模型：${task.modelName ?? "未启用"}；模型调用 ${task.modelCalls} 次；工具调用 ${task.toolCallCount} 次；` +
      `Token：输入 ${task.inputTokens ?? "未提供"} / 输出 ${task.outputTokens ?? "未提供"}（供应商未返回则标记未提供，不估算）。`,
    table: {
      headers: ["工具", "来源", "状态", "耗时(ms)", "结果摘要"],
      rows: task.toolCalls.map((t) => [t.tool, t.source, t.status, String(t.durationMs), (t.resultSummary || t.errorMessage || "").slice(0, 120)]),
    },
    note: task.modelError ? `降级原因：${task.modelError}` : "模型只负责选择/解释，工具执行与证据由服务端完成。",
  });

  const plan = task.strategyPlan;
  if (plan) {
    sections.push({
      heading: "AI 策略计划（V2.9）",
      body:
        `决策目标：${plan.goal}\n` +
        `计划状态：${plan.status}${plan.blockedReason ? `（${plan.blockedReason}）` : ""}；` +
        `调查轮次 ${plan.round}/${plan.maxRounds}；工具预算 ${plan.maxToolCalls} 次；时间预算 ${Math.round(plan.timeBudgetMs / 1000)} 秒。\n` +
        `停止条件：${(plan.stopConditions as string[]).join("；")}。`,
      table: {
        headers: ["编号", "策略任务", "状态", "关联假设", "工具", "结果摘要"],
        rows: plan.tasks.map((t) => [
          t.strategyId,
          t.title,
          t.status,
          t.hypothesisCode ?? "-",
          (t.requiredTools as string[]).join("、") || "服务端研判",
          (t.summary ?? t.error ?? "-").slice(0, 100),
        ]),
      },
      note: "策略任务由服务端创建与执行；模型不直接写库，也不能突破预算。",
    });

    sections.push({
      heading: "AI 策略建议与服务端审核（V2.9 Phase 2）",
      body:
        `执行驱动：${plan.driver === "model_tools" ? "模型 Tool Calling（统一策略结构）" : "确定性策略 + AI 建议" }；` +
        `AI 调用：策略 ${plan.strategyCalls}/${plan.maxStrategyCalls}、假设 ${plan.hypothesisCalls}/${plan.maxHypothesisCalls}、` +
        `调整 ${plan.adjustmentCalls}/${plan.maxAdjustmentCalls}、反向复核 ${plan.challengeCalls}/${plan.maxChallengeCalls}；` +
        `Token：输入 ${plan.modelInputTokens} / 输出 ${plan.modelOutputTokens}。`,
      table: {
        headers: ["用途", "状态", "是否采纳", "校验/拒绝原因", "Token(入/出)"],
        rows: plan.modelCalls.map((m) => [
          m.purpose,
          m.status,
          m.accepted ? "采纳" : "未采纳",
          ((m.validationResult as { errors?: string[] } | null)?.errors ?? []).slice(0, 2).join("；") || (m.errorMessage ?? "-"),
          `${m.inputTokens}/${m.outputTokens}`,
        ]),
      },
      note: "模型输出先经过 Zod 与语义校验；非法工具、非法参数、伪造证据、超预算与跨城市引用均不会执行。原始输出保存在 StrategyModelCall，可在工作台展开查看。",
    });

    sections.push({
      heading: "调查假设验证记录",
      body: `共 ${plan.hypotheses.length} 条假设。没有足够证据时必须标记 inconclusive，不允许强行判定成立或不成立。`,
      table: {
        headers: ["假设", "内容", "状态", "可信度", "结论", "支持/反对证据"],
        rows: plan.hypotheses.map((h) => [
          h.code,
          h.statement,
          h.status,
          h.confidence,
          (h.conclusion ?? "尚未验证").slice(0, 160),
          `${((h.supportingEvidenceIds as string[] | null) ?? []).length} / ${((h.opposingEvidenceIds as string[] | null) ?? []).length}`,
        ]),
      },
      note: "假设结论只来自真实工具证据；未解决事项如实保留。",
    });

    const strategyChanges = plan.adjustments.filter((a) => a.eventType !== "tool_invocation");
    const toolInvocations = plan.adjustments.filter((a) => a.eventType === "tool_invocation");
    if (strategyChanges.length > 0) {
      sections.push({
        heading: "策略动态调整记录",
        body: `共 ${strategyChanges.length} 次真正改变计划的调整：规则触发与 AI 建议均记录来源、审核结果和执行结果。普通工具执行不计入本表。`,
        table: {
          headers: ["轮次", "来源", "触发", "状态", "原因", "触发证据数"],
          rows: strategyChanges.map((a) => [String(a.round), a.source, a.trigger, a.status, a.reason.slice(0, 160), String(((a.triggerEvidenceIds as string[] | null) ?? []).length)]),
        },
      });
    }
    if (toolInvocations.length > 0) {
      sections.push({
        heading: "AI 工具调用建议记录",
        body: `共 ${toolInvocations.length} 次模型工具选择，属于执行建议而非策略改变；全部保留原始参数校验、工具记录与执行结果，供逐轮复核。`,
        table: {
          headers: ["轮次", "触发", "状态", "工具记录", "原因", "执行结果"],
          rows: toolInvocations.map((a) => [
            String(a.round),
            a.trigger,
            a.status,
            a.toolCallId ?? "-",
            a.reason.slice(0, 120),
            JSON.stringify(a.executionResult ?? {}, null, 0).slice(0, 160),
          ]),
        },
      });
    }
  }

  const risk = task.decision?.riskAssessment as
    | {
        candidates?: Array<{ rank: number; name: string; strengths: string[]; weaknesses: string[]; risks: Array<{ label: string; severity: string; detail: string }>; counterEvidence: string[]; unverified: string[] }>;
        overallRisks?: Array<{ label: string; severity: string; detail: string }>;
        counterQuestions?: string[];
        dataGaps?: string[];
      }
    | null;
  if (risk) {
    sections.push({
      heading: "风险研判与反向质疑（V2.9）",
      body:
        `决策类型：${task.decision?.decisionType ?? "insufficient_data"}。` +
        `整体风险：${(risk.overallRisks ?? []).map((r) => `${r.label}（${r.severity}）`).join("；") || "无"}。\n` +
        `数据缺口：${(risk.dataGaps ?? []).join("；") || "未记录"}。\n` +
        `反向质疑：\n${(risk.counterQuestions ?? []).map((q) => `- ${q}`).join("\n") || "无"}`,
      table: {
        headers: ["候选", "主要优势", "主要劣势", "高风险项", "未验证事项"],
        rows: (risk.candidates ?? []).map((c) => [
          `#${c.rank} ${c.name}`,
          c.strengths.join("；") || "-",
          c.weaknesses.join("；") || "-",
          c.risks.filter((r) => r.severity === "high").map((r) => r.label).join("；") || "-",
          c.unverified.join("；"),
        ]),
      },
      note: "风险研判只使用真实指标；未获取车流/订单/成本时不输出任何收益或回本判断。",
    });
  }

  const challenge = task.decision?.challengeReview as
    | {
        summary?: string;
        items?: Array<{ challenge: string; severity: string; suggestedAction: string; relatedHypothesisCodes: string[]; missingEvidence: string[] }>;
        rejected?: Array<{ challenge: string; reason: string }>;
        highSeverityCount?: number;
      }
    | null;
  if (challenge && (challenge.items?.length ?? 0) > 0) {
    sections.push({
      heading: "AI 反向策略复核",
      body:
        `${challenge.summary ?? ""}\n` +
        `高风险挑战 ${challenge.highSeverityCount ?? 0} 条；被服务端拒绝的挑战 ${challenge.rejected?.length ?? 0} 条（引用伪造或不属于本任务的证据）。`,
      table: {
        headers: ["挑战", "严重度", "关联假设", "建议动作", "缺失证据"],
        rows: (challenge.items ?? []).map((c) => [
          c.challenge,
          c.severity,
          (c.relatedHypothesisCodes ?? []).join("、") || "-",
          c.suggestedAction,
          (c.missingEvidence ?? []).join("；") || "-",
        ]),
      },
      note: "反向复核只解释风险，不新增事实；高严重度挑战会触发服务端下调决策类型。",
    });
  }

  sections.push({
    heading: "空间分析方法",
    body:
      "多半径覆盖（并集/重叠/未覆盖）、需求密度（9 类需求权重）、竞争设施（多半径/最近站/重叠）、服务盲区（高/中/低/数据不足）、投资机会评分（需求 0.35 / 缺口 0.30 / 竞争 0.20 / 完整度 0.15）。全部由 V2.4 空间引擎计算，AI 不修改原始结果。",
    note: "机会评分公式与参数见证据清单中的 SpatialAnalysisResult；评分不是收益预测。",
  });

  if (task.candidates.length > 0) {
    sections.push({
      heading: "候选区域列表",
      body: `共 ${task.candidates.length} 个候选区域；区域名称按最近区县中心近似命名，区县归属为近似值，需以实地/权威边界复核。`,
      table: {
        headers: ["排名", "名称", "坐标", "机会分", "等级", "置信度", "区县依据"],
        rows: task.candidates.map((c) => [
          `#${c.rank}`,
          c.name,
          `${c.centerLng.toFixed(6)}, ${c.centerLat.toFixed(6)}`,
          c.score.toFixed(1),
          c.grade,
          c.confidence,
          c.districtBasis ?? "无",
        ]),
      },
    });

    sections.push({
      heading: "候选区域横向比较",
      body: "比较维度：需求代理、供给缺口、竞争压力、数据完整度、最近站距离。所有数值来自机会分析结果。",
      table: {
        headers: ["候选", "需求分", "缺口分", "竞争分", "最近站(m)", "半径内站数", "机会分"],
        rows: task.candidates.map((c) => {
          const m = c.metrics as Record<string, number | null>;
          return [
            `#${c.rank} ${c.name}`,
            String(m.demandScore ?? "-"),
            String(m.supplyGapScore ?? "-"),
            String(m.competitionScore ?? "-"),
            String(m.nearestFacilityM ?? "-"),
            String(m.facilityWithinRadius ?? "-"),
            c.score.toFixed(1),
          ];
        }),
      },
    });

    for (const c of task.candidates) {
      const ai = c.aiJudgement as
        | { strengths?: string[]; weaknesses?: string[]; risks?: string[]; counterQuestions?: string[]; recommendation?: string; confidence?: string }
        | null;
      sections.push({
        heading: `候选 #${c.rank}：${c.name}`,
        body:
          `优势：${(c.strengths as string[]).join("；") || "无高置信优势"}。\n` +
          `风险：${(c.risks as string[]).join("；") || "无"}。\n` +
          `建议调查：${(c.investigations as string[]).join("；") || "无"}。` +
          (ai
            ? `\n\nAI 深度研判（基于上述真实指标）：\n优势：${(ai.strengths ?? []).join("；") || "未提供"}\n劣势：${(ai.weaknesses ?? []).join("；") || "未提供"}\n风险：${(ai.risks ?? []).join("；") || "未提供"}\n反向质疑：${(ai.counterQuestions ?? []).join("；") || "未提供"}\n结论等级：${ai.recommendation ?? "未提供"}（服务端可信度约束后）`
            : "\n\n本次未启用模型研判。"),
        table: {
          headers: ["指标", "值"],
          rows: [
            ["机会分 / 等级", `${c.score.toFixed(1)} / ${c.grade}`],
            ["置信度（服务端约束后）", c.confidence],
            ["中心坐标", `${c.centerLng.toFixed(6)}, ${c.centerLat.toFixed(6)}`],
            ["格网尺寸（m）", String(c.cellM)],
          ],
        },
      });
    }
  } else {
    sections.push({
      heading: "候选区域",
      body: "本次没有满足条件且可评估的候选区域。系统拒绝在数据不足时生成虚假候选。",
    });
  }

  const counterQuestions = (task.decision?.counterQuestions as string[] | null) ?? [];
  sections.push({
    heading: "AI 深度研判与反向质疑",
    body:
      (task.decision?.modelNarrative ? `模型研判：${task.decision.modelNarrative}\n\n` : "") +
      (counterQuestions.length > 0
        ? `反向质疑：\n${counterQuestions.map((q) => `- ${q}`).join("\n")}`
        : "本次没有模型反向质疑（确定性模式或模型未提供）。"),
    note: "模型只能解释真实指标，不得修改分数、证据或可信度。",
  });

  const trust = task.trust as
    | {
        data?: { level?: string; reasons?: string[] };
        algorithm?: { level?: string; reasons?: string[] };
        explanation?: { level?: string; reasons?: string[] };
        investment?: { level?: string; reasons?: string[] };
        notes?: string[];
      }
    | null;
  if (trust) {
    sections.push({
      heading: "决策可信度（服务端计算）",
      body: "四类可信度分别计算，不合并为单一精确分数；模型不能覆盖。",
      table: {
        headers: ["维度", "等级", "依据"],
        rows: [
          ["数据可信度", trust.data?.level ?? "-", (trust.data?.reasons ?? []).join("；")],
          ["算法计算可信度", trust.algorithm?.level ?? "-", (trust.algorithm?.reasons ?? []).join("；")],
          ["AI 解释质量", trust.explanation?.level ?? "-", (trust.explanation?.reasons ?? []).join("；")],
          ["投资决策可信度", trust.investment?.level ?? "-", (trust.investment?.reasons ?? []).join("；")],
        ],
      },
      note: "数据代表性低时，即使模型给出高置信推荐，结论也会被服务端降级。",
    });
  }

  sections.push({
    heading: "推荐方案与依据",
    body: task.decision?.rationale ?? "无推荐：数据不足或没有满足约束的候选。",
    note: "推荐仅代表值得进一步考察，不代表投资建议。",
  });

  const compare = await getCandidateChangesForTask(taskId);
  if (compare.hasPrevious && compare.changes.length > 0) {
    const c: Record<string, number> = compare.summary;
    const rows = compare.changes.map((ch) => {
      const item = ch as { candidateKey?: string; changeType?: string; summary?: string; cause?: string; causeConfidence?: string; decisionImpact?: string };
      return [
        item.candidateKey ?? "legacy/无身份",
        item.changeType ?? "unknown",
        item.summary ?? "",
        item.cause ?? "unknown",
        item.causeConfidence ?? "low",
        item.decisionImpact ?? "unknown",
      ];
    });
    sections.push({
      heading: "跨版本候选变化（相对上一版本）",
      body: `对比 V${compare.previousRevision ?? "?"} → V${task.revision}：新增 ${c.new ?? 0}、持续 ${c.active ?? 0}、变化 ${c.changed ?? 0}、淘汰 ${c.eliminated ?? 0}、重新激活 ${c.reactivated ?? 0}、待确认 ${c.pending_review ?? 0}。变化原因由服务端规则分类；无法确定时为 unknown，不编造数据更新或需求变化。`,
      table: {
        headers: ["candidateKey", "变化", "摘要", "原因", "原因置信度", "决策影响"],
        rows,
      },
    });
  } else if (compare.hasPrevious) {
    sections.push({
      heading: "跨版本候选变化（相对上一版本）",
      body: "上一版本存在，但该版本候选没有建立稳定身份（历史数据未回填 candidateKey），系统不做猜测性对比。",
    });
  }

  sections.push({
    heading: "尚未获取的数据与后续调查",
    body:
      "未接入：真实车流、充电订单、人口、电价、建设成本、场站枪数/功率/利用率、车位产权。\n" +
      "后续调查：现场踏勘车位与电容、物业谈判、周边场站运营数据、区域控规与补贴政策。",
    table: {
      headers: ["缺失项", "影响"],
      rows: [
        ["真实需求（车流/订单）", "无法验证 POI 代理需求"],
        ["建设与运营成本", "无法测算投资回报/回本周期"],
        ["场站运营数据", "无法评估竞争强度与价格"],
        ["车位产权/电容", "无法确认可建性"],
      ],
    },
  });

  sections.push({
    heading: "证据清单（关键数值可追溯）",
    body: `共 ${task.evidence.length} 条证据；每条包含来源、城市、参数与算法版本。`,
    table: {
      headers: ["证据 ID", "类型", "来源", "来源 ID", "算法版本", "生成时间"],
      rows: task.evidence.map((e) => [
        e.id,
        e.kind,
        `${zhSource(e.source)}${e.sourceId ? `:${e.sourceId}` : ""}`,
        e.sourceId ?? "-",
        e.algorithmVersion ?? "-",
        e.createdAt.toISOString(),
      ]),
    },
    note: "报告数值来自上述证据；AI 仅做解释，不修改底层指标。",
  });

  const content: ReportContent = {
    modelVersion: "v26_agent",
    generatedAt: new Date().toISOString(),
    city: { key: req.cityKey, name: req.cityName, adcode: req.cityKey },
    candidate: null,
    sections,
    evidence: null,
    legend: dimensionLegend(),
    missing: [
      { item: "真实车流/订单", reason: "未接入", impact: "需求为 POI 代理" },
      { item: "建设/运营成本", reason: "未接入", impact: "无法测算回报" },
      { item: "枪数/功率/价格", reason: "数据源未提供", impact: "竞争只反映空间分布" },
    ],
    dataSources: ["高德 POI（amap_webservice / amap_cache）", "V2.4 空间分析结果", "城市数据集统计"],
    disclaimer: DISCLAIMER,
  };

  const title = `AI 选址决策报告 · ${req.cityName} · ${new Date().toISOString().slice(0, 10)}`;
  // V2.7：同一任务的报告保留历史版本，supersedesId 指向上一份；不覆盖/删除旧报告
  const report = await prisma.$transaction(async (tx) => {
    // 行锁：同一任务并发生成报告时串行分配 version，避免 (taskId,version) 唯一键冲突
    await tx.$queryRaw`SELECT id FROM "AgentTask" WHERE id = ${taskId} FOR UPDATE`;
    const previous = await tx.report.findFirst({ where: { taskId }, orderBy: { version: "desc" }, select: { id: true, version: true } });
    const created = await tx.report.create({
      data: {
        title,
        cityKey: req.cityKey,
        taskId,
        version: (previous?.version ?? 0) + 1,
        supersedesId: task.reportId ?? previous?.id ?? null,
        content: content as unknown as object,
        status: "final",
      },
    });
    await tx.agentTask.update({ where: { id: taskId }, data: { reportId: created.id } });
    return created;
  });
  return { id: report.id, title };
}
