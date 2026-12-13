/**
 * V2.3 行政区划「增量更新 + 失效标记 + 重复导入保护」验收（真实上游调用，约 2 分钟）。
 *
 * 运行：npx tsx scripts/verify-v23-region-update.ts
 *
 * 覆盖任务书第二阶段要求：
 * - 首次导入 / 增量更新（upsert 幂等）
 * - 数据版本管理（datasetVersion）
 * - 失效行政区划标记（上游已消失的旧码置 enabled=false + deprecatedAt，**不删除**）
 * - 重复导入保护（不产生重复 adcode、二次导入 deprecated=0）
 */
import { prisma } from "@/lib/prisma";
import { importNationalRegions, searchRegions, getRegion } from "@/services/region";
import { pinyinOf } from "@/lib/region-pinyin";

const TEST_ADCODE = "999999";
let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = "") {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  console.log("\n[1] 植入一条“上游已不存在”的历史区划");
  await prisma.administrativeRegion.upsert({
    where: { adcode: TEST_ADCODE },
    update: { enabled: true, deprecatedAt: null },
    create: {
      adcode: TEST_ADCODE,
      name: "历史旧码测试市",
      shortName: "旧码测试",
      level: "city",
      parentAdcode: "440000",
      source: "amap_district",
      datasetVersion: "test-stale",
    },
  });
  check("测试旧码已就位", (await getRegion(TEST_ADCODE))?.enabled === true);

  const beforeCount = await prisma.administrativeRegion.count();

  console.log("\n[2] 第一次全量导入（真实高德调用）");
  const first = await importNationalRegions({ pinyinOf });
  console.log(`  total=${first.total} inserted=${first.inserted} updated=${first.updated} deprecated=${first.deprecated} ${first.durationMs}ms`);
  check("导入总数 3638", first.total === 3638, `${first.total}`);
  check("无重复 adcode", first.duplicateAdcodes.length === 0, `${first.duplicateAdcodes.length} 条`);
  check("旧码被标记失效（deprecated>=1）", first.deprecated >= 1, `${first.deprecated} 条：${first.deprecatedAdcodes.join(",")}`);

  const stale = await getRegion(TEST_ADCODE);
  check("旧码未被删除，但 enabled=false 且 deprecatedAt 有值", Boolean(stale) && stale!.enabled === false && stale!.deprecatedAt !== null, `enabled=${stale?.enabled}`);

  console.log("\n[3] 第二次导入（幂等 / 重复导入保护）");
  const second = await importNationalRegions({ pinyinOf });
  const afterCount = await prisma.administrativeRegion.count();
  console.log(`  total=${second.total} inserted=${second.inserted} deprecated=${second.deprecated}`);
  check("总数不变（无重复插入）", afterCount === beforeCount, `${beforeCount} → ${afterCount}`);
  check("二次导入不再产生失效（deprecated=0）", second.deprecated === 0, `${second.deprecated}`);
  const dup = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM (SELECT adcode FROM "AdministrativeRegion" GROUP BY adcode HAVING count(*) > 1) t`;
  check("adcode 无重复组", Number(dup[0]?.cnt ?? 0) === 0);

  console.log("\n[4] 数据版本与拼音未被破坏");
  const sz = await prisma.administrativeRegion.findUnique({ where: { adcode: "440300" }, select: { datasetVersion: true, pinyin: true, initials: true } });
  check("datasetVersion 已更新为本期版本", Boolean(sz?.datasetVersion) && sz!.datasetVersion !== "test-stale", `${sz?.datasetVersion}`);
  check("拼音/首字母保持（深圳 sz / shenzhen）", sz?.initials === "sz" && sz?.pinyin === "shenzhen", `${sz?.pinyin}/${sz?.initials}`);
  const found = await searchRegions("深圳");
  check("搜索仍命中 440300", found.some((r) => r.adcode === "440300"));

  console.log("\n[5] 清理测试数据");
  await prisma.administrativeRegion.deleteMany({ where: { adcode: TEST_ADCODE } });
  check("测试旧码已清理", (await getRegion(TEST_ADCODE)) === null);

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  if (failed > 0) process.exitCode = 1;
}

void main().finally(() => prisma.$disconnect());
