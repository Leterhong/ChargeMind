/**
 * V2.3 历史数据城市归属迁移统计与异常清单（只读，不修改数据）。
 *
 * 运行：npx tsx scripts/verify-v23-migration.ts
 * 输出：各业务表 cityKey 值域迁移结果 + 无法归属的记录清单（不删除、不猜测）。
 * 退出码：0 = 无不一致；1 = 存在异常值（便于验收脚本判定）。
 *
 * 验收口径（对应任务书第六阶段）：
 * - 能可靠判断的数据才自动归属；
 * - 无法判断的保持 null 并列出清单（不删除）；
 * - 不把历史数据默认归入深圳。
 */
import { prisma } from "@/lib/prisma";

interface Row {
  cityKey: string | null;
  cnt: bigint;
}

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function summarize(label: string, rows: Row[]) {
  console.log(`\n${label}`);
  const byKey = new Map<string, number>();
  for (const r of rows) {
    const k = r.cityKey ?? "(null)";
    byKey.set(k, (byKey.get(k) ?? 0) + Number(r.cnt));
  }
  for (const [k, n] of [...byKey.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${n}`);
  }
}

async function main() {
  console.log("=== 1. 各业务表 cityKey 分布（应全部为 6 位 adcode 或 null）===");

  const poi = await prisma.$queryRaw<Row[]>`SELECT "cityKey", count(*) AS cnt FROM "Poi" GROUP BY "cityKey"`;
  summarize("Poi", poi);

  const cand = await prisma.$queryRaw<Row[]>`SELECT "cityKey", count(*) AS cnt FROM "Candidate" GROUP BY "cityKey"`;
  summarize("Candidate", cand);

  const snap = await prisma.$queryRaw<Row[]>`SELECT "cityKey", count(*) AS cnt FROM "SupplySnapshot" GROUP BY "cityKey"`;
  summarize("SupplySnapshot", snap);

  const rep = await prisma.$queryRaw<Row[]>`SELECT "cityKey", count(*) AS cnt FROM "Report" GROUP BY "cityKey"`;
  summarize("Report", rep);

  const sim = await prisma.$queryRaw<Row[]>`SELECT "cityKey", count(*) AS cnt FROM "Simulation" GROUP BY "cityKey"`;
  summarize("Simulation（回填后）", sim);

  console.log("\n=== 2. 异常值扫描：非 6 位数字且非 null 的 cityKey（迁移漏网）===");
  const bad = await prisma.$queryRaw<Array<{ tbl: string; id: string; cityKey: string }>>`
    SELECT 'Poi' AS tbl, id, "cityKey" FROM "Poi" WHERE "cityKey" IS NOT NULL AND "cityKey" !~ '^[0-9]{6}$'
    UNION ALL SELECT 'Candidate', id, "cityKey" FROM "Candidate" WHERE "cityKey" !~ '^[0-9]{6}$'
    UNION ALL SELECT 'SupplySnapshot', id, "cityKey" FROM "SupplySnapshot" WHERE "cityKey" IS NOT NULL AND "cityKey" !~ '^[0-9]{6}$'
    UNION ALL SELECT 'Report', id, "cityKey" FROM "Report" WHERE "cityKey" IS NOT NULL AND "cityKey" !~ '^[0-9]{6}$'
  `;
  if (bad.length === 0) console.log("  无（全部合法）");
  else for (const b of bad) console.log(`  ${b.tbl} ${b.id}: ${b.cityKey}`);
  check("所有非空 cityKey 均为 6 位 adcode（旧业务键已全部迁移）", bad.length === 0, bad.length ? `${bad.length} 条异常` : "0 条异常");

  console.log("\n=== 3. Candidate 与 adcode 一致性（cityKey 应属于 adcode 所属城市）===");
  const candRows = await prisma.$queryRaw<Array<{ id: string; name: string; cityKey: string; adcode: string | null }>>`
    SELECT id, name, "cityKey", "adcode" FROM "Candidate" WHERE "adcode" IS NOT NULL
  `;
  let mismatch = 0;
  for (const c of candRows) {
    // 市级 adcode 与区县 adcode 前 4 位一致（深圳 4403xx），或候选 adcode 就是市码（直辖市）
    const prefix = c.adcode!.slice(0, 4);
    if (!c.cityKey.startsWith(prefix) && c.cityKey !== c.adcode) {
      mismatch += 1;
      console.log(`  ⚠ ${c.id} ${c.name}: cityKey=${c.cityKey} adcode=${c.adcode}`);
    }
  }
  if (mismatch === 0) console.log(`  无（${candRows.length} 条含 adcode 的候选均一致）`);
  check("Candidate 的 cityKey 与 district adcode 归属一致", mismatch === 0, `${candRows.length} 条候选`);

  console.log("\n=== 4. 反向校验：不得把外省数据默认归入深圳 ===");
  // 深圳 cityKey=440300 的记录若 adcode 属于其他省份（非 44 广东），即为错误归属。
  // 注意：边界 POI 可能落在东莞/惠州（仍为 44 广东），属正常采集结果，不判为错误。
  const wronglySz = await prisma.$queryRaw<Array<{ tbl: string; id: string; adcode: string }>>`
    SELECT 'Poi' AS tbl, id, "adcode" FROM "Poi" WHERE "cityKey" = '440300' AND "adcode" IS NOT NULL AND "adcode" NOT LIKE '44%'
    UNION ALL
    SELECT 'Candidate', id, "adcode" FROM "Candidate" WHERE "cityKey" = '440300' AND "adcode" IS NOT NULL AND "adcode" NOT LIKE '44%'
  `;
  if (wronglySz.length === 0) console.log("  无（cityKey=440300 的记录 adcode 均属广东省 44xxxx）");
  else for (const w of wronglySz) console.log(`  ⚠ ${w.tbl} ${w.id}: adcode=${w.adcode}`);
  check("深圳城市数据中无外省 adcode 误归属", wronglySz.length === 0, wronglySz.length ? `${wronglySz.length} 条` : "0 条");

  console.log("\n=== 5. 无法可靠回填的记录（保持 null，不猜测、不删除）===");
  const agentNull = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM "AgentToolCall" WHERE "cityKey" IS NULL`;
  const callNull = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM "ApiCallLog" WHERE "cityKey" IS NULL`;
  const simNull = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM "Simulation" WHERE "cityKey" IS NULL`;
  console.log(`  AgentToolCall 无城市：${agentNull[0]?.cnt ?? 0}（历史无候选关联，V2.3 起新记录由工具层写入）`);
  console.log(`  ApiCallLog 无城市：${callNull[0]?.cnt ?? 0}（历史无任务上下文）`);
  console.log(`  Simulation 无城市：${simNull[0]?.cnt ?? 0}（无候选关联的模拟）`);

  const unassigned = await prisma.$queryRaw<Array<{ tbl: string; id: string }>>`
    SELECT 'Poi' AS tbl, id FROM "Poi" WHERE "cityKey" IS NULL
    UNION ALL SELECT 'Candidate', id FROM "Candidate" WHERE "cityKey" IS NULL
    UNION ALL SELECT 'Report', id FROM "Report" WHERE "cityKey" IS NULL
    LIMIT 20
  `;
  console.log(`  待人工确认清单（前 20 条，未删除）：${unassigned.length === 0 ? "无" : unassigned.map((u) => `${u.tbl}:${u.id}`).join(", ")}`);

  console.log("\n=== 6. 迁移结论 ===");
  console.log("  - cityKey 值域已统一为 6 位市级 adcode（shenzhen→440300 等）；");
  console.log("  - 历史数据未删除、未猜测归属；无法归属的记录保持 null 并列于上方。");

  if (failed > 0) {
    console.log(`\n== 结果：${failed} 项不一致 ==`);
    process.exitCode = 1;
  } else {
    console.log("\n== 结果：迁移统计检查全部通过 ==");
  }
}

void main().finally(() => prisma.$disconnect());
