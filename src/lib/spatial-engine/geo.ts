/**
 * 空间基础计算（V2.4）：坐标系、校验、距离、点面关系、空间索引。
 *
 * 硬约束：
 * - 库内与高德数据均为 **GCJ02**；WGS84/BD09 只作为显式输入，转换后方可参与计算；
 * - 距离一律使用球面大圆距离（haversine），**禁止**把经纬度差值当米；
 * - 非法/缺失坐标必须显式拒绝（抛错或返回 null），不做静默兜底。
 */
import type { BBox, CoordinateSystem, LngLat } from "./types";

const EARTH_R_M = 6371008.8;
const A = 6378245.0;
const EE = 0.00669342162296594323;
const X_PI = (Math.PI * 3000) / 180;

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** 合法性校验：数值有限且在经纬度值域内（不判断是否在中国境内） */
export function isValidLngLat(p: Partial<LngLat> | null | undefined): p is LngLat {
  if (!p) return false;
  return isFiniteNumber(p.lng) && isFiniteNumber(p.lat) && p.lng >= -180 && p.lng <= 180 && p.lat >= -90 && p.lat <= 90;
}

export function assertValidLngLat(p: Partial<LngLat> | null | undefined, label = "坐标"): LngLat {
  if (!isValidLngLat(p)) throw new Error(`${label}非法：需要有限数值且 lng∈[-180,180]、lat∈[-90,90]`);
  return { lng: p.lng, lat: p.lat };
}

export function isValidCoordinateSystem(v: unknown): v is CoordinateSystem {
  return v === "GCJ02" || v === "WGS84" || v === "BD09";
}

/** 粗略判断是否在中国大陆 bbox 内（用于选择是否做偏移转换；不用于业务归属） */
export function isInChina(p: LngLat): boolean {
  return p.lng >= 73.66 && p.lng <= 135.05 && p.lat >= 3.86 && p.lat <= 53.55;
}

function outOfChina(lng: number, lat: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLng(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}

/** WGS84（GPS）→ GCJ02（高德/腾讯） */
export function wgs84ToGcj02(p: LngLat): LngLat {
  assertValidLngLat(p);
  if (outOfChina(p.lng, p.lat)) return { ...p };
  const dLat0 = transformLat(p.lng - 105.0, p.lat - 35.0);
  const dLng0 = transformLng(p.lng - 105.0, p.lat - 35.0);
  const radLat = (p.lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const dLat = (dLat0 * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * Math.PI);
  const dLng = (dLng0 * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { lng: p.lng + dLng, lat: p.lat + dLat };
}

/** GCJ02 → WGS84（迭代反解，误差 < 1 m） */
export function gcj02ToWgs84(p: LngLat): LngLat {
  assertValidLngLat(p);
  if (outOfChina(p.lng, p.lat)) return { ...p };
  let wgs: LngLat = { ...p };
  for (let i = 0; i < 3; i += 1) {
    const conv = wgs84ToGcj02(wgs);
    wgs = { lng: wgs.lng + (p.lng - conv.lng), lat: wgs.lat + (p.lat - conv.lat) };
  }
  return wgs;
}

/** GCJ02 → BD09（百度） */
export function gcj02ToBd09(p: LngLat): LngLat {
  assertValidLngLat(p);
  const x = p.lng;
  const y = p.lat;
  const z = Math.sqrt(x * x + y * y) + 0.00002 * Math.sin(y * X_PI);
  const theta = Math.atan2(y, x) + 0.000003 * Math.cos(x * X_PI);
  return { lng: z * Math.cos(theta) + 0.0065, lat: z * Math.sin(theta) + 0.006 };
}

/** BD09 → GCJ02 */
export function bd09ToGcj02(p: LngLat): LngLat {
  assertValidLngLat(p);
  const x = p.lng - 0.0065;
  const y = p.lat - 0.006;
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * X_PI);
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * X_PI);
  return { lng: z * Math.cos(theta), lat: z * Math.sin(theta) };
}

/** 任意坐标系 → GCJ02（引擎内部统一口径） */
export function toGcj02(p: LngLat, from: CoordinateSystem): LngLat {
  if (from === "GCJ02") return assertValidLngLat(p);
  if (from === "WGS84") return wgs84ToGcj02(p);
  return bd09ToGcj02(p);
}

/** 球面大圆距离（米） */
export function haversineM(a: LngLat, b: LngLat): number {
  assertValidLngLat(a);
  assertValidLngLat(b);
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * EARTH_R_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 1 米在给定纬度上对应的经度/纬度差 */
export function metersToDegrees(meters: number, atLat: number): { dLat: number; dLng: number } {
  const dLat = meters / 111320;
  const dLng = meters / (111320 * Math.max(0.05, Math.cos((atLat * Math.PI) / 180)));
  return { dLat, dLng };
}

export function bboxOf(points: LngLat[]): BBox | null {
  const valid = points.filter((p) => isValidLngLat(p));
  if (valid.length === 0) return null;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const p of valid) {
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
  }
  return { minLng, minLat, maxLng, maxLat };
}

export function bboxAreaKm2(b: BBox): number {
  const midLat = (b.minLat + b.maxLat) / 2;
  const wM = haversineM({ lng: b.minLng, lat: midLat }, { lng: b.maxLng, lat: midLat });
  const hM = haversineM({ lng: midLat, lat: b.minLat }, { lng: midLat, lat: b.maxLat });
  return (wM * hM) / 1e6;
}

/** 高德 boundary 串（lng,lat;…|…）→ 多环坐标（GCJ02） */
export function parseAmapPolyline(polyline: string): Array<Array<[number, number]>> {
  const rings: Array<Array<[number, number]>> = [];
  for (const seg of polyline.split("|")) {
    const pts: Array<[number, number]> = [];
    for (const pt of seg.split(";")) {
      const [lngRaw, latRaw] = pt.split(",");
      const lng = Number(lngRaw);
      const lat = Number(latRaw);
      if (Number.isFinite(lng) && Number.isFinite(lat)) pts.push([lng, lat]);
    }
    if (pts.length >= 3) rings.push(pts);
  }
  return rings;
}

/** 射线法：点是否在单个环内（边界数据无孔洞；多段视为多个外环） */
export function pointInRing(point: LngLat, ring: Array<[number, number]>): boolean {
  if (!isValidLngLat(point) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersects = yi > point.lat !== yj > point.lat && point.lng < ((xj - xi) * (point.lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** 点是否落在行政区边界内（任意一个环命中即算，适配岛屿） */
export function pointInBoundary(point: LngLat, rings: Array<Array<[number, number]>>): boolean {
  return rings.some((ring) => pointInRing(point, ring));
}

/**
 * 均匀网格空间索引（球面距离仍然精确，索引只用来缩小候选集）。
 * 复杂度：构建 O(n)，查询 O(局部桶内点数)，避免 O(格网×设施) 全量扫描。
 */
export class PointIndex<T extends LngLat> {
  private buckets = new Map<string, Array<{ item: T; lng: number; lat: number }>>();
  private readonly dLat: number;
  private readonly dLng: number;
  private readonly bucketM: number;

  constructor(points: T[], bucketM = 500, refLat = 30) {
    this.bucketM = Math.max(50, bucketM);
    this.dLat = this.bucketM / 111320;
    this.dLng = this.bucketM / (111320 * Math.max(0.05, Math.cos((refLat * Math.PI) / 180)));
    for (const p of points) {
      if (!isValidLngLat(p)) continue;
      const key = this.key(p.lng, p.lat);
      const arr = this.buckets.get(key);
      if (arr) arr.push({ item: p, lng: p.lng, lat: p.lat });
      else this.buckets.set(key, [{ item: p, lng: p.lng, lat: p.lat }]);
    }
  }

  get size(): number {
    let n = 0;
    for (const arr of this.buckets.values()) n += arr.length;
    return n;
  }

  private key(lng: number, lat: number): string {
    return `${Math.floor(lng / this.dLng)}:${Math.floor(lat / this.dLat)}`;
  }

  private bucketRange(center: LngLat, radiusM: number): { x0: number; x1: number; y0: number; y1: number } {
    const dLat = radiusM / 111320;
    const dLng = radiusM / (111320 * Math.max(0.05, Math.cos((center.lat * Math.PI) / 180)));
    return {
      x0: Math.floor((center.lng - dLng) / this.dLng),
      x1: Math.floor((center.lng + dLng) / this.dLng),
      y0: Math.floor((center.lat - dLat) / this.dLat),
      y1: Math.floor((center.lat + dLat) / this.dLat),
    };
  }

  /** 半径内所有点（精确球面距离过滤），按距离升序 */
  withinRadius(center: LngLat, radiusM: number): Array<{ item: T; distanceM: number }> {
    assertValidLngLat(center);
    if (!(radiusM > 0)) return [];
    const { x0, x1, y0, y1 } = this.bucketRange(center, radiusM);
    const out: Array<{ item: T; distanceM: number }> = [];
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        const arr = this.buckets.get(`${x}:${y}`);
        if (!arr) continue;
        for (const p of arr) {
          const d = haversineM(center, { lng: p.lng, lat: p.lat });
          if (d <= radiusM) out.push({ item: p.item, distanceM: d });
        }
      }
    }
    out.sort((a, b) => a.distanceM - b.distanceM);
    return out;
  }

  /** 最近点（限制最大搜索半径，避免为空白区域无限扩大搜索） */
  nearest(center: LngLat, maxRadiusM = 5000): { item: T; distanceM: number } | null {
    const hits = this.withinRadius(center, maxRadiusM);
    return hits[0] ?? null;
  }
}
