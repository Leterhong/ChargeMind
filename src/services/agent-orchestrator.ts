import { prisma } from "@/lib/prisma";
import { executeTool, TOOL_MAP, type ToolResult } from "@/services/agent-tools";
import { chatWithUserModel } from "@/services/model-client";
import { haversineM } from "@/services/scoring";
import { MODEL_VERSION } from "@/services/decision-engine";
import { CITIES } from "@/config/cities";
import { MUNICIPALITY_ADCODES, resolveCity } from "@/lib/city";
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
  /** 需求锚点：真实的住宅/写字楼/商圈/枢纽点位，用于候选位置的可达性实测 */
  demandAnchors: Array<{ name: string; lng: number; lat: number }>;
  candidateIds: string[];
  toolFailures: string[];
  evidence: string[];
  sources: Set<string>;
  anySimulated: boolean;
  scoreRanking: Array<{ candidateId: string; name: string; total: number; evaluableWeight: number; rank: number }> | null;
}

/**
 * 确定性任务理解：从自然语言提取区域关键词（不依赖模型）。
 *
 * V2.3：城市不再来自硬编码 3 城，而是「当前城市上下文 + 行政区划表」：
 * - 默认使用当前城市（Cookie `cm_city`），保证 Agent 与页面看到同一个城市；
 * - 若用户显式点名其他城市，直接拒绝并提示先切换城市（不允许"页面成都、分析深圳"）；
 * - 城市名匹配来自 `AdministrativeRegion`（覆盖全国 389 个可选城市）。
 */
export async function parseTask(input: string, currentCityAdcode: string): Promise<{ cityKey: string; cityName: string; areaKeyword: string }> {
  const current = await resolveCity(currentCityAdcode);
  if (!current) throw new Error(`当前城市（${currentCityAdcode}）不存在或未启用，请先在顶栏重新选择城市`);

  const rows = await prisma.administrativeRegion.findMany({
    where: { enabled: true, OR: [{ level: "city" }, { adcode: { in: [...MUNICIPALITY_ADCODES] } }] },
    select: { adcode: true, name: true, shortName: true, level: true, parentAdcode: true },
  });
  const named = rows
    .map((r) => ({ ...r, key: (r.shortName ?? r.name).replace(/市$/, "") }))
    .filter((r) => r.key.length >= 2 && input.includes(r.key))
    // 长名优先（"吉林市" vs "吉林"），避免歧义
    .sort((a, b) => b.key.length - a.key.length)[0];

  if (named) {
    const namedCity = await resolveCity(named.adcode);
    if (namedCity && namedCity.adcode !== current.adcode) {
      throw new Error(`当前城市为「${current.name}」，本次任务提到的是「${namedCity.name}」。请先在顶栏切换到${namedCity.name}后再发起分析，避免跨城市混用数据`);
    }
  }

  const removeName = named?.key ?? current.shortName.replace(/市$/, "");
  let rest = input;
  const ci = rest.indexOf(removeName);
  if (ci >= 0) rest = rest.slice(ci + removeName.length);
  rest = rest.replace(/^(市)?/, "");
  const stopWords = ["是否", "适合", "分析", "帮我", "推荐", "建设", "新建", "布局", "充电", "评估", "考察", "位置", "的", "。", "，", "？", "?"];
  let area = rest;
  for (const w of stopWords) {
    const idx = area.indexOf(w);
    if (idx > 0) area = area.slice(0, idx);
  }
  area = area.trim().slice(0, 30);
  if (!area) {
    const demo = CITIES.find((c) => c.adcode === current.adcode);
    area = demo?.focusArea?.name.replace("（示意）", "") ?? `${current.shortName ?? current.name}中心`;
  }
  return { cityKey: current.adcode, cityName: current.name, areaKeyword: area };
}

export interface RunOptions {
  sessionId: string;
  input: string;
  /** 当前城市（Cookie cm_city 解析结果），Agent 默认在该城市内分析 */
  currentCityAdcode: string;
  modelConfigId?: string | null;
  withAiInterpretation: boolean;
  emit: (e: AgentEvent) => void;
  /** 资源归属（访客 ID）；用于工具生成的报告等落库数据 */
  ownerKey?: string | null;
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
    cityKey: "", cityName: "", areaKeyword: "", anchor: null, demandAnchors: [],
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
    const { result, error, callId, durationMs } = await executeTool(name, args, sessionId, opts.ownerKey ?? null);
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
    const task = await parseTask(input, opts.currentCityAdcode);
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
      const dbMatch = await prisma.poi.findFirst({ where: { name: { contains: task.areaKeyword }, cityKey: task.cityKey } });
      const demoCity = CITIES.find((c) => c.adcode === task.cityKey);
      const cityInfo = await resolveCity(task.cityKey);
      if (dbMatch) {
        ctx.anchor = { id: dbMatch.id, name: dbMatch.name, lng: dbMatch.lng, lat: dbMatch.lat };
        emit({ type: "message", text: `搜索不可用，降级使用库内真实锚点「${dbMatch.name}」（阶段0核对样本）。` });
        ctx.sources.add("db_sample:anchor");
      } else if (demoCity?.focusArea?.verified) {
        ctx.anchor = { id: `focus-${demoCity.key}`, name: demoCity.focusArea.name, lng: demoCity.focusArea.center[0], lat: demoCity.focusArea.center[1] };
        emit({ type: "message", text: `搜索不可用，使用已验证焦点区「${demoCity.focusArea.name}」（阶段0真实定位）。` });
        ctx.sources.add("stage0_verified:focus_area");
      } else if (cityInfo?.center) {
        // 全国其他城市：用行政区划中心点降级（真实坐标，但只是城市级精度，明确标注）
        ctx.anchor = {
          id: `city-center-${cityInfo.adcode}`,
          name: `${cityInfo.name}中心（行政区划中心点）`,
          lng: cityInfo.center[0],
          lat: cityInfo.center[1],
        };
        emit({ type: "message", text: `搜索不可用，降级使用「${cityInfo.name}」行政区划中心点作为锚点（城市级精度，非具体片区，结论需谨慎；建议配置 Web 服务 Key 或输入更具体区域）。` });
        ctx.sources.add("amap_district:city_center");
      } else {
        emit({ type: "message", text: `无法定位区域锚点：搜索失败且库内无匹配、区划无中心点。任务终止（不猜测坐标）。失败原因：${ctx.toolFailures.join("；")}` });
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

    // 从周边真实 POI 中提取「需求锚点」——候选位置的可达性必须以这些需求点为起点实测
    if (nearby) {
      type NearbyPoi = { id: string; name: string; lng: number; lat: number; distanceM: number };
      const data = nearby.data as { byCategory?: Array<{ key: string; pois?: NearbyPoi[] }> };
      const demandKeys = ["residential", "office", "mall", "transit_hub"];
      for (const k of demandKeys) {
        const cat = data.byCategory?.find((c) => c.key === k);
        const top = cat?.pois?.[0];
        if (top && ctx.demandAnchors.length < 3) {
          ctx.demandAnchors.push({ name: top.name, lng: top.lng, lat: top.lat });
        }
      }
      if (ctx.demandAnchors.length > 0) {
        emit({
          type: "message",
          text: `需求锚点（真实 POI，取各需求类最近主体）：${ctx.demandAnchors.map((a) => a.name).join("、")}。候选位置的可达性将从这些需求点出发实测驾车路径。`,
        });
        ctx.evidence.push(`需求锚点取自周边真实 POI：${ctx.demandAnchors.map((a) => a.name).join("、")}`);
      } else {
        // 周边没有需求类主体 → 用区域锚点代替，并明确标注这不是真实需求点
        ctx.demandAnchors.push({ name: `${ctx.anchor.name}（代需求锚点）`, lng: ctx.anchor.lng, lat: ctx.anchor.lat });
        emit({ type: "message", text: "周边未检索到住宅/写字楼/商业/枢纽类主体，暂以区域锚点代需求锚点（可达性结论强度降低）。" });
      }
    }
    step(nearby ? "done" : "failed");

    // 步骤5：竞争设施
    nextStep();
    const charging = await callTool("charging_query", { lng: ctx.anchor.lng, lat: ctx.anchor.lat, radiusM: 2000, cityKey: ctx.cityKey });
    if (charging) emit({ type: "card", card: { kind: "charging", title: "现有充电站（竞争）", data: charging.data } });
    step(charging ? "done" : "failed");

    // 步骤6：覆盖统计
    nextStep();
    const stats = await callTool("area_stats", { centerLng: ctx.anchor.lng, centerLat: ctx.anchor.lat, spanM: 3000, cellM: 500, cityKey: ctx.cityKey });
    if (stats) emit({ type: "card", card: { kind: "coverage", title: "区域覆盖格网", data: stats.data } });
    step(stats ? "done" : "failed");

    // 步骤7：生成候选位置（必须与需求锚点分离，不得直接使用锚点坐标）
    nextStep();
    const gapCells = stats ? (stats.data as { topGapCells: Array<{ centerLng: number; centerLat: number; nearestM: number }> }).topGapCells : [];
    const MIN_ANCHOR_DIST_M = 200; // 候选与区域锚点至少拉开 200m，避免"候选=锚点"导致可达性失真
    type CandSpec = { name: string; lng: number; lat: number; note: string };
    const candidateSpecs: CandSpec[] = gapCells
      .filter((c) => haversineM(ctx.anchor!.lng, ctx.anchor!.lat, c.centerLng, c.centerLat) >= MIN_ANCHOR_DIST_M)
      .slice(0, 3)
      .map((c, i) => ({
        name: `${ctx.areaKeyword}·覆盖缺口格网${i + 1}`,
        lng: c.centerLng,
        lat: c.centerLat,
        note: `覆盖缺口格网中心（距最近站样本 ${c.nearestM}m，样本口径下限；Agent 确定性派生候选，非真实储备地块）`,
      }));

    // 缺口格网不足时，按确定性规则在锚点外围派生候选（正东/正北 600m），仍与锚点保持距离
    if (candidateSpecs.length === 0) {
      const mPerDegLat = 111320;
      const mPerDegLng = 111320 * Math.cos((ctx.anchor!.lat * Math.PI) / 180);
      const offsets: Array<{ name: string; dLng: number; dLat: number }> = [
        { name: "东侧600m", dLng: 600 / mPerDegLng, dLat: 0 },
        { name: "北侧600m", dLng: 0, dLat: 600 / mPerDegLat },
      ];
      for (const o of offsets) {
        candidateSpecs.push({
          name: `${ctx.areaKeyword}·${o.name}`,
          lng: ctx.anchor!.lng + o.dLng,
          lat: ctx.anchor!.lat + o.dLat,
          note: `锚点外围 ${o.name} 确定性派生位（非真实储备地块；因覆盖格网数据不足而降级派生）`,
        });
      }
    }

    // 同城 15m 内复用最新候选，避免重复对话/重试不断派生相同点位（与候选 API 的防重口径一致）。
    const existingCandidates: Array<{ id: string; name: string; lng: number; lat: number; createdAt: Date }> =
      await prisma.candidate.findMany({
        where: { cityKey: ctx.cityKey },
        select: { id: true, name: true, lng: true, lat: true, createdAt: true },
        orderBy: { createdAt: "desc" },
      });
    for (const spec of candidateSpecs.slice(0, 3)) {
      const duplicate = existingCandidates.find((c) => haversineM(c.lng, c.lat, spec.lng, spec.lat) <= 15);
      if (duplicate) {
        ctx.candidateIds.push(duplicate.id);
        continue;
      }
      const created = await prisma.candidate.create({ data: { ...spec, cityKey: ctx.cityKey } });
      existingCandidates.push({ id: created.id, name: created.name, lng: created.lng, lat: created.lat, createdAt: created.createdAt });
      ctx.candidateIds.push(created.id);
    }
    emit({ type: "card", card: { kind: "candidates", title: `生成 ${ctx.candidateIds.length} 个候选位置`, data: candidateSpecs.slice(0, 3) } });
    ctx.evidence.push(
      `候选派生规则：覆盖缺口最大格网中心（与区域锚点距离≥${MIN_ANCHOR_DIST_M}m）；候选位置与需求锚点为不同点位`,
    );
    step("done");

    // 步骤8：可达性实测（需求锚点 → 候选位置，方向正确且起终点不同）
    nextStep();
    if (ctx.candidateIds[0] && ctx.demandAnchors[0]) {
      const cand = await prisma.candidate.findUnique({ where: { id: ctx.candidateIds[0] } });
      const a0 = ctx.demandAnchors[0];
      const route = cand && haversineM(a0.lng, a0.lat, cand.lng, cand.lat) >= 30
        ? await callTool("route_plan", { origin: `${a0.lng},${a0.lat}`, destination: `${cand.lng},${cand.lat}` })
        : null;
      step(route ? "done" : "failed");
      if (route) {
        emit({
          type: "message",
          text: `可达性实测样例：需求锚点「${a0.name}」→ 候选「${cand?.name}」驾车数据已取得，完整多锚点结果将在评分步骤统一计入交通可达性维度。`,
        });
      } else {
        emit({ type: "message", text: "可达性未实测（需 Web 服务 Key 或起终点过近）：评分中该维度将标记不可评估，不以直线距离冒充。" });
      }
    } else {
      step("skipped");
    }

    // 步骤9：六维评分（可达性实测结果真实参与）
    nextStep();
    const scoreResult = ctx.candidateIds.length > 0
      ? await callTool("candidate_score", {
          candidateIds: ctx.candidateIds,
          refreshMetrics: true,
          anchors: ctx.demandAnchors.length > 0 ? ctx.demandAnchors : undefined,
        })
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
      reason: `${MODEL_VERSION} 总分 ${r.total}（排名第 ${r.rank}，数据完整度 ${Math.round(r.evaluableWeight * 100)}%）`,
    }));
    const suitability = ctx.scoreRanking && ctx.scoreRanking[0] && ctx.scoreRanking[0].total >= 50
      ? "从现有数据看存在值得进一步考察的机会点"
      : "现有数据下机会有限或数据不足以支撑积极结论";
    const conclusionText =
      `【${ctx.cityName}·${ctx.areaKeyword}】${suitability}。` +
      (recommended.length > 0 ? `推荐优先考察：${recommended.map((r, i) => `${i + 1}) ${r.name}（${r.total} 分）`).join("；")}。` : "未能生成可评分候选。") +
      ` 口径提示：${MODEL_VERSION} 为演示口径未经业务验证；竞品为站点级数据（无枪数/价格/利用率）；${ctx.anySimulated ? "含模拟数据成分，已标注。" : "全部结论基于真实数据。"}` +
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
