import { prisma } from "@/lib/prisma";
import { executeTool, TOOL_MAP, type ToolResult } from "@/services/agent-tools";
import { chatWithUserModel } from "@/services/model-client";
import { CITIES } from "@/config/cities";
import { logger } from "@/lib/logger";

/**
 * Agent 编排器：理解任务 → 提取城市/区域 → 计划 → 真实工具执行 → 结论与证据。
 *
 * 可靠性设计：
 * - 规划器为确定性规则实现（无模型也能完成全流程）；模型仅做可选的结论解读。
 * - 工具结果直接来自服务层真实执行；失败原样上报，绝不编造。
 * - 结论置信度由数据完整度与失败工具数确定性分级（high/medium/low）。
 * - 模拟数据（isSimulated）在事件与结论中强制透传标注。
 */

export interface AgentEvent {
  type: "step" | "tool_call" | "tool_result" | "message" | "card" | "conclusion" | "error" | "done";
  step?: { index: number; total: number; name: string; status: "running" | "done" | "failed" | "skipped" };
  tool?: { name: string; label: string; args: unknown; callId?: string };
  result?: { callId: string; summary: string; evidence: string[]; sources: string[]; isSimulated: boolean; error: string | null; durationMs: number };
  text?: string;
  card?: { kind: string; title: string; data: unknown };
  conclusion?: { text: string; confidence: "high" | "medium" | "low"; confidenceReason: string; evidence: string[]; recommended: Array<{ name: string; candidateId: string; total: number; reason: string }> };
}

interface TaskContext {
  cityKey: string;
  cityName: string;
  areaKeyword: string;
  anchor: { id: string; name: string; lng: number; lat: number } | null;
  candidateIds: string[];
  toolFailures: string[];
  evidence: string[];
  sources: Set<string>;
  anySimulated: boolean;
  scoreRanking: Array<{ candidateId: string; name: string; total: number; evaluableWeight: number; rank: number }> | null;
}

/** 确定性任务理解：从自然语言提取城市与区域关键词（不依赖模型）。 */
export function parseTask(input: string): { cityKey: string; cityName: string; areaKeyword: string } {
  const city = CITIES.find((c) => input.includes(c.name)) ?? CITIES[0]!;
  let rest = input;
  const ci = rest.indexOf(city.name);
  if (ci >= 0) rest = rest.slice(ci + city.name.length);
  rest = rest.replace(/^(市)?/, "");
  const stopWords = ["是否", "适合", "分析", "帮我", "推荐", "建设", "新建", "布局", "充电", "评估", "考察", "位置", "的", "。", "，", "？", "?"];
  let area = rest;
  for (const w of stopWords) {
    const idx = area.indexOf(w);
    if (idx > 0) area = area.slice(0, idx);
  }
  area = area.trim().slice(0, 30);
  if (!area) area = city.focusArea?.name.replace("（示意）", "") ?? `${city.name}中心`;
  return { cityKey: city.key, cityName: city.name, areaKeyword: area };
}

export interface RunOptions {
  sessionId: string;
  input: string;
  modelConfigId?: string | null;
  withAiInterpretation: boolean;
  emit: (e: AgentEvent) => void;
}

const PLAN_STEPS = [
  "理解任务与提取城市/区域",
  "生成分析计划",
  "定位区域锚点（地点搜索）",
  "查询周边POI与需求锚点",
  "查询现有充电竞争设施",
  "区域覆盖统计",
  "生成候选位置",
  "道路可达性分析",
  "六维评分",
  "多方案对比",
  "输出推荐结论与证据",
];

export async function runAgent(opts: RunOptions): Promise<void> {
  const { sessionId, input, emit } = opts;
  const ctx: TaskContext = {
    cityKey: "", cityName: "", areaKeyword: "", anchor: null,
    candidateIds: [], toolFailures: [], evidence: [], sources: new Set(),
    anySimulated: false, scoreRanking: null,
  };
  const total = PLAN_STEPS.length;
  let stepIdx = 0;
  const step = (status: "running" | "done" | "failed" | "skipped") => {
    emit({ type: "step", step: { index: stepIdx, total, name: PLAN_STEPS[stepIdx - 1] ?? "", status } });
  };
  const nextStep = () => { stepIdx++; emit({ type: "step", step: { index: stepIdx, total, name: PLAN_STEPS[stepIdx - 1] ?? "", status: "running" } }); };

  async function callTool(name: string, args: unknown): Promise<ToolResult | null> {
    const tool = TOOL_MAP.get(name)!;
    emit({ type: "tool_call", tool: { name, label: tool.label, args } });
    const { result, error, callId, durationMs } = await executeTool(name, args, sessionId);
    emit({
      type: "tool_result",
      result: {
        callId, summary: result?.summary ?? error ?? "失败",
        evidence: result?.evidence ?? [], sources: result?.sources ?? [],
        isSimulated: result?.isSimulated ?? false, error, durationMs,
      },
    });
    if (result) {
      ctx.evidence.push(...result.evidence.slice(0, 3));
      result.sources.forEach((s) => ctx.sources.add(s));
      if (result.isSimulated) ctx.anySimulated = true;
      return result;
    }
    ctx.toolFailures.push(`${tool.label}：${error}`);
    return null;
  }

  try {
    // 步骤1：理解任务
    nextStep();
    const task = parseTask(input);
    ctx.cityKey = task.cityKey; ctx.cityName = task.cityName; ctx.areaKeyword = task.areaKeyword;
    emit({ type: "message", text: `任务理解：城市=${task.cityName}，区域=${task.areaKeyword}。目标：评估充电设施建设适宜性并推荐候选位置。` });
    step("done");

    // 步骤2：计划
    nextStep();
    emit({ type: "message", text: `分析计划（${total} 步）：${PLAN_STEPS.slice(2).join(" → ")}。数据通路：优先服务端高德 Web 服务；未配置 Key 时降级库内真实样本并显式标注。` });
    step("done");

    // 步骤3：定位区域锚点
    nextStep();
    const searchResult = await callTool("place_search", { keywords: task.areaKeyword, city: task.cityName });
    const firstPoi = searchResult
      ? (searchResult.data as { pois: Array<{ id: string; name: string; lng: number | null; lat: number | null }> }).pois.find((p) => p.lng !== null && p.lat !== null)
      : null;
    if (firstPoi) {
      ctx.anchor = { id: firstPoi.id, name: firstPoi.name, lng: firstPoi.lng!, lat: firstPoi.lat! };
    } else {
      // 降级：库内匹配或城市已验证焦点区（如实标注，不编造坐标）
      const dbMatch = await prisma.poi.findFirst({ where: { name: { contains: task.areaKeyword } } });
      const city = CITIES.find((c) => c.key === task.cityKey)!;
      if (dbMatch) {
        ctx.anchor = { id: dbMatch.id, name: dbMatch.name, lng: dbMatch.lng, lat: dbMatch.lat };
        emit({ type: "message", text: `搜索不可用，降级使用库内真实锚点「${dbMatch.name}」（阶段0核对样本）。` });
        ctx.sources.add("db_sample:anchor");
      } else if (city.focusArea?.verified) {
        ctx.anchor = { id: `focus-${city.key}`, name: city.focusArea.name, lng: city.focusArea.center[0], lat: city.focusArea.center[1] };
        emit({ type: "message", text: `搜索不可用，使用已验证焦点区「${city.focusArea.name}」（阶段0真实定位）。` });
        ctx.sources.add("stage0_verified:focus_area");
      } else {
        emit({ type: "message", text: `无法定位区域锚点：搜索失败且库内无匹配、城市焦点区未验证。任务终止（不猜测坐标）。失败原因：${ctx.toolFailures.join("；")}` });
        step("failed");
        emit({ type: "conclusion", conclusion: { text: "无法完成分析：区域锚点定位失败。请配置 Web 服务 Key 或换用已验证区域（如深圳南山科技园）。", confidence: "low", confidenceReason: "锚点定位失败，无数据支撑", evidence: [], recommended: [] } });
        emit({ type: "done" });
        return;
      }
    }
    emit({ type: "card", card: { kind: "anchor", title: `区域锚点：${ctx.anchor.name}`, data: ctx.anchor } });
    step("done");

    // 步骤4：周边POI
    nextStep();
    const nearby = await callTool("nearby_search", { lng: ctx.anchor.lng, lat: ctx.anchor.lat, radii: [500, 1000, 2000] });
    if (nearby) emit({ type: "card", card: { kind: "nearby", title: "周边设施统计", data: nearby.data } });
    step(nearby ? "done" : "failed");

    // 步骤5：竞争设施
    nextStep();
    const charging = await callTool("charging_query", { lng: ctx.anchor.lng, lat: ctx.anchor.lat, radiusM: 2000 });
    if (charging) emit({ type: "card", card: { kind: "charging", title: "现有充电站（竞争）", data: charging.data } });
    step(charging ? "done" : "failed");

    // 步骤6：覆盖统计
    nextStep();
    const stats = await callTool("area_stats", { centerLng: ctx.anchor.lng, centerLat: ctx.anchor.lat, spanM: 3000, cellM: 500 });
    if (stats) emit({ type: "card", card: { kind: "coverage", title: "区域覆盖格网", data: stats.data } });
    step(stats ? "done" : "failed");

    // 步骤7：生成候选（锚点 + 覆盖缺口格网中心，确定性派生）
    nextStep();
    const gapCells = stats ? (stats.data as { topGapCells: Array<{ centerLng: number; centerLat: number; nearestM: number }> }).topGapCells : [];
    const candidateSpecs = [
      { name: `${ctx.areaKeyword}·锚点周边`, lng: ctx.anchor.lng, lat: ctx.anchor.lat, note: `锚点「${ctx.anchor.name}」位置（Agent 派生候选，非真实储备地块）` },
      ...gapCells.slice(0, 2).map((c, i) => ({
        name: `${ctx.areaKeyword}·缺口格网${i + 1}`, lng: c.centerLng, lat: c.centerLat,
        note: `覆盖缺口格网中心（距最近站样本 ${c.nearestM}m，样本口径下限；Agent 派生候选）`,
      })),
    ];
    for (const spec of candidateSpecs.slice(0, 3)) {
      const created = await prisma.candidate.create({ data: spec });
      ctx.candidateIds.push(created.id);
    }
    emit({ type: "card", card: { kind: "candidates", title: `生成 ${ctx.candidateIds.length} 个候选`, data: candidateSpecs.slice(0, 3) } });
    ctx.evidence.push(`候选派生规则：锚点位置 + 覆盖缺口最大的 ${Math.min(2, gapCells.length)} 个格网中心`);
    step("done");

    // 步骤8：可达性（失败明示，不用直线冒充）
    nextStep();
    if (ctx.candidateIds[0]) {
      const cand = await prisma.candidate.findUnique({ where: { id: ctx.candidateIds[0] } });
      const route = cand
        ? await callTool("route_plan", { origin: `${ctx.anchor.lng},${ctx.anchor.lat}`, destination: `${cand.lng},${cand.lat}` })
        : null;
      step(route ? "done" : "failed");
      if (!route) emit({ type: "message", text: "可达性未实测（需 Web 服务 Key）：评分中该维度将标记不可评估，不以直线距离冒充。" });
    } else {
      step("skipped");
    }

    // 步骤9：六维评分
    nextStep();
    const scoreResult = ctx.candidateIds.length > 0
      ? await callTool("candidate_score", { candidateIds: ctx.candidateIds, refreshMetrics: true })
      : null;
    if (scoreResult) {
      const ranking = (scoreResult.data as { ranking: Array<{ candidateId: string; name: string; total: number; evaluableWeight: number; rank: number }> }).ranking;
      ctx.scoreRanking = ranking;
      emit({ type: "card", card: { kind: "scores", title: "六维评分排名", data: scoreResult.data } });
    }
    step(scoreResult ? "done" : "failed");

    // 步骤10：对比
    nextStep();
    if (ctx.candidateIds.length >= 2) {
      const cmp = await callTool("compare_candidates", { candidateIds: ctx.candidateIds.slice(0, 3) });
      if (cmp) emit({ type: "card", card: { kind: "compare", title: "多方案对比", data: cmp.data } });
      step(cmp ? "done" : "failed");
    } else {
      step("skipped");
    }

    // 步骤11：结论
    nextStep();
    const avgCompleteness = ctx.scoreRanking && ctx.scoreRanking.length > 0
      ? ctx.scoreRanking.reduce((s, r) => s + r.evaluableWeight, 0) / ctx.scoreRanking.length
      : 0;
    let confidence: "high" | "medium" | "low" = "high";
    const reasons: string[] = [];
    if (ctx.toolFailures.length > 0) { confidence = "medium"; reasons.push(`${ctx.toolFailures.length} 个工具失败（${ctx.toolFailures.map((f) => f.split("：")[0]).join("、")}）`); }
    if (avgCompleteness < 0.8) { confidence = "medium"; reasons.push(`平均数据完整度 ${Math.round(avgCompleteness * 100)}%`); }
    if (avgCompleteness < 0.5 || ctx.toolFailures.length >= 3 || !ctx.scoreRanking) { confidence = "low"; reasons.push("关键数据不足，结论仅供方向参考"); }
    if (ctx.anySimulated) { confidence = "low"; reasons.push("含模拟数据成分"); }
    if (reasons.length === 0) reasons.push("全部工具成功且数据完整度≥80%");

    const recommended = (ctx.scoreRanking ?? []).slice(0, 3).map((r) => ({
      name: r.name, candidateId: r.candidateId, total: r.total,
      reason: `six_dim_v1 总分 ${r.total}（排名第 ${r.rank}，数据完整度 ${Math.round(r.evaluableWeight * 100)}%）`,
    }));
    const suitability = ctx.scoreRanking && ctx.scoreRanking[0] && ctx.scoreRanking[0].total >= 50
      ? "从现有数据看存在值得进一步考察的机会点"
      : "现有数据下机会有限或数据不足以支撑积极结论";
    const conclusionText =
      `【${ctx.cityName}·${ctx.areaKeyword}】${suitability}。` +
      (recommended.length > 0 ? `推荐优先考察：${recommended.map((r, i) => `${i + 1}) ${r.name}（${r.total} 分）`).join("；")}。` : "未能生成可评分候选。") +
      ` 口径提示：six_dim_v1 为演示口径未经业务验证；竞品为站点级数据（无枪数/价格/利用率）；${ctx.anySimulated ? "含模拟数据成分，已标注。" : "全部结论基于真实数据。"}` +
      (ctx.toolFailures.length > 0 ? ` 失败工具：${ctx.toolFailures.join("；")}。` : "");

    // 可选 AI 解读（用户配置驱动；未配置绝不发起调用）
    if (opts.withAiInterpretation && opts.modelConfigId) {
      try {
        emit({ type: "message", text: "正在调用您配置的模型生成解读…" });
        const interpretation = await chatWithUserModel(opts.modelConfigId, [
          { role: "system", content: "你是充电设施选址分析助手。基于给定真实数据 JSON 输出 3-5 条业务解读要点。不得编造数据中不存在的数字；不得把模拟数据描述为真实数据；演示口径必须提示未经业务验证；数据不足时明确降低结论强度。" },
          { role: "user", content: JSON.stringify({ conclusion: conclusionText, confidence, ranking: ctx.scoreRanking, failures: ctx.toolFailures, anySimulated: ctx.anySimulated }) },
        ]);
        emit({ type: "message", text: `【AI 解读（用户配置模型，仅供参考）】\n${interpretation}` });
      } catch (e) {
        emit({ type: "message", text: `AI 解读失败（${e instanceof Error ? e.message : "模型调用错误"}），不影响上述数据结论。` });
      }
    } else if (opts.withAiInterpretation && !opts.modelConfigId) {
      emit({ type: "message", text: "未配置模型：跳过 AI 解读（不发起任何模型调用）。可在设置页添加模型配置。" });
    }

    emit({
      type: "conclusion",
      conclusion: { text: conclusionText, confidence, confidenceReason: reasons.join("；"), evidence: ctx.evidence.slice(0, 12), recommended },
    });
    step("done");

    await prisma.chatMessage.create({
      data: {
        sessionId, role: "assistant", content: conclusionText,
        payload: { confidence, confidenceReason: reasons.join("；"), evidence: ctx.evidence.slice(0, 12), recommended, sources: [...ctx.sources], anySimulated: ctx.anySimulated, candidateIds: ctx.candidateIds },
      },
    });
    emit({ type: "done" });
  } catch (e) {
    logger.error("agent_run_failed", { err: e });
    emit({ type: "error", text: `任务执行异常：${e instanceof Error ? e.message : "未知错误"}（已完成步骤的工具记录仍可查）` });
    emit({ type: "done" });
  }
}