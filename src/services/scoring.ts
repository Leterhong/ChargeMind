/**
 * 选址评分服务（阶段1沿用阶段0演示口径 caliber=demo_v0，明确标注未经业务验证）。
 * 输入全部来自数据库中的真实 POI；公式与权重随 Score 记录快照保存。
 */
export const DEMO_WEIGHTS = { competition: 0.6, nearestDistance: 0.4 } as const;

export function haversineM(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const R = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export interface CompetitorPoint {
  id: string;
  name: string;
  lng: number;
  lat: number;
}

export function scoreCandidate(
  candidate: { lng: number; lat: number },
  competitors: CompetitorPoint[],
) {
  const dists = competitors.map((c) => ({
    id: c.id,
    name: c.name,
    distanceM: Math.round(haversineM(candidate.lng, candidate.lat, c.lng, c.lat)),
  }));
  const within500 = dists.filter((d) => d.distanceM <= 500).length;
  const nearest = dists.length ? Math.min(...dists.map((d) => d.distanceM)) : null;
  const compScore = Math.max(0, 100 - within500 * 20);
  const distScore = nearest === null ? 100 : Math.min(100, nearest / 10);
  const total =
    Math.round((DEMO_WEIGHTS.competition * compScore + DEMO_WEIGHTS.nearestDistance * distScore) * 10) / 10;
  return {
    caliber: "demo_v0",
    caliberNote: "阶段0演示公式，未经业务验证；竞品样本仅5站，非全量竞争",
    weights: DEMO_WEIGHTS,
    metrics: { within500, nearestM: nearest, compScore, distScore: Math.round(distScore * 10) / 10, distances: dists },
    total,
  };
}