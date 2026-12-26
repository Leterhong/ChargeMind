import { createHash } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { AppError, Errors } from "@/lib/errors";
import { OutboundError, getJson } from "@/lib/http-client";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/**
 * 高德 Web 服务取数封装 v2：分类查询 / 分页 / 去重 / 缓存 / 错误处理 / 调用记录。
 * - Key 仅存服务端环境变量；未配置返回 NOT_CONFIGURED，绝不伪造结果。
 * - 缓存写入 PostgreSQL（PoiQueryCache），TTL 内命中不再请求上游。
 * - 每次真实上游调用写 ApiCallLog（参数摘要不含 key），供验收追溯。
 */
const BASE = "https://restapi.amap.com";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PAGES = 4;

export interface RawPoi {
  id: string;
  name: string;
  typecode?: string;
  type?: string;
  location: string;
  adcode?: string;
  address?: string | string[];
  distance?: string;
}

interface BaseResp {
  status: string;
  info: string;
  infocode: string;
}

/** 兜底取网络错误码（非 OutboundError 的异常走这里）。 */
function extractNetworkCode(err: unknown): string {
  let cur: unknown = err;
  for (let i = 0; i < 5 && cur && typeof cur === "object"; i += 1) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return "UNKNOWN";
}

function paramHash(path: string, params: Record<string, string>): string {
  const s = path + "?" + Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
  return createHash("sha256").update(s).digest("hex").slice(0, 32);
}

async function logCall(entry: {
  endpoint: string;
  params: Record<string, string>;
  status: "ok" | "error" | "cache_hit";
  infocode?: string;
  resultCount?: number;
  durationMs?: number;
}) {
  try {
    await prisma.apiCallLog.create({
      data: {
        endpoint: entry.endpoint,
        params: entry.params,
        status: entry.status,
        infocode: entry.infocode ?? null,
        resultCount: entry.resultCount ?? null,
        durationMs: entry.durationMs ?? null,
      },
    });
  } catch (e) {
    logger.warn("api_call_log_failed", { err: e });
  }
}

export interface CachedPayload<T> {
  body: T;
  fromCache: boolean;
  fetchedAt: Date;
}

async function callCached<T extends BaseResp>(
  path: string,
  params: Record<string, string>,
  apiKey?: string,
): Promise<CachedPayload<T>> {
  const hash = paramHash(path, params);
  const cached = await prisma.poiQueryCache.findUnique({ where: { queryHash: hash } });
  if (cached && Date.now() - cached.fetchedAt.getTime() < CACHE_TTL_MS) {
    await logCall({ endpoint: path, params, status: "cache_hit" });
    return { body: cached.payload as unknown as T, fromCache: true, fetchedAt: cached.fetchedAt };
  }

  const key = apiKey?.trim() || getServerEnv().AMAP_WEBSERVICE_KEY;
  if (!key) throw Errors.notConfigured("高德 Web 服务 Key（AMAP_WEBSERVICE_KEY）");

  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries({ ...params, key })) url.searchParams.set(k, v);
  const t0 = Date.now();
  let result: { status: number; body: T };
  try {
    result = await getJson<T>(url, { timeoutMs: 15000, attempts: 2 });
  } catch (e) {
    const code = e instanceof OutboundError ? e.code : extractNetworkCode(e);
    await logCall({ endpoint: path, params, status: "error", infocode: `NETWORK:${code}`, durationMs: Date.now() - t0 });
    logger.error("amap_fetch_failed", { path, code });
    throw Errors.upstream("高德 Web 服务", { reason: "network", networkCode: code });
  }
  const body = result.body;
  const durationMs = Date.now() - t0;
  if (result.status !== 200 || body.status !== "1") {
    await logCall({ endpoint: path, params, status: "error", infocode: body.infocode ?? String(result.status), durationMs });
    logger.warn("amap_error", { infocode: body.infocode, info: body.info });
    throw new AppError("UPSTREAM_ERROR", `高德 Web 服务调用失败（${body.infocode ?? result.status}）`, 502, {
      infocode: body.infocode,
      info: body.info,
    });
  }
  await logCall({ endpoint: path, params, status: "ok", infocode: body.infocode, durationMs });
  const fetchedAt = new Date();
  await prisma.poiQueryCache.upsert({
    where: { queryHash: hash },
    update: { payload: body as object, fetchedAt },
    create: { queryHash: hash, endpoint: path, params: params as object, payload: body as object },
  });
  return { body, fromCache: false, fetchedAt };
}

/** 工具级查询状态：来源（source）与状态（status）严格分开 */
export type PoiQueryStatus = "success" | "empty" | "failed" | "not_queried" | "cached";
export type PoiQuerySource = "amap_webservice" | "amap_cache" | "db_sample" | "user_input";

export interface AroundResult {
  pois: RawPoi[];
  pages: number;
  deduped: number;
  status: PoiQueryStatus;
  source: PoiQuerySource;
  fromCache: boolean;
  fetchedAt: string;
  /** 失败时的原因（仅 status=failed 时有值） */
  errorReason?: string;
}

/** 周边分类检索：分页拉取（上限 MAX_PAGES）+ 按 poiId 去重（V2.2：返回状态与来源）。 */
export async function aroundByCategory(opts: {
  location: string;
  radiusM: number;
  codes: string[];
  /** BYOK：采集任务所属访问者自己的高德 Web 服务 Key；不传则使用平台环境 Key */
  apiKey?: string;
  /** 分页间隔（毫秒）：采集任务传入以规避高德 QPS 限频；实时取数可传 0 */
  pageDelayMs?: number;
}): Promise<AroundResult> {
  const types = opts.codes.join("|");
  const seen = new Map<string, RawPoi>();
  let pages = 0;
  let rawTotal = 0;
  let anyCache = false;
  let anyLive = false;
  let fetchedAt = new Date();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await callCached<BaseResp & { pois?: RawPoi[]; count?: string }>("/v3/place/around", {
      location: opts.location,
      types,
      radius: String(Math.min(Math.max(opts.radiusM, 100), 50000)),
      offset: "25",
      page: String(page),
      extensions: "base",
      sortrule: "distance",
    }, opts.apiKey);
    pages++;
    if (res.fromCache) anyCache = true;
    else anyLive = true;
    if (page === 1) fetchedAt = res.fetchedAt;
    const pois = res.body.pois ?? [];
    rawTotal += pois.length;
    for (const p of pois) if (!seen.has(p.id)) seen.set(p.id, p);
    if (pois.length < 25) break;
    if (opts.pageDelayMs && opts.pageDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, opts.pageDelayMs));
    }
  }

  const list = [...seen.values()];
  // 状态与来源分开：status 描述"查到了什么"，source 描述"数据来自哪里"
  const status: PoiQueryStatus = list.length === 0 ? "empty" : anyCache && !anyLive ? "cached" : "success";
  const source: PoiQuerySource = anyLive ? "amap_webservice" : anyCache ? "amap_cache" : "amap_webservice";
  return { pois: list, pages, deduped: rawTotal - list.length, status, source, fromCache: anyCache && !anyLive, fetchedAt: fetchedAt.toISOString() };
}

/**
 * 周边分类检索的一页。供需要精细控制请求预算的补齐采集脚本逐页调用。
 * 与 aroundByCategory 共用缓存、日志与同样的排序口径（sortrule=distance）。
 */
export async function aroundSearchPage(opts: {
  location: string;
  radiusM: number;
  codes: string[];
  page: number;
}): Promise<{ pois: RawPoi[]; count: number; fromCache: boolean }> {
  const res = await callCached<BaseResp & { pois?: RawPoi[]; count?: string }>("/v3/place/around", {
    location: opts.location,
    types: opts.codes.join("|"),
    radius: String(Math.min(Math.max(opts.radiusM, 100), 50000)),
    offset: "25",
    page: String(opts.page),
    extensions: "base",
    sortrule: "distance",
  });
  return {
    pois: res.body.pois ?? [],
    count: Number(res.body.count ?? 0),
    fromCache: res.fromCache,
  };
}

/** 关键词检索（地点搜索/消歧），单页。 */
export async function searchText(keywords: string, city: string): Promise<RawPoi[]> {
  const res = await callCached<BaseResp & { pois?: RawPoi[] }>("/v3/place/text", {
    keywords,
    city,
    citylimit: "true",
    offset: "10",
    page: "1",
    extensions: "base",
  });
  return res.body.pois ?? [];
}

/**
 * 城市级分类检索（/v3/place/text）的一页。
 * 用于补充采集：周边检索适合以候选点为中心，城市级分类检索则能在有限请求内铺开到更多区县和格网。
 * 每页最多 25 条；调用方负责按页推进、限速与配额检查。
 */
export async function textSearchPage(opts: {
  city: string;
  codes: string[];
  page: number;
}): Promise<{ pois: RawPoi[]; count: number; fromCache: boolean }> {
  const res = await callCached<BaseResp & { pois?: RawPoi[]; count?: string }>("/v3/place/text", {
    types: opts.codes.join("|"),
    city: opts.city,
    citylimit: "true",
    offset: "25",
    page: String(opts.page),
    extensions: "base",
  });
  return {
    pois: res.body.pois ?? [],
    count: Number(res.body.count ?? 0),
    fromCache: res.fromCache,
  };
}

/** 驾车路径（可达性分析用），返回首条方案摘要。 */
export async function driving(origin: string, destination: string) {
  const res = await callCached<BaseResp & { route?: { paths?: Array<{ distance: string; duration: string }> } }>(
    "/v3/direction/driving",
    { origin, destination, strategy: "0", extensions: "base" },
  );
  const first = res.body.route?.paths?.[0];
  if (!first) return null;
  return { distanceM: Number(first.distance), durationS: Number(first.duration), fromCache: res.fromCache };
}

export function parseLocation(loc: string): { lng: number; lat: number } | null {
  const parts = loc.split(",").map(Number);
  const lng = parts[0];
  const lat = parts[1];
  if (lng === undefined || lat === undefined || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lng, lat };
}
