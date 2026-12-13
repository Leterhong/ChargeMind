/**
 * V2.7 Phase 2 AI 需求 Schema / 服务端校验单元测试（不调用模型）。
 * 运行：npx tsx scripts/verify-v27-phase2-ai-schema.ts
 */
import { AI_REQUIREMENT_SCHEMA, buildRequirement } from "@/lib/ai-agent/requirement-ai";

let pass = 0;
let fail = 0;
function ck(name: string, ok: boolean, detail = "") {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const base = {
  requirement: {
    cityName: "深圳市",
    districts: ["南山区"],
    budgetWan: 500,
    targetCount: 3,
    categories: ["residential", "mall"],
    radiusM: 1000,
    constraints: ["避开饱和商圈", "交通便利"],
    notes: "复杂需求",
  },
  extractedFields: { budgetWan: { source: "explicit" }, categories: { source: "inferred", note: "AI 推断" } },
  uncertainFields: [{ field: "districts", reason: "未明确区县" }],
  missingInformation: [],
  clarificationQuestions: [],
  assumptions: ["假设用户接受 1000m 服务半径"],
  summary: "深圳 500 万，3 个区域",
  warnings: ["需求为代理指标"],
};

const parsed = AI_REQUIREMENT_SCHEMA.safeParse(base);
ck("合法 AI JSON 通过 Schema", parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues).slice(0, 100));

const badBudgetType = AI_REQUIREMENT_SCHEMA.safeParse({ ...base, requirement: { ...base.requirement, budgetWan: "很多" } });
ck("预算非数字被拒绝", !badBudgetType.success);

const missingSummary = AI_REQUIREMENT_SCHEMA.safeParse({ ...base, summary: "" });
ck("缺少 summary 被拒绝", !missingSummary.success);

const badDistrictType = AI_REQUIREMENT_SCHEMA.safeParse({ ...base, requirement: { ...base.requirement, districts: "南山区" } });
ck("区县类型错误被拒绝", !badDistrictType.success);

if (parsed.success) {
  const city = { adcode: "440300", name: "深圳市" };
  const districts = [{ name: "南山区", shortName: "南山" }, { name: "福田区", shortName: "福田" }];
  const req = buildRequirement(parsed.data, city, "深圳 500 万，3 个区域，优先住宅和商业", null, districts);
  ck("合法输出转换为现有 Requirement", req.cityKey === "440300" && req.budgetWan === 500 && req.targetCount === 3 && req.categories.includes("residential") && req.constraints.length === 2, JSON.stringify({ b: req.budgetWan, c: req.targetCount }));
  ck("区县仅保留真实区县", req.districts.includes("南山区"), JSON.stringify(req.districts));

  const outOfRange = { ...parsed.data, requirement: { ...parsed.data.requirement, budgetWan: 99999999 } };
  let rejected = false;
  try {
    buildRequirement(outOfRange, city, "超范围预算", null, districts);
  } catch (e) {
    rejected = (e as { code?: string }).code === "INVALID_INPUT";
  }
  ck("超范围预算被服务端拒绝", rejected);

  const unknownCategory = { ...parsed.data, requirement: { ...parsed.data.requirement, categories: ["residential", "unknown_cat"] } };
  const req2 = buildRequirement(unknownCategory, city, "未知类别", null, districts);
  ck("未知类别被过滤", !req2.categories.includes("unknown_cat") && req2.categories.includes("residential"));

  const unknownDistrict = { ...parsed.data, requirement: { ...parsed.data.requirement, districts: ["不存在区"] } };
  const req3 = buildRequirement(unknownDistrict, city, "未知区县", null, districts);
  ck("未知区县被忽略", req3.districts.length === 0);
}

console.log(`\n== AI 需求 Schema/校验：通过 ${pass}，失败 ${fail} ==`);
if (fail > 0) process.exitCode = 1;
