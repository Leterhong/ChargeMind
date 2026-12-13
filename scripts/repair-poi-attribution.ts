/**
 * POI 行政区划归属修复（V2.4 验收发现的数据缺口）。
 *
 * 背景：高德 place/around 响应经常**不带 adcode**，V2.3 采集只存了 cityKey，
 * 导致大量 POI 的 adcode 为空；同时跨市界的站点会被记到采集任务所在城市。
 * 本脚本用**已缓存的高德响应**里的 cityname/adname 反查行政区划表，补齐/纠正：
 * - adcode 为空 → 补 adcode（区县优先，缺失用市码）；
 * - 反查出的城市与当前 cityKey 不一致 → 纠正 cityKey（跨市界误归属）；
 * - 只处理能在缓存中找到的 POI，找不到的保持原样（不猜）。
 *
 * 用法：
 *   npx tsx scripts/repair-poi-attribution.ts            # 预演（只统计，不写库）
 *   npx tsx scripts/repair-poi-attribution.ts --apply    # 实际写库并刷新数据集
 */
import { prisma } from "@/lib/prisma";
import { MUNICIPALITY_ADCODES } from "@/lib/city";
import { refreshDataset } from "@/services/city-dataset";

interface CachePoi {
  id?: string;
  cityname?: string;
  adname?: string;
  adcode?: string;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const cacheRows = await prisma.poiQueryCache.findMany({
    where: { endpoint: { in: ["/v3/place/around", "/v3/place/text"] } },
    select: { payload: true },
  });

  const metaById = new Map<string, CachePoi>();
  for (const row of cacheRows) {
    const payload = row.payload as { pois?: CachePoi[] };
    for (const p of payload.pois ?? []) {
      if (!p.id) continue;
      if (!metaById.has(p.id)) metaById.set(p.id, p);
    }
  }
  console.log(`缓存响应中可索引 POI：${metaById.size}`);

  const regions = await prisma.administrativeRegion.findMany({
    where: { enabled: true },
    select: { adcode: true, name: true, shortName: true, level: true, parentAdcode: true },
  });
  const cityByName = new Map<string, string>();
  for (const r of regions) {
    if (r.level !== "city" && !MUNICIPALITY_ADCODES.includes(r.adcode as (typeof MUNICIPALITY_ADCODES)[number])) continue;
    cityByName.set(r.name, r.adcode);
    if (r.shortName) cityByName.set(r.shortName, r.adcode);
    if (r.shortName) cityByName.set(`${r.shortName}市`, r.adcode);
  }
  const districtByName = new Map<string, string>();
  for (const r of regions) {
    if (r.level === "district" && r.parentAdcode) districtByName.set(`${r.parentAdcode}:${r.name}`, r.adcode);
  }

  const pois = await prisma.poi.findMany({
    select: { id: true, name: true, adcode: true, cityKey: true, category: true },
  });

  const stats = {
    total: pois.length,
    noCacheMeta: 0,
    alreadyOk: 0,
    fillAdcode: 0,
    moveCity: 0,
    stillNoAdcode: 0,
    byTargetCity: {} as Record<string, number>,
    movedSamples: [] as Array<{ id: string; name: string; from: string | null; to: string }>,
  };

  const updates: Array<{ id: string; adcode: string; cityKey: string }> = [];
  for (const p of pois) {
    const meta = metaById.get(p.id);
    if (!meta) {
      stats.noCacheMeta += 1;
      continue;
    }
    const cityFromName = meta.cityname ? (cityByName.get(meta.cityname) ?? cityByName.get(meta.cityname.replace(/市$/, ""))) : undefined;
    const targetCity = cityFromName ?? p.cityKey;
    if (!targetCity) {
      stats.stillNoAdcode += 1;
      continue;
    }
    const district = meta.adname ? districtByName.get(`${targetCity}:${meta.adname}`) : undefined;
    const adcode = district ?? targetCity;

    const adcodeOk = p.adcode === adcode;
    const cityOk = p.cityKey === targetCity;
    if (adcodeOk && cityOk) {
      stats.alreadyOk += 1;
      continue;
    }
    if (!adcodeOk) stats.fillAdcode += 1;
    if (!cityOk) {
      stats.moveCity += 1;
      stats.byTargetCity[targetCity] = (stats.byTargetCity[targetCity] ?? 0) + 1;
      if (stats.movedSamples.length < 10) stats.movedSamples.push({ id: p.id, name: p.name, from: p.cityKey, to: targetCity });
    }
    updates.push({ id: p.id, adcode, cityKey: targetCity });
  }

  console.log(JSON.stringify(stats, null, 2));
  console.log(`待更新 ${updates.length} 条${apply ? "（执行写库）" : "（预演，不写库）"}`);
  if (!apply || updates.length === 0) return;

  const CHUNK = 500;
  for (let i = 0; i < updates.length; i += CHUNK) {
    const chunk = updates.slice(i, i + CHUNK);
    await prisma.$transaction(
      chunk.map((u) =>
        prisma.poi.update({ where: { id: u.id }, data: { adcode: u.adcode, cityKey: u.cityKey } }),
      ),
    );
  }

  const targets = [...new Set(updates.map((u) => u.cityKey))];
  for (const city of targets) {
    const ds = await refreshDataset(city, { force: true });
    console.log(`数据集重算：${city} recordCount=${ds.recordCount} completeness=${(ds.completeness * 100).toFixed(0)}%`);
  }
}

void main()
  .catch((e: unknown) => {
    console.error("修复失败：", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
