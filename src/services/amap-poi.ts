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

async function callCached<T extends BaseResp>(path: string, params: Record<string, string>): Promise<T> {
  const hash = paramHash(path, params);
  const cached = await prisma.poiQueryCache.findUnique({ where: { queryHash: hash } });
  if (cached && Date.now() - cached.fetchedAt.getTime() < CACHE_TTL_MS) {
    await logCall({ endpoint: path, params, status: "cache_hit" });
    return cached.payload as unknown as T;
  }

  const key = getServerEnv().AMAP_WEBSERVICE_KEY;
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
  await prisma.poiQueryCache.upsert({
    where: { queryHash: hash },
    update: { payload: body as object, fetchedAt: new Date() },
    create: { queryHash: hash, endpoint: path, params: params as object, payload: body as object },
  });
  return body;
}

/** 周边分类检索：分页拉取（上限 MAX_PAGES）+ 按 poiId 去重。 */
export async function aroundByCategory(opts: {
  location: string;
  radiusM: number;
  codes: string[];
}): Promise<{ pois: RawPoi[]; pages: number; deduped: number }> {
  const types = opts.codes.join("|");
  const seen = new Map<string, RawPoi>();
  let pages = 0;
  let rawTotal = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await callCached<BaseResp & { pois?: RawPoi[]; count?: string }>("/v3/place/around", {
      location: opts.location,
      types,
      radius: String(Math.min(Math.max(opts.radiusM, 100), 50000)),
      offset: "25",
      page: String(page),
      extensions: "base",
      sortrule: "distance",
    });
    pages++;
    const pois = body.pois ?? [];
    rawTotal += pois.length;
    for (const p of pois) if (!seen.has(p.id)) seen.set(p.id, p);
    if (pois.length < 25) break;
  }
  return { pois: [...seen.values()], pages, deduped: rawTotal - seen.size };
}

/** 关键词检索（地点搜索/消歧），单页。 */
export async function searchText(keywords: string, city: string): Promise<RawPoi[]> {
  const body = await callCached<BaseResp & { pois?: RawPoi[] }>("/v3/place/text", {
    keywords,
    city,
    citylimit: "true",
    offset: "10",
    page: "1",
    extensions: "base",
  });
  return body.pois ?? [];
}

/** 驾车路径（可达性分析用），返回首条方案摘要。 */
export async function driving(origin: string, destination: string) {
  const body = await callCached<BaseResp & { route?: { paths?: Array<{ distance: string; duration: string }> } }>(
    "/v3/direction/driving",
    { origin, destination, strategy: "0", extensions: "base" },
  );
  const first = body.route?.paths?.[0];
  if (!first) return null;
  return { distanceM: Number(first.distance), durationS: Number(first.duration) };
}

export function parseLocation(loc: string): { lng: number; lat: number } | null {
  const parts = loc.split(",").map(Number);
  const lng = parts[0];
  const lat = parts[1];
  if (lng === undefined || lat === undefined || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lng, lat };
}