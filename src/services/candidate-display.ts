import { haversineM } from "@/services/scoring";

export interface DisplayCandidateRow {
  name: string;
  lng: number;
  lat: number;
  createdAt: Date | string;
}

/**
 * 候选展示去重：
 * - 15m 内视为同一点位（与候选创建/批量的防重口径一致），保留 createdAt 最新的一条；
 * - 不物理删除历史候选；
 * - 同名但坐标不同的候选追加短坐标后缀，避免列表/矩阵/图表出现无法区分的同名点。
 */
export function dedupeCandidatesForDisplay<T extends DisplayCandidateRow>(
  rows: T[],
): { items: Array<T & { displayName: string }>; duplicateCount: number } {
  const time = (row: T) => {
    const t = new Date(row.createdAt).getTime();
    return Number.isFinite(t) ? t : 0;
  };
  const newestFirst = [...rows].sort((a, b) => time(b) - time(a));
  const kept: T[] = [];
  for (const row of newestFirst) {
    if (kept.some((existing) => haversineM(existing.lng, existing.lat, row.lng, row.lat) <= 15)) continue;
    kept.push(row);
  }
  kept.sort((a, b) => time(a) - time(b));

  const nameCounts = new Map<string, number>();
  for (const row of kept) nameCounts.set(row.name, (nameCounts.get(row.name) ?? 0) + 1);
  const items = kept.map((row) => ({
    ...row,
    displayName: (nameCounts.get(row.name) ?? 0) > 1
      ? `${row.name}（${row.lng.toFixed(4)}, ${row.lat.toFixed(4)}）`
      : row.name,
  }));
  return { items, duplicateCount: rows.length - kept.length };
}
