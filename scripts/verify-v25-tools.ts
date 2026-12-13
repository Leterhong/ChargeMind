/**
 * V2.5 工具层与需求解析的确定性检查（不经过 HTTP）。
 * 运行：npx tsx scripts/verify-v25-tools.ts
 */
import { runTool, type ToolContext } from "@/lib/ai-agent/tools";
import { parseRequirement } from "@/lib/ai-agent/requirements";
import { assessDataQuality, detectDuplicateFacilities } from "@/services/data-quality";
import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";

let pass = 0;
let fail = 0;
function ck(name: string, ok: boolean, detail = "") {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  const city = "440300";
  const req = (await parseRequirement("在深圳建充电站，预算 100 万元，找三个区域，优先住宅和商业", city)).requirement;
  const ctx: ToolContext = { taskId: "verify-tools", cityAdcode: city, cityName: "深圳市", requirement: req, artifacts: {} };

  // 1) 跨城市参数必须 403
  try {
    await runTool("analyze_coverage", { cityAdcode: "510100" }, ctx);
    ck("工具跨城市参数 → 403", false, "未拦截");
  } catch (e) {
    ck("工具跨城市参数 → 403", e instanceof AppError && e.code === "FORBIDDEN", e instanceof AppError ? `${e.code} ${e.message}` : String(e));
  }

  // 2) 参数 schema 严格校验
  try {
    await runTool("analyze_opportunities", { radiusM: 99999 }, ctx);
    ck("非法 radiusM → 校验失败", false, "未拦截");
  } catch (e) {
    ck("非法 radiusM → 校验失败", e instanceof Error && /radiusM/.test(e.message), e instanceof Error ? e.message.slice(0, 80) : String(e));
  }

  // 3) 未知工具
  try {
    await runTool("drop_database" as never, {}, ctx);
    ck("未知工具被拒绝", false, "未拦截");
  } catch (e) {
    ck("未知工具被拒绝", e instanceof AppError && e.code === "INVALID_INPUT", e instanceof AppError ? e.code : String(e));
  }

  // 4) 真实数据集/质量工具
  const ds = await runTool("get_city_dataset", {}, ctx);
  ck("数据集工具返回真实记录", typeof (ds.data as { recordCount?: number }).recordCount === "number", JSON.stringify(ds.data).slice(0, 120));
  const q = await runTool("get_city_data_quality", {}, ctx);
  const quality = (q.data as { quality: { demandPoiCount: number; level: string }; duplicates: { policy: string } }).quality;
  const dup = (q.data as { duplicates: { policy: string } }).duplicates;
  ck("质量工具量化需求代表性", quality.demandPoiCount >= 0 && ["high", "medium", "low"].includes(quality.level), `demand=${quality.demandPoiCount} level=${quality.level}`);
  ck("重复识别只标记不删除", /仅标记|只标记/.test(dup.policy), dup.policy.slice(0, 50));

  // 5) 空间工具真实调用并带 evidence sourceId
  const cov = await runTool("analyze_coverage", { gridM: 1000 }, ctx);
  ck("覆盖工具调用 V2.4 并带结果 ID", cov.evidence.source === "SpatialAnalysisResult" && Boolean(cov.evidence.sourceId), cov.summary.slice(0, 80));
  const den = await runTool("analyze_density", { gridM: 1000 }, ctx);
  ck("密度工具调用 V2.4 并带结果 ID", den.evidence.source === "SpatialAnalysisResult" && Boolean(den.evidence.sourceId), den.summary.slice(0, 80));
  const blind = await runTool("analyze_blindspots", { gridM: 1000, radiusM: 1000 }, ctx);
  ck("盲区工具调用 V2.4 并带结果 ID", blind.evidence.source === "SpatialAnalysisResult" && Boolean(blind.evidence.sourceId), blind.summary.slice(0, 80));
  const opp = await runTool("analyze_opportunities", { gridM: 1000 }, ctx);
  ck("机会工具调用 V2.4 并带结果 ID", opp.evidence.source === "SpatialAnalysisResult" && Boolean(opp.evidence.sourceId), opp.summary.slice(0, 80));

  // 6) 重复服务与需求解析
  const dq = await assessDataQuality(city);
  const dd = await detectDuplicateFacilities(city);
  ck("质量与重复服务可独立调用", dq.cityAdcode === city && typeof dd.nearCoordinatePairs === "number", `dup=${dd.nearCoordinatePairs}`);
  const missing = await parseRequirement("帮我在深圳找充电站", city);
  ck("缺预算/数量 → 追问", missing.requirement.missing.includes("预算") && missing.requirement.questions.length > 0, JSON.stringify(missing.requirement.missing));

  console.log(`\n== 工具检查：通过 ${pass}，失败 ${fail} ==`);
  if (fail > 0) process.exitCode = 1;
}

void main()
  .catch((e) => {
    console.error("检查失败：", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
