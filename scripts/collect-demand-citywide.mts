/**
 * 深圳市需求 POI 全城补齐采集（可断点续跑）。
 *
 * 背景：城市级需求 POI 的 500m 格网占用率是数据代表性的硬指标之一。
 * 周边检索适合以候选点为中心，但覆盖全城会消耗大量请求；本脚本使用高德
 * `/v3/place/text` 的分类+城市检索，把每个需求类别铺到全市，再逐条 upsert 到 Poi。
 *
 * 运行：
 *   npx tsx scripts/collect-demand-citywide.ts                 # 干跑，不消耗配额
 *   npx tsx scripts/collect-demand-citywide.ts --execute       # 真正采集（有配额保护）
 *   npx tsx scripts/collect-demand-citywide.ts --execute --max-requests=240
 *
 * 约束：所有请求仍经过 ApiCallLog / PoiQueryCache / DataSourceQuota；遇到 10045 等配额错误立即停止并记录，
 * 下次运行从本地 state 的下一页继续，不重跑已完成页面，不伪造成功。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (existsSync(path.join(projectRoot, ".env"))) {
  process.loadEnvFile(path.join(projectRoot, ".env"));
}
if (existsSync(path.join(projectRoot, ".env.local"))) {
  process.loadEnvFile(path.join(projectRoot, ".env.local"));
}

const { prisma } = await import("@/lib/prisma");
const { POI_CATEGORIES } = await import("@/config/poi-categories");
const { textSearchPage } = await import("@/services/amap-poi");
const { acquireQuota, markQuotaError } = await import("@/services/collection-quota");
const { refreshDataset } = await import("@/services/city-dataset");
const { createCitySnapshot } = await import("@/services/data-snapshot");
const { assessDataQuality } = await import("@/services/data-quality");

type RawPoi = {
  id: string;
  name: string;
  typecode?: string;
  type?: string;
  location: string;
  adcode?: string;
  address?: string | string[];
  distance?: string;
};

type DemandState = {
  version: 1;
  dataVersion: string;
  nextPage: Record<string, number>;
  done: Record<string, boolean>;
  requestsThisState: number;
  upsertedThisState: number;
  excludedThisState: number;
  lastRunAt: string | null;
  lastStopReason: string | null;
};

const execute = process.argv.includes("--execute");
const maxArg = process.argv.find((a) => a.startsWith("--max-requests="));
const maxRequests = Math.max(1, Number(maxArg?.split("=")[1] ?? process.env.DEMAND_COLLECTION_MAX_REQUESTS ?? 240));
const cityName = "深圳";
const cityAdcode = "440300";
const dataVersion = "demand-citywide-20261224";
const statePath = path.join(projectRoot, ".local", "shenzhen-demand-text-state.json");
const reportPath = path.join(projectRoot, ".local", "shenzhen-demand-text-report.json");

// Sparse categories first: they spread across more districts and grid cells per returned POI.
const categoryKeys = [
  "gas_station",
  "transit_hub",
  "sports",
  "mall",
  "education",
  "office",
  "residential",
  "parking",
  "consumption",
];
const categoryMap = new Map(POI_CATEGORIES.map((c) => [c.key, c]));
const selected = categoryKeys.map((key) => {
  const def = categoryMap.get(key);
  if (!def) throw new Error(`Unknown category ${key}`);
  return def;
});

function freshState(): DemandState {
  return {
    version: 1,
    dataVersion,
    nextPage: Object.fromEntries(categoryKeys.map((key) => [key, 1])),
    done: Object.fromEntries(categoryKeys.map((key) => [key, false])),
    requestsThisState: 0,
    upsertedThisState: 0,
    excludedThisState: 0,
    lastRunAt: null,
    lastStopReason: null,
  };
}

function loadState(): DemandState {
  if (!existsSync(statePath)) return freshState();
  const raw = JSON.parse(readFileSync(statePath, "utf8")) as Partial<DemandState>;
  const fallback = freshState();
  return {
    ...fallback,
    ...raw,
    nextPage: { ...fallback.nextPage, ...(raw.nextPage ?? {}) },
    done: { ...fallback.done, ...(raw.done ?? {}) },
  };
}

function saveJsonAtomic(filePath: string, value: unknown) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, filePath);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function parseLocation(value: string) {
  const [lngRaw, latRaw] = value.split(",");
  const lng = Number(lngRaw);
  const lat = Number(latRaw);
  return Number.isFinite(lng) && Number.isFinite(lat) ? { lng, lat } : null;
}

async function upsertDemandPoi(raw: RawPoi, category: string) {
  const loc = parseLocation(raw.location);
  if (!loc || !raw.id || !raw.name) return { upserted: false, excluded: true };
  const adcode = typeof raw.adcode === "string" && raw.adcode.startsWith("4403") ? raw.adcode : null;
  const now = new Date();
  const fingerprint = createHash("sha1")
    .update(JSON.stringify({ name: raw.name, category, lng: loc.lng, lat: loc.lat, source: "amap_webservice" }))
    .digest("hex");
  await prisma.poi.upsert({
    where: { id: raw.id },
    update: {
      name: raw.name,
      category,
      lng: loc.lng,
      lat: loc.lat,
      cityKey: cityAdcode,
      adcode,
      source: "amap_webservice",
      datasetVersion: dataVersion,
      collectedAt: now,
      lastSeenAt: now,
      status: "active",
      rawPayload: raw as unknown as object,
      fingerprint,
    },
    create: {
      id: raw.id,
      name: raw.name,
      category,
      lng: loc.lng,
      lat: loc.lat,
      cityKey: cityAdcode,
      adcode,
      source: "amap_webservice",
      datasetVersion: dataVersion,
      lastSeenAt: now,
      status: "active",
      rawPayload: raw as unknown as object,
      fingerprint,
    },
  });
  return { upserted: true, excluded: false };
}

const state = loadState();
const before = await assessDataQuality(cityAdcode);
let runRequests = 0;
let stopReason: string | null = null;
let pagesFetched = 0;
let runUpserted = 0;
let runExcluded = 0;
let seenThisRun = 0;
const perCategoryLog: Array<Record<string, unknown>> = [];

console.log(`[demand] city=${cityAdcode} strategy=place/text maxRequests=${maxRequests} execute=${execute}`);
console.log(
  `[demand] before: level=${before.level} sufficient=${before.sufficient} occupancy=${(before.occupancy500m * 100).toFixed(2)}% top5=${(before.topGridShare * 100).toFixed(0)}% districts=${before.districtsCovered} demandPoi=${before.demandPoiCount}`,
);

try {
  for (const cat of selected) {
    if (state.done[cat.key]) continue;
    let catUpserted = 0;
    let catExcluded = 0;
    let catRequests = 0;
    let page = state.nextPage[cat.key] ?? 1;

    while (page <= 24) {
      if (runRequests >= maxRequests) {
        stopReason = `run request budget reached (${maxRequests})`;
        break;
      }

      if (!execute) {
        // Dry-run: show planned pages only; no quota is consumed.
        console.log(`[demand] dry-run ${cat.key}: next page ${page}`);
        break;
      }

      let quota: { ok: boolean; reason?: string; waitMs?: number } = { ok: false };
      for (let attempt = 0; attempt < 3; attempt++) {
        quota = await acquireQuota();
        if (quota.ok) break;
        if (quota.reason?.includes("minute quota") && (quota.waitMs ?? 0) <= 65_000) {
          console.log(`[quota] minute window reached, waiting ${Math.ceil((quota.waitMs ?? 60_000) / 1000)}s`);
          await sleep((quota.waitMs ?? 60_000) + 800);
          continue;
        }
        break;
      }
      if (!quota.ok) {
        stopReason = quota.reason ?? "quota unavailable";
        break;
      }

      let result: { pois: RawPoi[]; count: number; fromCache: boolean };
      try {
        result = await textSearchPage({ city: cityName, codes: cat.codes, page });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/10003|10004|10021|10045|OVER_QUERY_LIMIT|quota/i.test(message)) {
          await markQuotaError(message);
          stopReason = `provider quota/error: ${message}`;
        } else {
          stopReason = `page failed: ${message}`;
        }
        break;
      }

      runRequests += 1;
      state.requestsThisState += 1;
      catRequests += 1;
      pagesFetched += 1;
      seenThisRun += result.pois.length;

      for (const raw of result.pois) {
        const outcome = await upsertDemandPoi(raw, cat.key);
        if (outcome.upserted) {
          catUpserted += 1;
          runUpserted += 1;
          state.upsertedThisState += 1;
        } else if (outcome.excluded) {
          catExcluded += 1;
          runExcluded += 1;
          state.excludedThisState += 1;
        }
      }

      const isLastPage = result.pois.length < 25 || page * 25 >= result.count || result.count === 0;
      state.nextPage[cat.key] = page + 1;
      if (isLastPage || page >= 24) state.done[cat.key] = true;
      state.lastRunAt = new Date().toISOString();
      state.lastStopReason = null;
      saveJsonAtomic(statePath, state);

      if (page === 1 || page % 6 === 0 || isLastPage) {
        console.log(
          `[demand] ${cat.key} page=${page} returned=${result.pois.length} count=${result.count}${result.fromCache ? " cache" : ""} upserted=${catUpserted} excluded=${catExcluded}`,
        );
      }
      if (isLastPage || page >= 24) break;
      page += 1;
    }

    perCategoryLog.push({
      category: cat.key,
      pagesRequested: catRequests,
      upserted: catUpserted,
      excluded: catExcluded,
      done: Boolean(state.done[cat.key]),
      nextPage: state.nextPage[cat.key],
    });
    if (stopReason) break;
  }
} catch (error) {
  stopReason = `unexpected: ${error instanceof Error ? error.message : String(error)}`;
  console.error(`[demand] stopped: ${stopReason}`);
} finally {
  state.lastStopReason = stopReason;
  state.lastRunAt = new Date().toISOString();
  saveJsonAtomic(statePath, state);
}

if (execute && runUpserted > 0) {
  try {
    await refreshDataset(cityAdcode, { force: true });
    await createCitySnapshot({ cityAdcode, dataVersion });
  } catch (error) {
    console.error(`[demand] dataset refresh failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const after = await assessDataQuality(cityAdcode);
const report = {
  generatedAt: new Date().toISOString(),
  execute,
  cityAdcode,
  dataVersion,
  maxRequests,
  stopReason,
  pagesFetched,
  runRequests,
  seenThisRun,
  runUpserted,
  runExcluded,
  perCategoryLog,
  state,
  before: {
    level: before.level,
    sufficient: before.sufficient,
    occupancy500m: before.occupancy500m,
    topGridShare: before.topGridShare,
    districtsCovered: before.districtsCovered,
    demandPoiCount: before.demandPoiCount,
  },
  after: {
    level: after.level,
    sufficient: after.sufficient,
    occupancy500m: after.occupancy500m,
    topGridShare: after.topGridShare,
    districtsCovered: after.districtsCovered,
    demandPoiCount: after.demandPoiCount,
    demandCategories: after.demandCategories,
    cacheQueryCenters: after.cacheQueryCenters,
    notes: after.notes,
  },
};
if (execute) saveJsonAtomic(reportPath, report);
console.log(
  `[demand] after: level=${after.level} sufficient=${after.sufficient} occupancy=${(after.occupancy500m * 100).toFixed(2)}% top5=${(after.topGridShare * 100).toFixed(0)}% districts=${after.districtsCovered} demandPoi=${after.demandPoiCount}`,
);
console.log(`[demand] done: requests=${runRequests} pages=${pagesFetched} upserted=${runUpserted} stop=${stopReason ?? "complete"}`);
await prisma.$disconnect();
