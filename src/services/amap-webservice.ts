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

export interface AmapRegeo {
  formatted_address?: string;
  addressComponent?: {
    adcode?: string;
    district?: string;
    city?: string;
    province?: string;
    township?: string;
  };
}

export interface AmapTip {
  id?: string;
  name?: string;
  district?: string;
  adcode?: string;
  location?: string;
  address?: string | string[];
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

/** 输入提示：地址搜索自动补全。 */
export async function inputTips(keywords: string, city: string): Promise<AmapTip[]> {
  const body = await call<AmapBaseResp & { tips?: AmapTip[] }>("/v3/assistant/inputtips", {
    keywords,
    city,
    citylimit: "true",
    datatype: "all",
  });
  return body.tips ?? [];
}

/** 逆地理编码：坐标系 GCJ02。单个地址查询。 */
export async function reverseGeocode(location: string): Promise<AmapRegeo | null> {
  const body = await call<AmapBaseResp & { regeocode?: AmapRegeo }>("/v3/geocode/regeo", {
    location,
    extensions: "base",
  });
  return body.regeocode ?? null;
}

/**
 * 批量逆地理编码：高德 batch=true，最多 20 个坐标/次。
 * 返回顺序与输入 coordinates 一致；生产数据补全脚本使用。
 */
export async function reverseGeocodeBatch(locations: string[]): Promise<AmapRegeo[]> {
  const out: AmapRegeo[] = [];
  for (let i = 0; i < locations.length; i += 20) {
    const chunk = locations.slice(i, i + 20);
    const body = await call<AmapBaseResp & { regeocodes?: AmapRegeo[] }>("/v3/geocode/regeo", {
      location: chunk.join("|"),
      batch: "true",
      extensions: "base",
    });
    out.push(...(body.regeocodes ?? []));
  }
  return out;
}

export async function drivingRoute(origin: string, destination: string) {
  const body = await call<
    AmapBaseResp & { route?: { paths?: Array<{ distance: string; duration: string }> } }
  >("/v3/direction/driving", { origin, destination, strategy: "0", extensions: "base" });
  return body.route?.paths ?? [];
}

export type AmapRouteMode = "driving" | "walking" | "bicycling" | "transit";

export interface AmapRouteResult {
  mode: AmapRouteMode;
  distanceM: number;
  durationS: number;
  path: Array<[number, number]>;
}

interface AmapDirectionStep {
  polyline?: string;
}

interface AmapDirectionPath {
  distance?: string | number;
  duration?: string | number;
  steps?: AmapDirectionStep[];
}

interface AmapDirectionResponse extends AmapBaseResp {
  route?: { paths?: AmapDirectionPath[] };
}

interface AmapBicyclingResponse {
  errcode?: number | string;
  errmsg?: string;
  data?: { paths?: AmapDirectionPath[] };
}

interface AmapTransitSegment {
  walking?: { steps?: AmapDirectionStep[] };
  bus?: { buslines?: Array<{ polyline?: string }> };
}

interface AmapTransitResponse extends AmapBaseResp {
  route?: { transits?: Array<{ distance?: string | number; duration?: string | number; segments?: AmapTransitSegment[] }> };
}

function pathFromPolylines(polylines: Array<string | undefined>): Array<[number, number]> {
  const path: Array<[number, number]> = [];
  for (const polyline of polylines) {
    if (!polyline) continue;
    for (const point of polyline.split(";")) {
      const [lngRaw, latRaw] = point.split(",");
      const lng = Number(lngRaw);
      const lat = Number(latRaw);
      if (Number.isFinite(lng) && Number.isFinite(lat)) path.push([lng, lat]);
    }
  }
  return path;
}

function pathFromDirection(response: AmapDirectionResponse): AmapRouteResult | null {
  const first = response.route?.paths?.[0];
  if (!first) return null;
  const path = pathFromPolylines((first.steps ?? []).map((step) => step.polyline));
  return {
    mode: "driving",
    distanceM: Number(first.distance) || 0,
    durationS: Number(first.duration) || 0,
    path,
  };
}

/** 路线规划：驾车/步行/骑行/公交；全部走服务端高德 Web 服务，返回真实路网坐标。 */
export async function routePlan(
  mode: AmapRouteMode,
  origin: string,
  destination: string,
  cityName?: string,
): Promise<AmapRouteResult | null> {
  if (mode === "driving" || mode === "walking") {
    const body = await call<AmapDirectionResponse>(
      mode === "driving" ? "/v3/direction/driving" : "/v3/direction/walking",
      mode === "driving"
        ? { origin, destination, strategy: "0", extensions: "base" }
        : { origin, destination },
    );
    const result = pathFromDirection(body);
    return result ? { ...result, mode } : null;
  }

  if (mode === "bicycling") {
    const key = getServerEnv().AMAP_WEBSERVICE_KEY;
    if (!key) throw Errors.notConfigured("高德 Web 服务 Key（AMAP_WEBSERVICE_KEY）");
    const url = new URL("/v4/direction/bicycling", BASE);
    for (const [k, v] of Object.entries({ key, origin, destination })) url.searchParams.set(k, v);
    const res = await getJson<AmapBicyclingResponse>(url, { timeoutMs: 15000, attempts: 2 });
    if (res.status !== 200) throw Errors.upstream("高德 Web 服务", { httpStatus: res.status });
    if (String(res.body.errcode ?? "0") !== "0") {
      logger.warn("amap_webservice_error", { infocode: String(res.body.errcode ?? ""), info: res.body.errmsg ?? "" });
      throw Errors.upstream("高德 Web 服务", { infocode: res.body.errcode, info: res.body.errmsg });
    }
    const first = res.body.data?.paths?.[0];
    if (!first) return null;
    return {
      mode,
      distanceM: Number(first.distance) || 0,
      durationS: Number(first.duration) || 0,
      path: pathFromPolylines((first.steps ?? []).map((step) => step.polyline)),
    };
  }

  if (!cityName) throw Errors.invalid("公交路线需要当前城市名称");
  const body = await call<AmapTransitResponse>("/v3/direction/transit/integrated", {
    origin,
    destination,
    city: cityName,
    cityd: cityName,
    strategy: "0",
    nightflag: "0",
  });
  const plan = body.route?.transits?.[0];
  if (!plan) return null;
  const segments = plan.segments ?? [];
  const path = pathFromPolylines([
    ...segments.flatMap((segment) => (segment.walking?.steps ?? []).map((step) => step.polyline)),
    ...segments.flatMap((segment) => (segment.bus?.buslines ?? []).map((line) => line.polyline)),
  ]);
  return {
    mode,
    distanceM: Number(plan.distance) || 0,
    durationS: Number(plan.duration) || 0,
    path,
  };
}
