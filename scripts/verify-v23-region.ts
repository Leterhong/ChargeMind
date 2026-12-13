/**
 * V2.3 行政区划服务验收（真实查库 / 真实上游调用）。
 *
 * 运行：npx tsx scripts/verify-v23-region.ts
 * 退出码：0 = 全部通过；1 = 存在失败项。
 *
 * 覆盖：adcode 解析、旧业务键兼容、区县上溯、直辖市归并、港澳拒绝、
 *       坐标归属阈值、名称/拼音/首字母/adcode 搜索、级联、祖先链、真实边界。
 */
import { prisma } from "@/lib/prisma";
import { resolveCity, cityFromCoords, normalizeCityKey, MUNICIPALITY_ADCODES } from "@/lib/city";
import { ancestorChain, listChildren, listSelectableCities, searchRegions, ensureBoundary, getBoundary } from "@/services/region";

let passed = 0;
let failed = 0;
const failures: string[] = [];

async function check(name: string, fn: () => Promise<string | void>) {
  try {
    const detail = await fn();
    passed += 1;
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    failed += 1;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`${name}: ${msg}`);
    console.log(`  ✗ ${name} — ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  console.log("\n[1] 行政区划入库结果（真实计数）");
  await check("四级分布与导入统计一致", async () => {
    const rows = await prisma.administrativeRegion.groupBy({ by: ["level"], _count: { _all: true } });
    const map = Object.fromEntries(rows.map((r) => [r.level, r._count._all]));
    assert(map.country === 1, `country=${map.country}`);
    assert(map.province === 34, `province=${map.province}`);
    assert(map.city === 390, `city=${map.city}`);
    assert(map.district === 3213, `district=${map.district}`);
    assert(!map.street, `不应入库 street：${map.street}`);
    return `国 ${map.country} / 省 ${map.province} / 市 ${map.city} / 区县 ${map.district}`;
  });

  await check("adcode 唯一（无重复主键组）", async () => {
    const dup = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT count(*) AS cnt FROM (SELECT adcode FROM "AdministrativeRegion" GROUP BY adcode HAVING count(*) > 1) t`;
    assert(Number(dup[0]?.cnt ?? 0) === 0, `重复组=${dup[0]?.cnt}`);
  });

  await check("港澳台标记为数据受限（partial），且带原因", async () => {
    const rows = await prisma.administrativeRegion.findMany({
      where: { adcode: { in: ["810000", "820000", "710000"] } },
      select: { adcode: true, dataConfidence: true, unsupportedReason: true },
    });
    assert(rows.length === 3, `命中 ${rows.length}`);
    for (const r of rows) {
      assert(r.dataConfidence === "partial", `${r.adcode} confidence=${r.dataConfidence}`);
      assert(Boolean(r.unsupportedReason), `${r.adcode} 缺少数限原因`);
    }
    return "3 个地区均 partial";
  });

  console.log("\n[2] 城市解析（adcode 权威 + 旧值兼容）");
  await check("440300 → 深圳市", async () => {
    const c = await resolveCity("440300");
    assert(c?.name === "深圳市", `得到 ${c?.name}`);
    assert(c?.provinceName === "广东省", `province=${c?.provinceName}`);
    return `${c?.name} / ${c?.provinceName}`;
  });

  await check("旧业务键 shenzhen → 440300（Cookie 兼容）", async () => {
    assert(normalizeCityKey("shenzhen") === "440300", "归一失败");
    const c = await resolveCity("shenzhen");
    assert(c?.adcode === "440300", `adcode=${c?.adcode}`);
  });

  await check("区县 440305（南山区）→ 上溯到 440300", async () => {
    const c = await resolveCity("440305");
    assert(c?.adcode === "440300", `得到 ${c?.adcode} ${c?.name}`);
    return `${c?.name}`;
  });

  await check("直辖市 110000（北京市）可作为城市", async () => {
    const c = await resolveCity("110000");
    assert(c?.adcode === "110000", `得到 ${c?.adcode}`);
    return `${c?.name} level=${c?.level}`;
  });

  await check("直辖市的拆分单元 110100（北京城区）→ 归并到 110000", async () => {
    const c = await resolveCity("110100");
    assert(c?.adcode === "110000", `得到 ${c?.adcode} ${c?.name}`);
    return c?.name;
  });

  await check("重庆城区 500100 → 500000（重庆市）", async () => {
    const c = await resolveCity("500100");
    assert(c?.adcode === "500000", `得到 ${c?.adcode} ${c?.name}`);
  });

  await check("港澳不作为可选城市（810000 → null，明确拒绝而非冒充）", async () => {
    const c = await resolveCity("810000");
    assert(c === null, `不应解析为城市，实际 ${c?.adcode}`);
  });

  await check("台湾城市继承受限状态（710400 台中市 → partial，不可分析）", async () => {
    const c = await resolveCity("710400");
    assert(c !== null, "710400 应能解析（用于浏览区划）");
    assert(c!.dataConfidence === "partial", `dataConfidence=${c!.dataConfidence}（应为 partial）`);
    assert(Boolean(c!.unsupportedReason), "缺少受限原因");
    return `${c!.name} → ${c!.dataConfidence}`;
  });

  await check("不存在的 adcode 返回 null（不猜）", async () => {
    assert((await resolveCity("519999")) === null, "519999 不应存在");
    assert((await resolveCity("abcdef")) === null, "非法格式应返回 null");
  });

  console.log("\n[3] 坐标归属（阈值内才归属）");
  await check("深圳中心坐标 → 440300", async () => {
    const ad = await cityFromCoords(114.0579, 22.5435);
    assert(ad === "440300", `得到 ${ad}`);
  });

  await check("北京天安门坐标 → 110000（不得落到河北城市）", async () => {
    const ad = await cityFromCoords(116.3974, 39.9093);
    assert(ad === "110000", `得到 ${ad}`);
  });

  await check("远离城市的坐标 → null（不硬归最近城市）", async () => {
    // 日本海海域，距中国最近地级市中心 > 500 km，必须拒绝而非硬归
    const ad = await cityFromCoords(135.0, 45.0);
    assert(ad === null, `得到 ${ad}（应拒绝归属）`);
  });

  console.log("\n[4] 搜索与级联");
  await check("名称搜索「杭州」→ 330100", async () => {
    const rows = await searchRegions("杭州");
    assert(rows.some((r) => r.adcode === "330100"), `结果 ${rows.map((r) => r.adcode).join(",")}`);
    return `${rows.length} 条`;
  });

  await check("首字母搜索「sz」命中深圳", async () => {
    const rows = await searchRegions("sz");
    assert(rows.some((r) => r.adcode === "440300"), `结果 ${rows.map((r) => r.adcode).join(",")}`);
    return `${rows.length} 条`;
  });

  await check("拼音搜索「chengdu」命中成都", async () => {
    const rows = await searchRegions("chengdu");
    assert(rows.some((r) => r.adcode === "510100"), `结果 ${rows.map((r) => r.adcode).join(",")}`);
  });

  await check("adcode 前缀搜索「4403」命中深圳及其区县", async () => {
    const rows = await searchRegions("4403", { levels: ["city", "district"], limit: 50 });
    assert(rows.some((r) => r.adcode === "440300"), `结果 ${rows.map((r) => r.adcode).join(",")}`);
    return `${rows.length} 条`;
  });

  await check("搜索不返回受限地区（「台北」无结果；台湾省下无可选城市）", async () => {
    const rows = await searchRegions("台北");
    assert(rows.length === 0, `不应返回受限城市：${rows.map((r) => `${r.name}(${r.adcode})`).join(",")}`);
    const twCities = await listSelectableCities("710000");
    assert(twCities.length === 0, `台湾省下不应有可选城市，实际 ${twCities.length}`);
    return "受限地区已从选择器数据源排除";
  });

  await check("省级级联：广东省下 21 个地级市", async () => {
    const rows = await listChildren("440000", "city");
    assert(rows.length === 21, `得到 ${rows.length}`);
    return rows.slice(0, 3).map((r) => r.name).join("、");
  });

  await check("直筒子市（东莞 441900）无区县子级", async () => {
    const rows = await listChildren("441900", "district");
    assert(rows.length === 0, `不应有区县，实际 ${rows.length}`);
  });

  await check("祖先链 440305 → 国/省/市/区四级", async () => {
    const chain = await ancestorChain("440305");
    assert(chain.length === 4, `链长 ${chain.length}`);
    assert(chain[0]!.level === "country", "首级不是 country");
    assert(chain[3]!.adcode === "440305", "末级不是南山区");
    return chain.map((c) => c.name).join(" > ");
  });

  console.log("\n[5] 真实边界（上游调用 + 缓存）");
  await check("深圳 440300 边界可获取且入库", async () => {
    const b = await ensureBoundary("440300");
    assert(b !== null, "边界为空（不应发生）");
    assert(b!.polyline.length > 1000, `polyline 过短：${b!.polyline.length}`);
    assert(b!.pointCount > 100, `点数过少：${b!.pointCount}`);
    const again = await getBoundary("440300");
    assert(again !== null, "入库后读不到");
    return `${b!.polyline.length} 字符 / ${b!.pointCount} 点 / cache=${b!.fromCache}`;
  });

  await check("第二次获取命中缓存（不重复请求上游）", async () => {
    const b = await ensureBoundary("440300");
    assert(b?.fromCache === true, "未走缓存");
  });

  await check("直辖市白名单与库内一致", async () => {
    for (const adcode of MUNICIPALITY_ADCODES) {
      const row = await prisma.administrativeRegion.findUnique({ where: { adcode }, select: { level: true, name: true } });
      assert(row !== null, `${adcode} 不存在`);
      assert(row!.level === "province", `${adcode} level=${row!.level}`);
    }
    return MUNICIPALITY_ADCODES.join(",");
  });

  console.log(`\n== 结果：通过 ${passed}，失败 ${failed} ==`);
  if (failed > 0) {
    console.log("失败项：");
    for (const f of failures) console.log(` - ${f}`);
    process.exitCode = 1;
  }
}

void main().finally(() => prisma.$disconnect());
