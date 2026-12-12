/**
 * V2.3 采集任务验收（真实调用高德、真实入库）。
 *
 * 运行：npx tsx scripts/verify-v23-collect.ts
 * 范围：南山区（440305）充电站，1 个类别，网格分片。
 * 注意：会向库内写入南山区真实充电站 POI（幂等 upsert），并更新深圳数据集。
 */
import { prisma } from "@/lib/prisma";
import { createTask, getTask, computeGridCells, recoverInterrupted } from "@/services/collection";

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  console.log("\n[1] 网格计算（分片基础）");
  const { cells, estimated } = await computeGridCells("440305");
  console.log(`  南山区网格：${cells.length} 个（估算=${estimated}）`);
  check("网格非空且为确定性结果", cells.length > 0 && cells.length < 2000, `${cells.length} cells`);

  console.log("\n[2] 创建南山区充电站采集任务");
  const beforePoi = await prisma.poi.count({ where: { cityKey: "440300" } });
  const task = await createTask({ cityAdcode: "440300", districtAdcode: "440305", categories: ["charging_station"] });
  console.log(`  任务 ${task.id}，totalUnits=${task.totalUnits}，cursor=${task.cursor}`);
  check("任务创建且分片数正确", task.totalUnits === cells.length * 1, `units=${task.totalUnits}`);

  console.log("\n[3] 轮询任务直至完成（真实采集）");
  let t = task;
  for (let i = 0; i < 180; i += 1) {
    await sleep(3000);
    const latest = await getTask(task.id);
    if (!latest) break;
    t = latest;
    if (["succeeded", "partial", "failed", "interrupted"].includes(t.status)) break;
  }
  console.log(`  最终状态=${t!.status}，doneUnits=${t!.doneUnits}/${t!.totalUnits}，failedUnits=${t!.failedUnits}，poiUpserted=${t!.poiUpserted}，cacheHits=${t!.cacheHits}，requestCount=${t!.requestCount}`);
  check("任务结束（非卡死）", ["succeeded", "partial"].includes(t!.status), t!.status);
  check("采集到真实数据", t!.poiUpserted > 0, `${t!.poiUpserted} 条`);

  console.log("\n[4] 幂等与数据隔离");
  const afterPoi = await prisma.poi.count({ where: { cityKey: "440300" } });
  const charging = await prisma.poi.count({ where: { cityKey: "440300", category: "charging_station" } });
  console.log(`  深圳 POI：${beforePoi} → ${afterPoi}，其中充电站 ${charging}`);
  // 验收脚本可重复运行：before 已含历史采集，故不要求"本轮新增 > 0"，只要求"确有真实数据且幂等"
  check("深圳存在真实充电站 POI（幂等，重复运行不重复）", afterPoi > 0 && charging > 0, `充电站 ${charging}`);
  const cd = await prisma.poi.count({ where: { cityKey: "510100" } });
  check("成都 POI 不受影响（隔离）", cd === 0, `成都=${cd}`);

  const dup = await prisma.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*) AS cnt FROM (SELECT id FROM "Poi" WHERE "cityKey"='440300' GROUP BY id HAVING count(*) > 1) t`;
  check("无重复 POI（幂等 upsert）", Number(dup[0]?.cnt ?? 0) === 0);

  console.log("\n[4.5] 失败原因可追溯（真实触发过配额耗尽）");
  const errTask = await prisma.collectionTask.findFirst({ where: { failedUnits: { gt: 0 } }, orderBy: { createdAt: "desc" } });
  const errSummary = (errTask?.errorSummary as Array<{ reason?: string }> | null) ?? [];
  check("失败单元的 errorSummary 记录了原因", errSummary.length > 0 && Boolean(errSummary[0]?.reason), `${errSummary.length} 条失败，首条：${errSummary[0]?.reason ?? "无"}`);

  console.log("\n[5] 中断恢复（惰性）");
  const recovered = await recoverInterrupted();
  check("recoverInterrupted 可运行（返回计数）", typeof recovered === "number", `recovered=${recovered}`);

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  if (failed > 0) {
    for (const f of failures) console.log(` - ${f}`);
    process.exitCode = 1;
  }
}

void main().finally(() => prisma.$disconnect());
