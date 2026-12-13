/**
 * 全国行政区划导入（离线脚本，幂等）。
 *
 * 用法（容器内）：
 *   npx tsx prisma/seed-regions.ts            # 导入并输出统计
 *   npx tsx prisma/seed-regions.ts --probe    # 只探测拼音样本与上游连通性，不写库
 *
 * 事实依据（实测）：一次 `keywords=中国&subdistrict=3` 返回省级 34 / 地级市 416 / 区县 3615，
 * 约 472 KB、耗时约 54 秒。因此本脚本只调用上游一次，重复执行不会产生重复 adcode。
 */
import { prisma } from "@/lib/prisma";
import { importNationalRegions } from "@/services/region";
import { fetchNationalTree } from "@/services/amap-district";
import { pinyinOf } from "@/lib/region-pinyin";

async function probe() {
  console.log("=== 拼音样本（人工核对多音字）===");
  for (const name of ["深圳", "杭州", "重庆", "厦门", "长沙", "六安", "亳州", "内蒙古"]) {
    const p = pinyinOf(name);
    console.log(`  ${name} → pinyin=${p.pinyin} initials=${p.initials}`);
  }
  console.log("\n=== 上游连通性 ===");
  const t0 = Date.now();
  const tree = await fetchNationalTree();
  const provs = tree.districts ?? [];
  const cities = provs.reduce((s, p) => s + (p.districts?.length ?? 0), 0);
  const districts = provs.reduce((s, p) => s + (p.districts ?? []).reduce((t, c) => t + (c.districts?.length ?? 0), 0), 0);
  console.log(`  国家=${tree.name}(${tree.adcode}) 省=${provs.length} 地级=${cities} 三级=${districts} 耗时=${Date.now() - t0}ms`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--probe")) {
    await probe();
    return;
  }

  console.log("=== 开始导入全国行政区划 ===");
  const stats = await importNationalRegions({ pinyinOf });
  console.log(JSON.stringify(stats, null, 2));

  const rows = await prisma.administrativeRegion.groupBy({ by: ["level"], _count: { _all: true } });
  console.log("=== 库内实际分布 ===");
  for (const r of rows) console.log(`  ${r.level}: ${r._count._all}`);

  const dup = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM (SELECT adcode FROM "AdministrativeRegion" GROUP BY adcode HAVING count(*) > 1) t`;
  console.log(`重复 adcode 组数=${dup[0]?.cnt ?? 0}`);
  const disabled = await prisma.administrativeRegion.count({ where: { enabled: false } });
  console.log(`失效（enabled=false，历史保留）=${disabled}`);
}

void main()
  .catch((e: unknown) => {
    console.error("导入失败：", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
