import { getJson } from "@/lib/http-client";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * 高德行政区划接口封装（`/v3/config/district`）。
 *
 * 实测事实（2026-12-12，容器内真实调用）：
 * - 请求参数叫 `subdistrict`，**响应里的子级字段叫 `districts`**（两者不同名，易错）；
 * - `keywords=中国&subdistrict=3` 一次返回 省 34 / 地级市 416 / 区县 3615，约 472 KB，耗时约 54 s；
 * - `extensions=all` 只返回**被请求层级本身**的 polyline，子级边界为空 → 区县边界必须逐个 adcode 请求；
 * - 边界格式：`lng,lat;lng,lat|...`（多段用 `|` 分隔），坐标系 GCJ02；
 * - 省级边界体积可达 0.5 MB（广东省 518,792 字符）。
 *
 * 因此本模块只为「按 adcode 精确取数」服务，全量导入由离线脚本调用一次。
 */

const BASE = "https://restapi.amap.com";
const DISTRICT_PATH = "/v3/config/district";

/** 实测：全量三级响应约 472 KB、54 s；留足余量 */
const FULL_TIMEOUT_MS = 120_000;
const FULL_MAX_BYTES = 24_000_000;
const BOUNDARY_TIMEOUT_MS = 45_000;
const BOUNDARY_MAX_BYTES = 8_000_000;

export type DistrictLevel = "country" | "province" | "city" | "district" | "street";

export interface DistrictNode {
  adcode: string;
  name: string;
  center?: string;
  level: DistrictLevel | string;
  citycode?: string | string[];
  polyline?: string;
  districts?: DistrictNode[];
}

export interface DistrictResponse {
  status: string;
  info: string;
  infocode: string;
  count?: string;
  districts?: DistrictNode[];
}

export class AmapDistrictError extends Error {
  constructor(
    message: string,
    readonly infocode: string,
    readonly info: string,
  ) {
    super(message);
    this.name = "AmapDistrictError";
  }
}

/** 已实测的错误码（不臆造未验证的码义，其余一律透传原始 info/infocode） */
const VERIFIED_INFOCODE: Record<string, string> = {
  "10000": "OK",
  "10001": "INVALID_USER_KEY",
};

function describeFailure(info: string, infocode: string): string {
  const verified = VERIFIED_INFOCODE[infocode];
  if (infocode === "10001") return "高德 Key 无效或无行政区划接口权限（INVALID_USER_KEY）";
  if (verified && verified !== "OK") return `高德返回：${verified}`;
  return `高德返回错误：${info || "未知"}（infocode=${infocode}）`;
}

async function callDistrict(params: Record<string, string>, opts: { timeoutMs: number; maxBytes: number }): Promise<DistrictResponse> {
  const key = getServerEnv().AMAP_WEBSERVICE_KEY;
  if (!key) throw new AmapDistrictError("未配置高德 Web 服务 Key，无法获取行政区划数据", "NOT_CONFIGURED", "NOT_CONFIGURED");

  const qs = new URLSearchParams({ ...params, key, output: "json" }).toString();
  const res = await getJson<DistrictResponse>(`${BASE}${DISTRICT_PATH}?${qs}`, {
    timeoutMs: opts.timeoutMs,
    maxBytes: opts.maxBytes,
  });
  const body = res.body;
  if (body.status !== "1") {
    throw new AmapDistrictError(describeFailure(body.info, body.infocode), body.infocode, body.info);
  }
  return body;
}

/**
 * 拉取行政区划树。
 * @param keywords 名称或 adcode（实测：`杭州`→330100、`440000`→广东省 均可用）
 * @param subdistrict 0 不含下级 / 1 一级 / 2 两级 / 3 三级
 * @param extensions "base"（无边界）| "all"（带本层级 polyline）
 */
export async function fetchDistricts(opts: {
  keywords: string;
  subdistrict?: 0 | 1 | 2 | 3;
  extensions?: "base" | "all";
}): Promise<DistrictNode[]> {
  const body = await callDistrict(
    {
      keywords: opts.keywords,
      subdistrict: String(opts.subdistrict ?? 0),
      extensions: opts.extensions ?? "base",
    },
    { timeoutMs: FULL_TIMEOUT_MS, maxBytes: FULL_MAX_BYTES },
  );
  return body.districts ?? [];
}

/** 全国三级全量树（省级 34 / 地级 416 / 区县 3615，实测）。 */
export async function fetchNationalTree(): Promise<DistrictNode> {
  const top = await fetchDistricts({ keywords: "中国", subdistrict: 3, extensions: "base" });
  const country = top[0];
  if (!country) throw new AmapDistrictError("行政区划返回为空", "EMPTY", "EMPTY");
  return country;
}

/** 单个行政区的真实边界（GCJ02 polyline）。 */
export async function fetchBoundary(adcode: string): Promise<{
  adcode: string;
  level: string;
  polyline: string;
  pointCount: number;
  byteSize: number;
} | null> {
  const top = await callDistrict(
    { keywords: adcode, subdistrict: "0", extensions: "all" },
    { timeoutMs: BOUNDARY_TIMEOUT_MS, maxBytes: BOUNDARY_MAX_BYTES },
  );
  const node = top.districts?.[0];
  if (!node?.polyline) {
    logger.warn("region_boundary_missing", { adcode, level: node?.level ?? null });
    return null;
  }
  const pointCount = node.polyline.split("|").reduce((sum, seg) => sum + (seg ? seg.split(";").length : 0), 0);
  return {
    adcode: node.adcode,
    level: node.level,
    polyline: node.polyline,
    pointCount,
    byteSize: node.polyline.length,
  };
}
