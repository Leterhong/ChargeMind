/**
 * 地址级“客流代理”工具。
 *
 * 这不是实际客流数据：仅把库内真实 POI 按类别权重求和，作为周边驻留需求的代理。
 * 同一份权重也用于 V2.4 空间需求代理（spatial-engine-service），避免同一概念出现两套口径。
 */

export const DEMAND_PROXY_WEIGHTS: Record<string, number> = {
  residential: 1.0,
  office: 1.0,
  mall: 0.9,
  transit_hub: 0.95,
  consumption: 0.6,
  education: 0.6,
  sports: 0.5,
  parking: 0.45,
  gas_station: 0.35,
};

export const DEMAND_PROXY_RADIUS_M = 1000;

export interface DemandProxyPoint {
  id: string;
  name: string;
  category: string;
  lng: number;
  lat: number;
  address?: string | null;
}

export interface DemandProxySummary {
  weightedCount: number;
  counts: Record<string, number>;
}

export interface DemandProxyNearby {
  point: DemandProxyPoint;
  distanceM: number;
}

export interface DemandProxyHeatCell {
  centerLng: number;
  centerLat: number;
  cellM: number;
  weightedCount: number;
  index: number;
}

const EARTH_RADIUS_M = 6371008.8;

export function proxyDistanceM(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function isDemandProxyCategory(category: string): boolean {
  return Object.prototype.hasOwnProperty.call(DEMAND_PROXY_WEIGHTS, category);
}

/** 指定半径内的加权需求 POI 数量与分类计数。 */
export function summarizeDemandProxy(
  center: { lng: number; lat: number },
  points: DemandProxyPoint[],
  radiusM = DEMAND_PROXY_RADIUS_M,
): DemandProxySummary {
  let weightedCount = 0;
  const counts: Record<string, number> = {};
  for (const point of points) {
    const weight = DEMAND_PROXY_WEIGHTS[point.category];
    if (weight === undefined) continue;
    if (proxyDistanceM(center, point) > radiusM) continue;
    weightedCount += weight;
    counts[point.category] = (counts[point.category] ?? 0) + 1;
  }
  return { weightedCount, counts };
}

/** 半径内最近的需求 POI 地址；按名称+坐标去重，避免重复地址占满列表。 */
export function nearestDemandPoints(
  center: { lng: number; lat: number },
  points: DemandProxyPoint[],
  withinM = 2000,
  limit = 6,
): DemandProxyNearby[] {
  const seen = new Set<string>();
  const rows: DemandProxyNearby[] = [];
  const candidates: DemandProxyNearby[] = [];
  for (const point of points) {
    if (!isDemandProxyCategory(point.category)) continue;
    const d = proxyDistanceM(center, point);
    if (d > withinM) continue;
    candidates.push({ point, distanceM: d });
  }
  candidates.sort((a, b) => a.distanceM - b.distanceM);
  for (const row of candidates) {
    const key = `${row.point.name}|${row.point.lng.toFixed(5)}|${row.point.lat.toFixed(5)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
    if (rows.length >= limit) break;
  }
  return rows;
}

/** 把相对值按当前集合的最大值归一为 0~100。 */
export function proxyRelativeIndex(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((value / max) * 100)));
}

/**
 * 地址周边的代理热力格网。
 * - 以地址所在格网为中心，向四周扩展 extentCells 个 500m 格；
 * - 每个格网按归属的需求 POI 权重求和，按本次格网最大值归一为 0~100；
 * - 只返回有需求的格网，空白格不代表“无需求”，而是库内无该类 POI。
 */
export function demandProxyHeatCells(
  center: { lng: number; lat: number },
  points: DemandProxyPoint[],
  opts: { cellM?: number; extentCells?: number } = {},
): DemandProxyHeatCell[] {
  const cellM = opts.cellM ?? 500;
  const extent = opts.extentCells ?? 3;
  if (!Number.isFinite(center.lng) || !Number.isFinite(center.lat) || !Number.isFinite(cellM) || cellM <= 0) return [];

  const mPerDegLat = 111320;
  const latStep = cellM / mPerDegLat;
  const lngStep = cellM / (mPerDegLat * Math.cos((center.lat * Math.PI) / 180));
  if (!Number.isFinite(latStep) || !Number.isFinite(lngStep) || lngStep === 0) return [];

  const buckets = new Map<string, number>();
  for (const point of points) {
    const weight = DEMAND_PROXY_WEIGHTS[point.category];
    if (weight === undefined) continue;
    const col = Math.round((point.lng - center.lng) / lngStep);
    const row = Math.round((point.lat - center.lat) / latStep);
    if (Math.abs(col) > extent || Math.abs(row) > extent) continue;
    const key = `${row}:${col}`;
    buckets.set(key, (buckets.get(key) ?? 0) + weight);
  }

  let max = 0;
  for (const value of buckets.values()) if (value > max) max = value;

  const cells: DemandProxyHeatCell[] = [];
  for (const [key, weightedCount] of buckets) {
    const [rowRaw, colRaw] = key.split(":");
    const row = Number(rowRaw);
    const col = Number(colRaw);
    if (!Number.isFinite(row) || !Number.isFinite(col)) continue;
    cells.push({
      centerLng: center.lng + col * lngStep,
      centerLat: center.lat + row * latStep,
      cellM,
      weightedCount,
      index: proxyRelativeIndex(weightedCount, max),
    });
  }
  return cells.sort((a, b) => b.weightedCount - a.weightedCount);
}
