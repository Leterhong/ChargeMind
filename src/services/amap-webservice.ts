import { getServerEnv } from "@/lib/env";
import { Errors } from "@/lib/errors";
import { OutboundError, getJson } from "@/lib/http-client";
import { logger } from "@/lib/logger";

/**
 * 高德 Web 服务 API（服务端专用）。
 * Key 仅存服务端环境变量；未配置时返回明确错误，不静默兜底。
 * 注意：必须使用「Web服务」类型 Key（JSAPI 类型会返回 10009）。
 *
 * 网络说明：容器/云主机若无 IPv6 出口，Node 20+ 的 Happy Eyeballs 会先试 AAAA
 * 并长时间不回退，表现为 `fetch failed / ETIMEDOUT`。本模块统一走 http-client，
 * 只解析 A 记录并钉住 IPv4，从源头规避该问题。
 */
const BASE = "https://restapi.amap.com";

export interface AmapPoi {
  id: string;
  name: string;
  type: string;
  location: string; // "lng,lat" GCJ02
  adcode?: string;
  address?: string | string[];
  distance?: string;
  typecode?: string;
}

interface AmapBaseResp {
  status: string;
  info: string;
  infocode: string;
}

async function call<T extends AmapBaseResp>(path: string, params: Record<string, string>): Promise<T> {
  const key = getServerEnv().AMAP_WEBSERVICE_KEY;
  if (!key) throw Errors.notConfigured("高德 Web 服务 Key（AMAP_WEBSERVICE_KEY）");
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries({ ...params, key })) url.searchParams.set(k, v);
  let res: { status: number; body: T };
  try {
    res = await getJson<T>(url, { timeoutMs: 15000, attempts: 2 });
  } catch (err) {
    const code = err instanceof OutboundError ? err.code : "UNKNOWN";
    logger.error("amap_fetch_failed", { path, code });
    throw Errors.upstream("高德 Web 服务", { networkCode: code });
  }
  if (res.status !== 200) throw Errors.upstream("高德 Web 服务", { httpStatus: res.status });
  const body = res.body;
  if (body.status !== "1") {
    logger.warn("amap_webservice_error", { infocode: body.infocode, info: body.info });
    throw Errors.upstream("高德 Web 服务", { infocode: body.infocode, info: body.info });
  }
  return body;
}

export async function searchPoi(keywords: string, city: string, pageSize = 10): Promise<AmapPoi[]> {
  const body = await call<AmapBaseResp & { pois?: AmapPoi[] }>("/v3/place/text", {
    keywords,
    city,
    offset: String(Math.min(pageSize, 25)),
    page: "1",
    extensions: "base",
  });
  return body.pois ?? [];
}

export async function searchAround(location: string, types: string, radiusM: number): Promise<AmapPoi[]> {
  const body = await call<AmapBaseResp & { pois?: AmapPoi[] }>("/v3/place/around", {
    location,
    types,
    radius: String(Math.min(radiusM, 50000)),
    offset: "25",
    page: "1",
    extensions: "base",
  });
  return body.pois ?? [];
}

/** 分页版周边检索：按页拉取，直到取完或达到上限 */
export async function searchAroundPaged(
  location: string,
  types: string,
  radiusM: number,
  maxPages = 3,
): Promise<AmapPoi[]> {
  const out: AmapPoi[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const body = await call<AmapBaseResp & { pois?: AmapPoi[] }>("/v3/place/around", {
      location,
      types,
      radius: String(Math.min(radiusM, 50000)),
      offset: "25",
      page: String(page),
      extensions: "base",
    });
    const pois = body.pois ?? [];
    out.push(...pois);
    if (pois.length < 25) break;
  }
  return out;
}

export async function geocode(address: string, city?: string) {
  const body = await call<AmapBaseResp & { geocodes?: Array<{ location: string; adcode: string; formatted_address: string }> }>(
    "/v3/geocode/geo",
    city ? { address, city } : { address },
  );
  return body.geocodes ?? [];
}

export async function drivingRoute(origin: string, destination: string) {
  const body = await call<
    AmapBaseResp & { route?: { paths?: Array<{ distance: string; duration: string }> } }
  >("/v3/direction/driving", { origin, destination, strategy: "0", extensions: "base" });
  return body.route?.paths ?? [];
}
