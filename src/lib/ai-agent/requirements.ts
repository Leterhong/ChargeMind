import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { resolveCity } from "@/lib/city";
import type { AgentRequirement, RequirementParseResult, RequirementSource } from "@/lib/ai-agent/types";
import { DEMAND_CATEGORY_KEYS } from "@/services/data-quality";

const ALL_CATEGORIES = [...DEMAND_CATEGORY_KEYS];

const CATEGORY_KEYWORDS: Array<{ keys: string[]; words: string[] }> = [
  { keys: ["residential"], words: ["住宅", "小区", "居民", "社区"] },
  { keys: ["mall"], words: ["商业", "商场", "购物", "商圈", "综合体"] },
  { keys: ["office"], words: ["办公", "写字楼", "商务楼", "产业园"] },
  { keys: ["transit_hub"], words: ["交通枢纽", "枢纽", "地铁", "车站", "机场", "高铁"] },
  { keys: ["consumption"], words: ["餐饮", "消费", "酒店", "医院", "商圈消费"] },
  { keys: ["education"], words: ["学校", "大学", "教育", "中学", "小学"] },
  { keys: ["sports"], words: ["体育", "运动", "健身", "球场"] },
  { keys: ["parking"], words: ["停车", "停车场"] },
  { keys: ["gas_station"], words: ["加油站"] },
];

const CN_NUM: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

function parseCount(text: string): number | null {
  const digit = /(?:寻找|推荐|给出|筛选|要|选)?\s*(\d{1,2})\s*(?:个|处|片|块)/.exec(text);
  if (digit) return Math.max(1, Math.min(10, Number(digit[1])));
  const cn = /([一二两三四五六七八九十])\s*(?:个|处|片|块)/.exec(text);
  if (cn) return CN_NUM[cn[1]!] ?? null;
  return null;
}

function parseBudget(text: string): number | null {
  const m = /(?:预算|投资|资金)?\s*(\d+(?:\.\d+)?)\s*(?:万元|万)/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseRadius(text: string): number | null {
  const km = /(?:服务半径|半径|覆盖半径)?\s*(\d+(?:\.\d+)?)\s*(?:公里|km|千米)/i.exec(text);
  if (km) return Math.round(Number(km[1]) * 1000);
  const m = /(?:服务半径|半径|覆盖半径)?\s*(\d{3,5})\s*米/.exec(text);
  if (m) return Number(m[1]);
  return null;
}

function parseCategories(text: string): string[] {
  const found = new Set<string>();
  for (const def of CATEGORY_KEYWORDS) {
    if (def.words.some((w) => text.includes(w))) def.keys.forEach((k) => found.add(k));
  }
  return [...found];
}

function baseRequirement(city: { adcode: string; name: string }): AgentRequirement {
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
    notes: "",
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

/**
 * 多轮需求合并：只覆盖新消息中**明确出现**的字段，其余保留上一轮条件；
 * 不会因为用户补充一句话就把预算/数量/城市清空或另起任务。
 */
export function mergeRequirement(previous: AgentRequirement, next: AgentRequirement): AgentRequirement {
  const merged: AgentRequirement = { ...previous, updatedAt: new Date().toISOString() };
  const explicit = (k: keyof AgentRequirement["sources"]) => next.sources[k] === "explicit";

  if (explicit("budgetWan") && next.budgetWan !== null) {
    merged.budgetWan = next.budgetWan;
    merged.sources.budgetWan = "explicit";
  }
  if (explicit("targetCount") && next.targetCount !== null) {
    merged.targetCount = next.targetCount;
    merged.sources.targetCount = "explicit";
  }
  if (explicit("radiusM")) {
    merged.radiusM = next.radiusM;
    merged.sources.radiusM = "explicit";
  }
  if (explicit("gridM")) {
    merged.gridM = next.gridM;
    merged.sources.gridM = "explicit";
  }
  if (explicit("categories") && next.categories.length > 0) {
    merged.categories = next.categories;
    merged.sources.categories = "explicit";
  }
  if (explicit("districts")) {
    merged.districts = next.districts;
    merged.sources.districts = "explicit";
  }
  if (next.constraints.length > 0) {
    merged.constraints = [...new Set([...previous.constraints, ...next.constraints])].slice(0, 10);
  }
  if (next.notes.trim().length > 0) {
    merged.notes = [previous.notes, next.notes].filter(Boolean).join("\n").slice(0, 500);
  }
  // 城市永远以当前上下文为准
  merged.cityKey = previous.cityKey;
  merged.cityName = previous.cityName;
  return finalizeRequirement(merged);
}

/** 需求字段对比：用于调查版本记录（只描述变化，不触发重跑）。 */
export interface RequirementDiff {
  changedFields: string[];
  changeSummary: string;
}

const FIELD_LABELS: Record<string, string> = {
  cityKey: "城市",
  budgetWan: "预算（万元）",
  targetCount: "候选数量",
  categories: "偏好场景",
  districts: "区县",
  radiusM: "服务半径（m）",
  gridM: "网格（m）",
  constraints: "限制条件",
  notes: "补充说明",
};

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "未提供";
  if (Array.isArray(value)) return value.length > 0 ? value.join("/") : "未指定";
  return String(value);
}

export function diffRequirements(previous: AgentRequirement | null, current: AgentRequirement): RequirementDiff {
  if (!previous) return { changedFields: [], changeSummary: "初始需求" };
  const fields = Object.keys(FIELD_LABELS);
  const changed: string[] = [];
  const parts: string[] = [];
  for (const field of fields) {
    const before = JSON.stringify((previous as unknown as Record<string, unknown>)[field] ?? null);
    const after = JSON.stringify((current as unknown as Record<string, unknown>)[field] ?? null);
    if (before === after) continue;
    changed.push(field);
    parts.push(`${FIELD_LABELS[field]} ${displayValue((previous as unknown as Record<string, unknown>)[field])} → ${displayValue((current as unknown as Record<string, unknown>)[field])}`);
  }
  return {
    changedFields: changed,
    changeSummary: changed.length > 0 ? parts.join("；") : "需求未变化",
  };
}

/** 计算缺失条件与追问（预算/候选数量必须由用户明确给出，不擅自猜测）。 */
export function finalizeRequirement(req: AgentRequirement): AgentRequirement {
  const missing: string[] = [];
  const questions: string[] = [];
  if (req.budgetWan === null) {
    missing.push("预算");
    questions.push("这次投资的预算大约是多少万元？");
  }
  if (req.targetCount === null) {
    missing.push("候选区域数量");
    questions.push("你希望筛选几个候选区域（1~10 个）？");
  }
  if (req.sources.categories === "default" || req.sources.categories === "inferred") {
    questions.push("未指定偏好场景，默认按住宅/办公/商业/交通等全部需求类别计算，是否调整？");
  }
  req.missing = missing;
  req.questions = questions;
  req.updatedAt = new Date().toISOString();
  return req;
}

/**
 * 自然语言需求提取。
 * - 城市：默认当前城市；明确点名其他城市 → cityMismatch（必须先切城，避免跨城混用）
 * - 预算/数量/半径/类别/区县：规则提取；缺失预算或数量 → 追问
 */
export async function parseRequirement(message: string, currentCityAdcode: string): Promise<RequirementParseResult> {
  const current = await resolveCity(currentCityAdcode);
  if (!current) throw Errors.invalid(`当前城市（${currentCityAdcode}）不存在或未启用`);

  const cityRows = await prisma.administrativeRegion.findMany({
    where: { enabled: true, OR: [{ level: "city" }, { adcode: { in: ["110000", "120000", "310000", "500000"] } }] },
    select: { adcode: true, name: true, shortName: true },
  });
  const named = cityRows
    .map((r) => ({ ...r, key: (r.shortName ?? r.name).replace(/市$/, "") }))
    .filter((r) => r.key.length >= 2 && message.includes(r.key))
    .sort((a, b) => b.key.length - a.key.length)[0];
  const cityMismatch = named && named.adcode !== current.adcode ? { requested: named.name, current: current.name } : null;

  const req = baseRequirement({ adcode: current.adcode, name: current.name });
  if (named) {
    req.sources.cityKey = named.adcode === current.adcode ? "explicit" : "context";
    req.sources.cityName = req.sources.cityKey;
  } else {
    // 当前城市是上下文，不是猜测
    req.sources.cityKey = "context";
    req.sources.cityName = "context";
  }

  const budget = parseBudget(message);
  if (budget !== null) {
    req.budgetWan = budget;
    req.sources.budgetWan = "explicit";
  }
  const count = parseCount(message);
  if (count !== null) {
    req.targetCount = count;
    req.sources.targetCount = "explicit";
  }
  const radius = parseRadius(message);
  if (radius !== null) {
    req.radiusM = Math.max(200, Math.min(3000, radius));
    req.sources.radiusM = "explicit";
  }
  const cats = parseCategories(message);
  if (cats.length > 0) {
    req.categories = cats;
    req.sources.categories = "explicit";
  }

  const districts = await prisma.administrativeRegion.findMany({
    where: { enabled: true, level: "district", parentAdcode: current.adcode },
    select: { adcode: true, name: true, shortName: true },
  });
  const namedDistricts = districts
    .filter((d) => (d.shortName ?? d.name).length >= 2 && message.includes((d.shortName ?? d.name).replace(/区$|县$|市$/, "")))
    .map((d) => d.name);
  if (namedDistricts.length > 0) {
    req.districts = [...new Set(namedDistricts)];
    req.sources.districts = "explicit";
  }

  if (/超充|超级充电|快充|慢充|换电/.test(message)) {
    req.constraints.push(`建设类型：${(message.match(/超充|超级充电|快充|慢充|换电/) ?? [])[0]}`);
    req.notes = message.slice(0, 300);
  }

  // 候选数量缺失时，不自动决定规模；预算缺失时也不猜
  return { requirement: finalizeRequirement(req), topics: cats, cityMismatch };
}

/** 用用户确认/编辑后的字段覆盖需求（服务端再次校验城市与数值范围）。 */
export function normalizeConfirmedRequirement(input: unknown, currentCityAdcode: string, cityName: string): AgentRequirement {
  const raw = (input ?? {}) as Partial<AgentRequirement>;
  const req = baseRequirement({ adcode: currentCityAdcode, name: cityName });
  const src: Record<string, RequirementSource> = { ...req.sources };

  const num = (v: unknown, min: number, max: number): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };

  const budget = num(raw.budgetWan, 1, 1_000_000);
  if (budget !== null) {
    req.budgetWan = budget;
    src.budgetWan = "explicit";
  }
  const count = num(raw.targetCount, 1, 10);
  if (count !== null) {
    req.targetCount = Math.round(count);
    src.targetCount = "explicit";
  }
  const radius = num(raw.radiusM, 200, 3000);
  if (radius !== null) {
    req.radiusM = Math.round(radius);
    src.radiusM = "explicit";
  }
  const grid = num(raw.gridM, 250, 2000);
  if (grid !== null) {
    req.gridM = Math.round(grid);
    src.gridM = "explicit";
  }
  if (Array.isArray(raw.categories) && raw.categories.length > 0) {
    const allowed = new Set<string>(ALL_CATEGORIES);
    const picked = raw.categories.filter((c): c is string => typeof c === "string" && allowed.has(c));
    if (picked.length > 0) {
      req.categories = picked;
      src.categories = "explicit";
    }
  }
  if (Array.isArray(raw.districts)) {
    const ds = raw.districts.filter((d): d is string => typeof d === "string" && d.length <= 20).slice(0, 6);
    if (ds.length > 0) {
      req.districts = ds;
      src.districts = "explicit";
    }
  }
  if (Array.isArray(raw.constraints)) {
    req.constraints = raw.constraints.filter((c): c is string => typeof c === "string").slice(0, 10);
  }
  if (typeof raw.notes === "string") req.notes = raw.notes.slice(0, 500);
  req.sources = src;
  return finalizeRequirement(req);
}
