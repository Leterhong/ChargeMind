import { CITIES, CITY_MAP, type CityDef } from "@/config/cities";

/**
 * 城市归属解析（V2.2 城市隔离的唯一入口）。
 *
 * 规则：
 * - 新数据入库必须能解析出 cityKey，否则拒绝写入（避免产生无法归属的脏数据）；
 * - 历史数据由 `0003_v22_city_scope` 迁移回填；
 * - 查询一律通过 `cityFilter()` 生成过滤条件，禁止各路由自行拼 where。
 */

export const DEFAULT_CITY_KEY = "shenzhen";

/** adcode 前缀 → 城市（市级码前 4 位） */
const ADCODE_PREFIX: Array<{ prefix: string; cityKey: string }> = [
  { prefix: "4403", cityKey: "shenzhen" },
  { prefix: "5101", cityKey: "chengdu" },
  { prefix: "3301", cityKey: "hangzhou" },
];

export function isValidCityKey(key: string | null | undefined): key is string {
  return Boolean(key && CITY_MAP.has(key));
}

export function cityByKey(key: string | null | undefined): CityDef | null {
  return key ? (CITY_MAP.get(key) ?? null) : null;
}

export function requireCity(key: string | null | undefined): CityDef {
  const city = cityByKey(key);
  if (!city) throw new Error(`未知城市：${key ?? "(空)"}`);
  return city;
}

/** 由 adcode 推导城市；不属于已注册城市时返回 null（调用方须拒绝入库）。 */
export function cityFromAdcode(adcode: string | null | undefined): string | null {
  if (!adcode) return null;
  const hit = ADCODE_PREFIX.find((p) => adcode.startsWith(p.prefix));
  return hit?.cityKey ?? null;
}

/**
 * 由坐标推导最近城市中心（近似欧氏距离，量级 100km 内判别足够）。
 * 仅用于「没有 adcode 但有坐标」的兜底场景（如地图选点）。
 */
export function cityFromCoords(lng: number, lat: number): string {
  let best: { key: string; d: number } | null = null;
  for (const c of CITIES) {
    const d = (c.center[0] - lng) ** 2 + (c.center[1] - lat) ** 2;
    if (!best || d < best.d) best = { key: c.key, d };
  }
  return best?.key ?? DEFAULT_CITY_KEY;
}

/** 统一的城市过滤条件（Prisma where 片段） */
export function cityFilter(cityKey: string): { cityKey: string } {
  return { cityKey };
}

/** 城市数据到位情况（用于"该城市尚未建立数据"的空态） */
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

export { CITIES, CITY_MAP };
export type { CityDef };
