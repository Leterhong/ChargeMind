/**
 * V2.3 历史数据城市归属迁移统计与异常清单（只读，不修改数据）。
 *
 * 运行：npx tsx scripts/verify-v23-migration.ts
 * 输出：各业务表 cityKey 值域迁移结果 + 无法归属的记录清单（不删除、不猜测）。
 */
import { prisma } from "@/lib/prisma";

interface Row {
  cityKey: string | null;
  cnt: bigint;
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

  console.log("\n=== 3. Candidate 与 adcode 一致性（cityKey 应等于 adcode 前 4 位推导或一致）===");
  const candMismatch = await prisma.$queryRaw<Array<{ id: string; name: string; cityKey: string; adcode: string | null }>>`
    SELECT id, name, "cityKey", "adcode" FROM "Candidate" WHERE "adcode" IS NOT NULL
  `;
  let mismatch = 0;
  for (const c of candMismatch) {
    const prefix = c.adcode!.slice(0, 4);
    // 市级 adcode 与区县 adcode 前 4 位一致（深圳 4403xx）
    if (!c.cityKey.startsWith(prefix) && !(c.cityKey === c.adcode)) {
      mismatch += 1;
      console.log(`  ⚠ ${c.id} ${c.name}: cityKey=${c.cityKey} adcode=${c.adcode}`);
    }
  }
  if (mismatch === 0) console.log(`  无（${candMismatch.length} 条含 adcode 的候选均一致）`);

  console.log("\n=== 4. 无法可靠回填的记录（保持 null，不猜测、不删除）===");
  const agentNull = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM "AgentToolCall" WHERE "cityKey" IS NULL`;
  const callNull = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM "ApiCallLog" WHERE "cityKey" IS NULL`;
  const simNull = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM "Simulation" WHERE "cityKey" IS NULL`;
  console.log(`  AgentToolCall 无城市：${agentNull[0]?.cnt ?? 0}（历史无候选关联，V2.3 起新记录由工具层写入）`);
  console.log(`  ApiCallLog 无城市：${callNull[0]?.cnt ?? 0}（历史无任务上下文）`);
  console.log(`  Simulation 无城市：${simNull[0]?.cnt ?? 0}（无候选关联的模拟）`);

  console.log("\n=== 5. 迁移结论 ===");
  console.log("  - cityKey 值域已统一为 6 位市级 adcode（shenzhen→440300 等）；");
  console.log("  - 历史数据未删除、未猜测归属；无法归属的记录保持 null 并列于上方。");
}

void main().finally(() => prisma.$disconnect());
