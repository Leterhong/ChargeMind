import { getServerEnv } from "@/lib/env";
import { Errors } from "@/lib/errors";
import { logger } from "@/lib/logger";

/**
 * 高德 Web 服务 API（服务端专用）。
 * Key 仅存服务端环境变量；未配置时返回明确错误，不静默兜底。
 * 注意：必须使用「Web服务」类型 Key（JSAPI 类型会返回 10009）。
 */
const BASE = "https://restapi.amap.com";

export interface AmapPoi {
  id: string;
  name: string;
  type: string;
  location: string; // "lng,lat" GCJ02
  adcode?: string;
  address?: string | string[];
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
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Errors.upstream("高德 Web 服务", { httpStatus: res.status });
  const body = (await res.json()) as T;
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