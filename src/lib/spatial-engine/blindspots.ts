/**
 * 充电服务盲区识别 + 潜力分级（V2.4）。
 *
 * 分级规则（可配置，见 BLINDSPOT_CONFIG）：
 * - 数据不足（insufficient）：城市数据完整度 < 阈值，或该格网没有任何需求类 POI 数据
 *   —— **不允许**因为"没采到 POI"就判成低潜力；
 * - 高/中/低潜力：在"可评估盲区"内按 demandProxy 分位切分（默认 66% / 33%）。
 */
import { PointIndex } from "./geo";
import { BLINDSPOT_CONFIG, buildMeta } from "./config";
import type { AnalysisMeta, BlindspotCell, BlindspotGrade, BlindspotResult, DensityCell, Facility, GridSpec } from "./types";

export interface BlindspotInput {
  grid: GridSpec;
  densityCells: DensityCell[];
  facilities: Facility[];
  radiusM: number;
  dataCompleteness: number;
  dataComplete: boolean;
  config?: Partial<{ minCompleteness: number; highPercentile: number; mediumPercentile: number }>;
}

export function analyzeBlindspots(input: BlindspotInput): BlindspotResult {
  const cfg = { ...BLINDSPOT_CONFIG, ...(input.config ?? {}) };
  const { grid, densityCells, facilities, radiusM } = input;
  const index = new PointIndex(facilities, Math.max(500, grid.cellM), (grid.bbox.minLat + grid.bbox.maxLat) / 2);
  // 搜索上限只需覆盖「半径外一点」即可判定盲区；过大搜索会退化成全城扫描（实测 5km×7772 格阻塞 11s）
  const maxSearch = Math.min(Math.max(radiusM * 2, 2000), 10000);

  type Raw = { cell: DensityCell; nearest: number | null };
  const raw: Raw[] = densityCells.map((cell) => {
    const hit = index.nearest(cell, maxSearch);
    return { cell, nearest: hit ? hit.distanceM : null };
  });

  const blind = raw.filter((r) => r.nearest === null || r.nearest > radiusM);
  const evaluable = blind.filter((r) => input.dataCompleteness >= cfg.minCompleteness && r.cell.demandProxy > 0);
  const proxies = evaluable.map((r) => r.cell.demandProxy).sort((a, b) => a - b);

  const percentile = (v: number): number => {
    if (proxies.length <= 1) return 0.5;
    const idx = proxies.findIndex((x) => x >= v);
    const pos = idx < 0 ? proxies.length - 1 : idx;
    return pos / (proxies.length - 1);
  };

  const summary: BlindspotResult["summary"] = { high: 0, medium: 0, low: 0, insufficient: 0, total: raw.length, blind: blind.length };
  const cellsOut: BlindspotCell[] = blind.map(({ cell, nearest }) => {
    const reasons: string[] = [];
    let grade: BlindspotGrade;
    if (input.dataCompleteness < cfg.minCompleteness) {
      grade = "insufficient";
      reasons.push(`城市数据完整度 ${(input.dataCompleteness * 100).toFixed(0)}% < ${(cfg.minCompleteness * 100).toFixed(0)}%，不足以判断潜力`);
    } else if (cell.demandProxy <= 0) {
      grade = "insufficient";
      reasons.push("该格网没有需求类 POI 数据（可能是采集缺口），不能判定为低潜力");
    } else {
      const p = percentile(cell.demandProxy);
      if (p >= cfg.highPercentile) {
        grade = "high";
        reasons.push(`需求代理处于可评估盲区前 ${((1 - p) * 100).toFixed(0)}%（分位 ${(p * 100).toFixed(0)}%）`);
      } else if (p >= cfg.mediumPercentile) {
        grade = "medium";
        reasons.push(`需求代理处于可评估盲区中段（分位 ${(p * 100).toFixed(0)}%）`);
      } else {
        grade = "low";
        reasons.push(`需求代理处于可评估盲区后段（分位 ${(p * 100).toFixed(0)}%）`);
      }
    }
    reasons.push(nearest === null ? `半径 ${radiusM}m 内无任何充电站（搜索上限 ${maxSearch}m）` : `最近充电站 ${Math.round(nearest)}m > 服务半径 ${radiusM}m`);
    summary[grade] += 1;
    return { ...cell, nearestFacilityM: nearest === null ? null : Math.round(nearest), grade, reasons };
  });

  const order: Record<BlindspotGrade, number> = { high: 0, medium: 1, low: 2, insufficient: 3 };
  const blindspots = cellsOut.sort((a, b) => order[a.grade] - order[b.grade] || b.demandProxy - a.demandProxy).slice(0, 100);

  const meta: AnalysisMeta = buildMeta({
    dataCompleteness: input.dataCompleteness,
    dataComplete: input.dataComplete,
    caliber:
      `服务半径 ${radiusM}m；盲区=格网中心到最近充电站距离 > ${radiusM}m（或搜索 ${maxSearch}m 内无站）；` +
      `潜力分级基于 demandProxy 分位（高≥${(cfg.highPercentile * 100).toFixed(0)}%、中≥${(cfg.mediumPercentile * 100).toFixed(0)}%），` +
      `完整度 <${(cfg.minCompleteness * 100).toFixed(0)}% 或格网无需求数据 → 标"数据不足"`,
    limitations: [
      "盲区只是空间邻近性缺口，不代表当地一定缺充电服务（可能有关闭/未采集站点）",
      "潜力分级依赖 POI 密度代理，不是真实需求；高潜力 ≠ 一定可盈利",
      "格网越小越精细，但采样噪声也越大；建议结合 500m 与 1km 两种粒度交叉查看",
      "结果逐格汇总，边界处（城市外）不参与分析",
    ],
  });

  return {
    radiusM,
    grid: { rows: grid.rows, cols: grid.cols, cellM: grid.cellM, scopeSource: grid.scopeSource },
    summary,
    blindspots,
    config: { minCompleteness: cfg.minCompleteness, highPercentile: cfg.highPercentile, mediumPercentile: cfg.mediumPercentile },
    meta,
  };
}
