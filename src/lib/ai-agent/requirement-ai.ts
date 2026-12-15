import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { requireCity } from "@/lib/city";
import { chatWithUserModel } from "@/services/model-client";
import { parseRequirement, mergeRequirement, finalizeRequirement } from "@/lib/ai-agent/requirements";
import { DEMAND_CATEGORY_KEYS } from "@/services/data-quality";
import { REQUIREMENT_RULES_VERSION } from "@/lib/ai-agent/rule-versions";
import type { AgentRequirement, AiRequirementUnderstanding } from "@/lib/ai-agent/types";

/**
 * V2.7 Phase 2：AI 自然语言投资需求理解。
 *
 * 只在用户主动调用时执行；模型不接触工具/数据库，只输出结构化草案。
 * 所有字段必须经服务端校验（城市/预算/数量/半径/类别/区县），非法值拒绝而不是静默 clamp。
 */

const ALL_CATEGORIES: string[] = [...DEMAND_CATEGORY_KEYS];
const KNOWN_FIELDS = new Set(["cityName", "districts", "budgetWan", "targetCount", "categories", "radiusM", "constraints", "notes"]);

export const AI_REQUIREMENT_SCHEMA = z.object({
  requirement: z.object({
    cityName: z.string().max(40).optional(),
    districts: z.array(z.string().max(40)).max(10).optional().default([]),
    budgetWan: z.number().nullable().optional(),
    targetCount: z.number().nullable().optional(),
    categories: z.array(z.string().max(40)).max(12).optional().default([]),
    radiusM: z.number().optional(),
    constraints: z.array(z.string().max(200)).max(12).optional().default([]),
    notes: z.string().max(1000).optional().default(""),
  }),
  extractedFields: z
    .record(
      z.string(),
      z.object({ source: z.enum(["explicit", "inferred"]), note: z.string().max(200).optional() }),
    )
    .optional()
    .default({}),
  uncertainFields: z.array(z.object({ field: z.string().max(40), reason: z.string().max(300) })).max(12).optional().default([]),
  missingInformation: z.array(z.string().max(300)).max(12).optional().default([]),
  clarificationQuestions: z.array(z.string().max(300)).max(12).optional().default([]),
  assumptions: z.array(z.string().max(300)).max(12).optional().default([]),
  summary: z.string().min(1).max(2000),
  warnings: z.array(z.string().max(300)).max(12).optional().default([]),
});

export type AiSchema = z.infer<typeof AI_REQUIREMENT_SCHEMA>;

function extractJson(text: string): unknown | null {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function numIn(v: unknown, min: number, max: number, label: string, allowNull = false): number | null {
  if (v === null || v === undefined) {
    if (allowNull) return null;
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw Errors.invalid(`${label}必须是数字`);
  if (n < min || n > max) throw Errors.invalid(`${label}需在 ${min}~${max} 之间（模型返回 ${n}）`);
  return n;
}

async function cityRows() {
  return prisma.administrativeRegion.findMany({
    where: { enabled: true, OR: [{ level: "city" }, { adcode: { in: ["110000", "120000", "310000", "500000"] } }] },
    select: { adcode: true, name: true, shortName: true },
  });
}

function baseRequirement(city: { adcode: string; name: string }, rawInput: string): AgentRequirement {
  return {
    cityKey: city.adcode,
    cityName: city.name,
    districts: [],
    budgetWan: null,
    targetCount: null,
    facilityType: "charging_station",
    categories: [...ALL_CATEGORIES],
    radiusM: 1000,
    gridM: 500,
    constraints: [],
    notes: rawInput.slice(0, 500),
    sources: {
      cityKey: "context",
      cityName: "context",
      districts: "default",
      budgetWan: "default",
      targetCount: "default",
      facilityType: "default",
      categories: "default",
      radiusM: "default",
      gridM: "default",
    },
    missing: [],
    questions: [],
    updatedAt: new Date().toISOString(),
  };
}

function sourceOf(ai: AiSchema, field: string, fallback: "explicit" | "inferred" | "context" | "default"): "explicit" | "inferred" | "context" | "default" {
  const s = ai.extractedFields[field]?.source;
  if (s === "explicit" || s === "inferred") return s;
  return fallback;
}

export function buildRequirement(
  ai: AiSchema,
  city: { adcode: string; name: string },
  rawInput: string,
  previous: AgentRequirement | null,
  districts: Array<{ name: string; shortName: string | null }>,
): AgentRequirement {
  const req = baseRequirement(city, rawInput);
  const warnings: string[] = [];
  const prev = previous;

  // 城市：模型只能识别当前城市；其他城市由调用方先行拒绝
  const cityText = ai.requirement.cityName?.trim();
  if (cityText) {
    const currentNames = [city.name, city.name.replace(/市$/, "")];
    const namedCurrent = currentNames.some((n) => cityText === n || cityText.includes(n));
    req.sources.cityKey = namedCurrent ? "explicit" : "context";
    req.sources.cityName = req.sources.cityKey;
  }

  // 预算
  if (ai.requirement.budgetWan !== undefined && ai.requirement.budgetWan !== null) {
    req.budgetWan = numIn(ai.requirement.budgetWan, 1, 1_000_000, "预算（万元）");
    req.sources.budgetWan = sourceOf(ai, "budgetWan", "explicit");
  } else if (prev?.budgetWan !== null && prev?.budgetWan !== undefined) {
    req.budgetWan = prev.budgetWan;
    req.sources.budgetWan = "context";
  }

  // 候选数量
  if (ai.requirement.targetCount !== undefined && ai.requirement.targetCount !== null) {
    req.targetCount = Math.round(numIn(ai.requirement.targetCount, 1, 10, "候选数量") ?? 0);
    req.sources.targetCount = sourceOf(ai, "targetCount", "explicit");
  } else if (prev?.targetCount !== null && prev?.targetCount !== undefined) {
    req.targetCount = prev.targetCount;
    req.sources.targetCount = "context";
  }

  // 半径/网格
  if (ai.requirement.radiusM !== undefined) {
    req.radiusM = Math.round(numIn(ai.requirement.radiusM, 200, 3000, "服务半径（m）") ?? 1000);
    req.sources.radiusM = sourceOf(ai, "radiusM", "explicit");
  } else if (prev?.radiusM) {
    req.radiusM = prev.radiusM;
    req.sources.radiusM = "context";
  }
  if (prev?.gridM) req.gridM = prev.gridM;

  // 类别
  const modelCats = ai.requirement.categories.map((c) => c.trim()).filter((c) => ALL_CATEGORIES.includes(c));
  const invalidCats = ai.requirement.categories.filter((c) => c.trim().length > 0 && !ALL_CATEGORIES.includes(c.trim()));
  if (invalidCats.length > 0) warnings.push(`忽略未知需求类别：${invalidCats.join("、")}`);
  if (modelCats.length > 0) {
    req.categories = [...new Set(modelCats)];
    req.sources.categories = sourceOf(ai, "categories", "explicit");
  } else if (prev?.categories?.length) {
    req.categories = prev.categories;
    req.sources.categories = "context";
  }

  // 区县：只接受当前城市真实区县；无法匹配的进入 warning
  if (ai.requirement.districts.length > 0) {
    const names = new Map<string, string>();
    for (const d of districts) {
      names.set(d.name, d.name);
      if (d.shortName) names.set(d.shortName.replace(/区$|县$|市$/, ""), d.name);
    }
    const matched: string[] = [];
    for (const raw of ai.requirement.districts) {
      const key = raw.trim().replace(/区$|县$|市$/, "");
      const full = names.get(raw.trim()) ?? names.get(key);
      if (full) matched.push(full);
      else warnings.push(`区县「${raw}」不在当前城市，已忽略`);
    }
    if (matched.length > 0) {
      req.districts = [...new Set(matched)];
      req.sources.districts = sourceOf(ai, "districts", "explicit");
    } else if (prev?.districts?.length) {
      req.districts = prev.districts;
      req.sources.districts = "context";
    }
  } else if (prev?.districts?.length) {
    req.districts = prev.districts;
    req.sources.districts = "context";
  }

  // 约束：新约束与旧约束合并（Phase 2 不做“删除旧约束”的推断）
  const constraints = ai.requirement.constraints.map((c) => c.trim()).filter(Boolean).slice(0, 12);
  if (constraints.length > 0) {
    req.constraints = [...new Set([...(prev?.constraints ?? []), ...constraints])].slice(0, 12);
    req.sources.constraints = sourceOf(ai, "constraints", "explicit");
  } else if (prev?.constraints?.length) {
    req.constraints = prev.constraints;
    req.sources.constraints = "context";
  }

  req.notes = (ai.requirement.notes?.trim() || rawInput).slice(0, 500);
  if (prev?.notes && prev.notes !== req.notes) {
    // 保留上一版原话作为上下文（不改变当前 rawInput）
    req.notes = `${req.notes}\n（上一版：${prev.notes.slice(0, 200)}）`.slice(0, 500);
  }

  const finalized = finalizeRequirement(req);
  // 去重：模型可能用英文/不同措辞重复“预算/数量”；已由服务端 finalize 生成的条目不重复展示
  const aiMissing = ai.missingInformation.filter((m) => {
    if (/预算|budget/i.test(m) && finalized.missing.includes("预算")) return false;
    if (/候选数量|targetCount/i.test(m) && finalized.missing.includes("候选区域数量")) return false;
    return true;
  });
  finalized.missing = [...new Set([...finalized.missing, ...aiMissing])].slice(0, 12);
  finalized.questions = [...new Set([...finalized.questions, ...ai.clarificationQuestions])].slice(0, 12);
  return finalized;
}

function extractedFor(req: AgentRequirement, ai: AiSchema | null): AiRequirementUnderstanding["extractedFields"] {
  const fields: AiRequirementUnderstanding["extractedFields"] = {};
  const put = (key: string, value: unknown, source: AgentRequirement["sources"][string] | undefined) => {
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) return;
    const note = ai?.extractedFields[key]?.note;
    fields[key] = { value, source: source ?? "default", ...(note ? { note } : {}) };
  };
  put("cityKey", req.cityName, req.sources.cityKey);
  put("budgetWan", req.budgetWan, req.sources.budgetWan);
  put("targetCount", req.targetCount, req.sources.targetCount);
  put("categories", req.categories, req.sources.categories);
  put("districts", req.districts, req.sources.districts);
  put("radiusM", req.radiusM, req.sources.radiusM);
  put("constraints", req.constraints, req.sources.constraints);
  return fields;
}

async function districtsFor(cityAdcode: string) {
  return prisma.administrativeRegion.findMany({
    where: { enabled: true, level: "district", parentAdcode: cityAdcode },
    select: { name: true, shortName: true },
  });
}

/** 失败时使用现有确定性解析器（不调用模型）。 */
export async function fallbackUnderstand(rawInput: string, cityAdcode: string, previous: AgentRequirement | null): Promise<AiRequirementUnderstanding> {
  const city = await requireCity(cityAdcode);
  const parsed = await parseRequirement(rawInput, city.adcode);
  if (parsed.cityMismatch) {
    throw Errors.invalid(`当前城市为「${parsed.cityMismatch.current}」，需求中提到「${parsed.cityMismatch.requested}」。请先切换城市。`);
  }
  const req = previous ? mergeRequirement(previous, parsed.requirement) : parsed.requirement;
  return {
    requirement: req,
    extractedFields: extractedFor(req, null),
    uncertainFields: [],
    missingInformation: req.missing,
    clarificationQuestions: req.questions,
    assumptions: [],
    summary: `规则解析：${req.cityName}，预算 ${req.budgetWan ?? "未提供"} 万元，候选 ${req.targetCount ?? "未提供"} 个，场景 ${req.categories.join("/")}。`,
    warnings: ["本次使用规则解析（未调用模型）；复杂语义、隐含约束可能未被识别。"],
    source: "deterministic",
    model: null,
    ruleVersion: REQUIREMENT_RULES_VERSION,
  };
}

/**
 * 调用已配置模型理解自然语言需求；模型只输出 JSON 草案，服务端校验并组装现有 Requirement。
 */
export async function understandRequirementWithModel(opts: {
  rawInput: string;
  cityAdcode: string;
  modelConfigId: string;
  previousRequirement?: AgentRequirement | null;
}): Promise<AiRequirementUnderstanding> {
  const city = await requireCity(opts.cityAdcode);
  const cfg = await prisma.modelConfig.findUnique({ where: { id: opts.modelConfigId } });
  if (!cfg) throw Errors.notFound("模型配置");
  if (!cfg.enabled) throw Errors.notConfigured("该模型配置已停用");

  // 城市预检：输入中明确点名其他城市 → 必须先切城，避免跨城
  const parsed = await parseRequirement(opts.rawInput, city.adcode);
  if (parsed.cityMismatch) {
    throw Errors.invalid(`当前城市为「${parsed.cityMismatch.current}」，需求中提到「${parsed.cityMismatch.requested}」。请先在顶栏切换城市后再解析。`);
  }

  const previous = opts.previousRequirement ?? null;
  const system = `你是 ChargeMind 的投资需求解析助手。只做结构化需求理解，不调用任何工具，不访问数据库。
规则：
1. 只输出一个 JSON 对象，不要 Markdown/解释。
2. 区分用户明确表达（explicit）与你的推断（inferred）；不要把推断写成事实。
3. 预算、候选数量、城市不得猜测；缺失时放入 missingInformation。
4. 当前城市固定为「${city.name}」；不得输出其他城市。
5. 类别必须是以下 key：${ALL_CATEGORIES.join(", ")}。
6. 约束条件放入 constraints（如“避开饱和商圈”“交通便利”“未来发展潜力”），不得编造数据。
7. 输出结构：
{"requirement":{"cityName":"${city.name}","districts":[],"budgetWan":null,"targetCount":null,"categories":[],"radiusM":1000,"constraints":[],"notes":""},"extractedFields":{"budgetWan":{"source":"explicit","note":"用户原话"}},"uncertainFields":[{"field":"districts","reason":""}],"missingInformation":[],"clarificationQuestions":[],"assumptions":[],"summary":"简要复述","warnings":[]}
8. 如果提供上一版需求：未提及的字段保持不变，并输出完整需求；用户明确修改的字段以新值为准。`;

  const user = `${previous ? `上一版结构化需求：${JSON.stringify(previous)}\n` : ""}用户原始需求：
${opts.rawInput}`;

  let content: string;
  try {
    content = await chatWithUserModel(cfg.id, [
      { role: "system", content: system },
      { role: "user", content: user },
    ]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "模型调用失败";
    throw Errors.upstream(`模型需求解析失败：${msg}`);
  }

  const raw = extractJson(content);
  if (!raw) throw Errors.upstream("模型需求解析失败：返回内容不是合法 JSON");
  const parsedAi = AI_REQUIREMENT_SCHEMA.safeParse(raw);
  if (!parsedAi.success) {
    const detail = parsedAi.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw Errors.upstream(`模型需求解析失败：字段校验不通过（${detail.slice(0, 200)}）`);
  }
  const ai = parsedAi.data;

  // 模型返回的城市名如果指向其他城市 → 拒绝（不能靠城市相同自动关联）
  if (ai.requirement.cityName) {
    const rows = await cityRows();
    const named = rows
      .map((r) => ({ ...r, key: (r.shortName ?? r.name).replace(/市$/, "") }))
      .find((r) => ai.requirement.cityName === r.name || ai.requirement.cityName === r.shortName || ai.requirement.cityName === r.key);
    if (named && named.adcode !== city.adcode) {
      throw Errors.invalid(`模型识别城市为「${named.name}」，当前城市为「${city.name}」。请先切换城市后再解析。`);
    }
  }

  const districts = await districtsFor(city.adcode);
  const req = buildRequirement(ai, city, opts.rawInput, previous, districts);

  const uncertainFields = ai.uncertainFields
    .filter((u) => KNOWN_FIELDS.has(u.field) || u.field === "cityKey" || u.field === "cityName")
    .slice(0, 12);

  return {
    requirement: req,
    extractedFields: extractedFor(req, ai),
    uncertainFields,
    missingInformation: req.missing,
    clarificationQuestions: req.questions,
    assumptions: ai.assumptions.slice(0, 12),
    summary: ai.summary,
    warnings: [
      ...ai.warnings,
      ...(req.sources.categories === "inferred" ? ["需求类别为模型推断，请确认。"] : []),
      ...(req.districts.length === 0 ? ["未识别到区县偏好，将按全城分析（数据代表性可能不足）。"] : []),
    ].slice(0, 12),
    source: "model",
    model: { configId: cfg.id, displayName: cfg.displayName, modelId: cfg.modelId },
    ruleVersion: REQUIREMENT_RULES_VERSION,
  };
}
