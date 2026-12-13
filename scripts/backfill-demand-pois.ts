/**
 * 从「已缓存的真实高德响应」回填需求类 POI（V2.4 前置数据准备）。
 *
 * 背景：V2.4 的密度/盲区/机会分析需要住宅、办公、商业、枢纽等需求类 POI，
 * 而 V2.3 的采集主要覆盖充电站。库内 PoiQueryCache 中已存在此前真实调用高德得到的
 * 周边检索响应（`/v3/place/around`），本脚本把这些**真实响应**里的需求类 POI 落库，
 * 不发起任何新的网络请求、不消耗配额、不生成任何虚构数据。
 *
 * 用法：
 *   npx tsx scripts/backfill-demand-pois.ts            # 全量回填
 *   npx tsx scripts/backfill-demand-pois.ts 440300     # 只回填指定城市
 *
 * 原则：
 * - 只新增（skipDuplicates），**不覆盖**已存在的 POI（避免把充电站/人工数据改坏）；
 * - 分类无法识别的记录跳过并计数；
 * - 城市归属由 adcode 上溯（不猜测）；无法归属的跳过并计数；
 * - 数据来源标记 `amap_cache`，`collectedAt` 取缓存抓取时间（如实反映数据时点）。
 */
import { prisma } from "@/lib/prisma";
import { POI_CATEGORIES } from "@/config/poi-categories";
import { cityFromAdcode, cityFromCoords, MUNICIPALITY_ADCODES } from "@/lib/city";
import { refreshDataset } from "@/services/city-dataset";

interface RawPoi {
  id?: string;
  name?: string;
  typecode?: string;
  location?: string;
  adcode?: string;
  cityname?: string;
  adname?: string;
}

interface CachePayload {
  pois?: RawPoi[];
}

function categoryOf(typecode: string | undefined): string | null {
  if (!typecode) return null;
  const codes = typecode.split(";").map((s) => s.trim());
  for (const def of POI_CATEGORIES) {
    for (const code of def.codes) {
      if (codes.some((c) => c === code || c.startsWith(code))) return def.key;
    }
  }
  return null;
}

async function main() {
  const onlyCity = process.argv[2] && /^\d{6}$/.test(process.argv[2]) ? process.argv[2] : null;

  const rows = await prisma.poiQueryCache.findMany({
    where: { endpoint: "/v3/place/around" },
    select: { queryHash: true, payload: true, fetchedAt: true },
  });
  console.log(`缓存周边检索响应：${rows.length} 条`);

  // 高德部分响应不带 adcode，只有 cityname/adname；用行政区划表做名称映射（不猜）
  const regions = await prisma.administrativeRegion.findMany({
    where: { enabled: true, OR: [{ level: "city" }, { adcode: { in: [...MUNICIPALITY_ADCODES] } }, { level: "district" }] },
    select: { adcode: true, name: true, shortName: true, level: true, parentAdcode: true },
  });
  const cityByName = new Map<string, string>();
  const cityNames = new Set<string>();
  for (const r of regions) {
    if (r.level !== "city" && !MUNICIPALITY_ADCODES.includes(r.adcode as (typeof MUNICIPALITY_ADCODES)[number])) continue;
    cityNames.add(r.adcode);
    cityByName.set(r.name, r.adcode);
    if (r.shortName) cityByName.set(r.shortName, r.adcode);
    if (r.shortName) cityByName.set(`${r.shortName}市`, r.adcode);
  }
  const districtByName = new Map<string, string>();
  for (const r of regions) {
    if (r.level !== "district" || !r.parentAdcode) continue;
    districtByName.set(`${r.parentAdcode}:${r.name}`, r.adcode);
  }

  const cityCache = new Map<string, string | null>();
  async function resolveCityForPoi(p: RawPoi, lng: number, lat: number): Promise<string | null> {
    if (p.adcode && /^\d{6}$/.test(p.adcode)) {
      const cached = cityCache.get(p.adcode);
      if (cached !== undefined) return cached;
      const fromAd = await cityFromAdcode(p.adcode);
      cityCache.set(p.adcode, fromAd);
      if (fromAd) return fromAd;
    }
    if (p.cityname) {
      const byName = cityByName.get(p.cityname) ?? cityByName.get(p.cityname.replace(/市$/, ""));
      if (byName) return byName;
    }
    // 兜底：按坐标吸附（引擎侧有 120km 阈值；港澳台中心已排除）
    return cityFromCoords(lng, lat);
  }

  const existing = new Set(
    (await prisma.poi.findMany({ select: { id: true } })).map((p) => p.id),
  );

  const stats = {
    parsed: 0,
    noCategory: 0,
    chargingSkipped: 0,
    noLocation: 0,
    noCity: 0,
    dup: 0,
    existing: 0,
    toInsert: 0,
    byCategory: {} as Record<string, number>,
    byCity: {} as Record<string, number>,
  };

  const inserts: Array<{ id: string; name: string; category: string; lng: number; lat: number; adcode: string | null; cityKey: string; source: string; collectedAt: Date }> = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const payload = row.payload as unknown as CachePayload;
    const pois = Array.isArray(payload?.pois) ? payload.pois : [];
    for (const p of pois) {
      stats.parsed += 1;
      if (!p.id || !p.name || !p.location) {
        stats.noLocation += 1;
        continue;
      }
      const cat = categoryOf(p.typecode);
      if (!cat) {
        stats.noCategory += 1;
        continue;
      }
      if (cat === "charging_station") {
        stats.chargingSkipped += 1;
        continue;
      }
      const [lngRaw, latRaw] = p.location.split(",");
      const lng = Number(lngRaw);
      const lat = Number(latRaw);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        stats.noLocation += 1;
        continue;
      }
      if (seen.has(p.id)) {
        stats.dup += 1;
        continue;
      }
      seen.add(p.id);

      const adcodeRaw = p.adcode && /^\d{6}$/.test(p.adcode) ? p.adcode : null;
      const city = await resolveCityForPoi(p, lng, lat);
      if (!city) {
        stats.noCity += 1;
        continue;
      }
      if (onlyCity && city !== onlyCity) continue;
      const district = p.adname ? districtByName.get(`${city}:${p.adname}`) ?? null : null;
      const adcode = adcodeRaw ?? district ?? city;
      if (existing.has(p.id)) {
        stats.existing += 1;
        continue;
      }

      inserts.push({ id: p.id, name: p.name, category: cat, lng, lat, adcode, cityKey: city, source: "amap_cache", collectedAt: row.fetchedAt });
      stats.byCategory[cat] = (stats.byCategory[cat] ?? 0) + 1;
      stats.byCity[city] = (stats.byCity[city] ?? 0) + 1;
      existing.add(p.id); // 同批次去重
    }
  }

  stats.toInsert = inserts.length;
  if (inserts.length > 0) {
    await prisma.poi.createMany({ data: inserts, skipDuplicates: true });
  }

  console.log(JSON.stringify(stats, null, 2));

  for (const city of Object.keys(stats.byCity)) {
    const ds = await refreshDataset(city, { force: true });
    console.log(`数据集已重算：${city} recordCount=${ds.recordCount} completeness=${(ds.completeness * 100).toFixed(0)}% 状态=${ds.status}`);
  }
}

void main()
  .catch((e: unknown) => {
    console.error("回填失败：", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
