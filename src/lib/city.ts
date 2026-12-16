import { prisma } from "@/lib/prisma";
import { AppError } from "@/lib/errors";

/**
 * 城市归属解析（V2.3：adcode 为唯一权威标识）。
 *
 * 三条硬规则：
 * 1. **不再静默回落深圳**：解析不出城市时返回 null / 抛错，调用方必须显式处理
 *    （V2.2 的 `isValidCityKey → DEFAULT_CITY_KEY` 会把别处数据当成深圳数据，正是验收要防的行为）；
 * 2. 旧值兼容：历史 Cookie / 历史数据里的 `shenzhen|chengdu|hangzhou` 归一为市级 adcode；
 * 3. 归属只能来自「行政区划码」或「阈值内的城市中心」，不做"最近城市"无限兜底。
 */

/** 默认城市（仅用于首屏无 Cookie 时的初始值，非"兜底所有城市"） */
export const DEFAULT_CITY_ADCODE = "440300";

/** 旧业务键 → 市级 adcode（迁移与 Cookie 兼容） */
export const LEGACY_CITY_KEYS: Record<string, string> = {
  shenzhen: "440300",
  chengdu: "510100",
  hangzhou: "330100",
};

/** 坐标归属阈值：超过该距离视为"不属于任何已知城市"，不再硬归最近城市 */
const CITY_SNAP_MAX_M = 120_000;

/**
 * 直辖市：在高德数据里是 `level=province`（110000/120000/310000/500000），
 * 其下级是「北京城区 / 重庆城区 / 重庆郊县」这类拆分单元（level=city）。
 * 业务上直辖市**本身**就是分析城市，其下级必须归并上去，否则：
 * - 用户选"北京"会被判定为非法城市；
 * - 北京坐标会被算到最近的河北城市（廊坊）上。
 */
export const MUNICIPALITY_ADCODES = ["110000", "120000", "310000", "500000"] as const;
const MUNICIPALITY_SET = new Set<string>(MUNICIPALITY_ADCODES);

/**
 * 数据受限地区（港澳台）adcode 前缀：71 台湾 / 81 香港 / 82 澳门。
 * 上游只把三个省级单位标成 partial，其下级（台湾 20 市、399 区县）仍是 full，
 * 因此必须在**前缀层**继承受限状态，否则「台中市」会被当成普通可选城市参与分析。
 */
export const LIMITED_ADCODE_PREFIXES = ["71", "81", "82"] as const;

export function isLimitedAdcode(adcode: string | null | undefined): boolean {
  if (!adcode) return false;
  return LIMITED_ADCODE_PREFIXES.some((p) => adcode.startsWith(p));
}

export interface CityInfo {
  adcode: string;
  name: string;
  shortName: string;
  level: string;
  center: [number, number] | null;
  /** 地图默认缩放（按层级） */
  zoom: number;
  provinceAdcode: string | null;
  provinceName: string | null;
  dataConfidence: string;
  unsupportedReason: string | null;
}

const LEVEL_ZOOM: Record<string, number> = { country: 4, province: 7, city: 11, district: 13, street: 14 };

/** 把入参归一为市级 adcode：接受 adcode / 旧业务键 */
export function normalizeCityKey(input: string | null | undefined): string | null {
  if (!input) return null;
  const raw = input.trim();
  if (!raw) return null;
  const legacy = LEGACY_CITY_KEYS[raw.toLowerCase()];
  if (legacy) return legacy;
  if (/^\d{6}$/.test(raw)) return raw;
  return null;
}

/** 格式合法性（不做存在性校验；存在性必须走 `resolveCity`） */
export function isValidCityKey(key: string | null | undefined): key is string {
  return normalizeCityKey(key) !== null;
}

/** 统一的城市过滤条件（Prisma where 片段） */
export function cityFilter(cityKey: string): { cityKey: string } {
  return { cityKey };
}

function haversineM(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const R = 6371008.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function toCityInfo(row: CityRow, provinceName: string | null): CityInfo {
  return {
    adcode: row.adcode,
    name: row.name,
    shortName: row.shortName ?? row.name,
    level: row.level,
    center: row.centerLng !== null && row.centerLat !== null ? [row.centerLng, row.centerLat] : null,
    zoom: LEVEL_ZOOM[row.level] ?? 11,
    provinceAdcode: row.parentAdcode,
    provinceName,
    dataConfidence: row.dataConfidence,
    unsupportedReason: row.unsupportedReason,
  };
}

const CITY_SELECT = {
  adcode: true,
  name: true,
  shortName: true,
  level: true,
  centerLng: true,
  centerLat: true,
  parentAdcode: true,
  dataConfidence: true,
  unsupportedReason: true,
} as const;

type CityRow = {
  adcode: string;
  name: string;
  shortName: string | null;
  level: string;
  centerLng: number | null;
  centerLat: number | null;
  parentAdcode: string | null;
  dataConfidence: string;
  unsupportedReason: string | null;
};

/**
 * 解析城市：接受市级 adcode（也可传旧业务键）。
 * 区县级 adcode 会向上归到所属地级市（全国选址的分析单位是"市"）。
 */
export async function resolveCity(input: string | null | undefined): Promise<CityInfo | null> {
  const adcode = normalizeCityKey(input);
  if (!adcode) return null;

  const found = await prisma.administrativeRegion.findUnique({ where: { adcode }, select: CITY_SELECT });
  if (!found) return null;

  const parentOf = async (code: string) =>
    prisma.administrativeRegion.findUnique({ where: { adcode: code }, select: CITY_SELECT });

  // 统一上溯规则（逐级判断，避免"先归并再上溯"的顺序漏洞）：
  //   a) 父级是直辖市 → 归并到直辖市本身（110100 北京城区、500100 重庆城区、110101 东城区）
  //   b) 已是地级市 → 停
  //   c) 已到省级/国家或无父级 → 停（绝不上溯到 country，否则直辖市会被判成"国家"）
  //   d) 其余（区县/街道）→ 上溯一级
  let row: CityRow = found;
  let guard = 0;
  while (guard < 6) {
    if (row.parentAdcode && MUNICIPALITY_SET.has(row.parentAdcode)) {
      const parent = await parentOf(row.parentAdcode);
      if (parent) {
        row = parent;
        guard += 1;
        continue;
      }
    }
    if (row.level === "city" || row.level === "province" || row.level === "country" || !row.parentAdcode) break;
    const parent = await parentOf(row.parentAdcode);
    if (!parent) break;
    row = parent;
    guard += 1;
  }

  // 合格城市：普通地级市，或直辖市本身；港澳台（province 且非直辖市）一律不视为可选城市
  const isCity = row.level === "city";
  const isMunicipality = MUNICIPALITY_SET.has(row.adcode);
  if (!isCity && !isMunicipality) return null;

  const provinceAdcode: string | null = row.parentAdcode;
  const provinceName = provinceAdcode
    ? ((await prisma.administrativeRegion.findUnique({ where: { adcode: provinceAdcode }, select: { name: true } }))?.name ?? null)
    : null;

  const info = toCityInfo(row, provinceName);
  // 受限地区状态必须从省级前缀继承下来（台湾 20 市 / 港澳区县的 dataConfidence 上游仍是 full）
  if (isLimitedAdcode(row.adcode) || (row.parentAdcode ? isLimitedAdcode(row.parentAdcode) : false)) {
    return {
      ...info,
      dataConfidence: "partial",
      unsupportedReason: info.unsupportedReason ?? "港澳台地区数据受限：仅可浏览行政区划与边界，不能作为分析城市",
    };
  }
  return info;
}

/** 解析城市，失败即抛错（禁止调用方拿 undefined 继续跑） */
export async function requireCity(input: string | null | undefined): Promise<CityInfo> {
  const city = await resolveCity(input);
  if (!city) {
    throw new AppError(
      "CITY_NOT_CONFIGURED",
      `未知城市或该行政区划未启用：${input ?? "(空)"}。若为首次部署，请先配置 AMAP_WEBSERVICE_KEY 并重启（自动导入全国行政区划），或执行 npm run db:seed:regions。`,
      409,
    );
  }
  return city;
}

/** 由行政区划码推导「所属地级市」——区县码自动上溯，不依赖前缀硬编码。 */
export async function cityFromAdcode(adcode: string | null | undefined): Promise<string | null> {
  const normalized = normalizeCityKey(adcode);
  if (!normalized) return null;
  const city = await resolveCity(normalized);
  return city?.adcode ?? null;
}

let centerCache: { at: number; rows: Array<{ adcode: string; lng: number; lat: number }> } | null = null;
const CENTER_CACHE_MS = 60_000;

async function cityCenters() {
  if (centerCache && Date.now() - centerCache.at < CENTER_CACHE_MS) return centerCache.rows;
  const rows = await prisma.administrativeRegion.findMany({
    where: {
      enabled: true,
      centerLng: { not: null },
      centerLat: { not: null },
      OR: [{ level: "city" }, { adcode: { in: [...MUNICIPALITY_ADCODES] } }],
    },
    select: { adcode: true, level: true, parentAdcode: true, centerLng: true, centerLat: true },
  });
  const mapped = rows
    // 剔除直辖市拆分单元，避免"北京城区"和"北京市"两个中心竞争
    .filter((r) => !(r.level === "city" && r.parentAdcode && MUNICIPALITY_SET.has(r.parentAdcode)))
    // 剔除港澳台：避免海上/境外坐标被吸附成受限城市，进而绕过"不可分析"的限制
    .filter((r) => !isLimitedAdcode(r.adcode) && !(r.parentAdcode && isLimitedAdcode(r.parentAdcode)))
    .map((r) => ({ adcode: r.adcode, lng: r.centerLng as number, lat: r.centerLat as number }));
  centerCache = { at: Date.now(), rows: mapped };
  return mapped;
}

/**
 * 由坐标推导所属城市：**仅在阈值内**归属，超出则返回 null。
 * 用于地图选点（无 adcode 场景）；调用方拿到 null 必须提示"无法确定所属城市"，
 * 不许退回默认城市（否则会出现"用深圳数据算别的城市"）。
 */
export async function cityFromCoords(lng: number, lat: number): Promise<string | null> {
  const centers = await cityCenters();
  let best: { adcode: string; d: number } | null = null;
  for (const c of centers) {
    const d = haversineM(lng, lat, c.lng, c.lat);
    if (!best || d < best.d) best = { adcode: c.adcode, d };
  }
  if (!best || best.d > CITY_SNAP_MAX_M) return null;
  return best.adcode;
}

/** 城市数据到位情况（第 5 步接入 CityDataset，此处保留实时计数作为交叉校验） */
export interface CityStatus {
  cityKey: string;
  cityName: string;
  adcode: string;
  centerVerified: boolean;
  hasData: boolean;
  poiCount: number;
  chargingStationCount: number;
  candidateCount: number;
  scoredCandidateCount: number;
  reportCount: number;
  /** 缺失项（面向用户的中文说明） */
  missing: string[];
}

export function describeMissing(input: {
  poiCount: number;
  chargingStationCount: number;
  candidateCount: number;
  scoredCandidateCount: number;
}): string[] {
  const missing: string[] = [];
  if (input.poiCount === 0) missing.push("尚无任何 POI 数据（需先做周边采集）");
  if (input.chargingStationCount === 0) missing.push("尚无该城市充电站 POI：覆盖/盲区/竞争分析不可计算");
  if (input.candidateCount === 0) missing.push("尚无候选点：需在地图工作台选点创建");
  if (input.candidateCount > 0 && input.scoredCandidateCount === 0) missing.push("候选点尚未评分：无法给出选址结论");
  return missing;
}

/** 清空城市中心缓存（区划导入后调用） */
export function invalidateCityCenterCache() {
  centerCache = null;
}
