/**
 * 多半径服务覆盖分析（V2.4）。
 *
 * 关键口径（与任务书一致）：
 * - 覆盖 = 格网中心到**最近设施**的球面距离 ≤ 半径；多设施覆盖是**并集**，不是圆面积相加；
 * - 重叠 = 该格网同时落在 ≥2 个设施的同半径覆盖内（格网采样近似重叠面积）；
 * - 未覆盖 = 半径内没有任何设施；
 * - 面积一律用「格网数 × 单格面积」估算，并在 meta 中声明是采样近似。
 */
import { PointIndex } from "./geo";
import { buildMeta } from "./config";
import type { AnalysisMeta, CoverageResult, Facility, GridSpec, RadiusCoverage } from "./types";

export interface CoverageInput {
  grid: GridSpec;
  facilities: Facility[];
  radii: number[];
  dataCompleteness: number;
  dataComplete: boolean;
}

export function analyzeCoverage(input: CoverageInput): CoverageResult {
  const { grid, facilities, radii } = input;
  const midLat = (grid.bbox.minLat + grid.bbox.maxLat) / 2;
  const index = new PointIndex(facilities, Math.max(250, grid.cellM), midLat);
  const maxR = Math.max(...radii);

  const acc = new Map<number, { covered: number; overlap: number }>();
  for (const r of radii) acc.set(r, { covered: 0, overlap: 0 });

  // 每个设施"主导覆盖"的格网数（离它最近的格网），用于识别哪些站真正在服务面上
  const dominantCells = new Map<string, number>();

  for (const cell of grid.cells) {
    const hits = index.withinRadius(cell, maxR);
    const nearest = hits[0] ?? null;
    if (nearest?.item.id) {
      dominantCells.set(nearest.item.id, (dominantCells.get(nearest.item.id) ?? 0) + 1);
    }
    for (const r of radii) {
      const count = hits.filter((h) => h.distanceM <= r).length;
      const slot = acc.get(r)!;
      if (count >= 1) slot.covered += 1;
      if (count >= 2) slot.overlap += 1;
    }
  }

  const totalCells = grid.cells.length;
  const perRadius: RadiusCoverage[] = radii.map((r) => {
    const slot = acc.get(r)!;
    const area = grid.cells[0]?.areaM2 ?? grid.cellM * grid.cellM;
    return {
      radiusM: r,
      totalCells,
      coveredCells: slot.covered,
      uncoveredCells: totalCells - slot.covered,
      overlapCells: slot.overlap,
      coverageRatio: totalCells ? slot.covered / totalCells : 0,
      overlapRatio: totalCells ? slot.overlap / totalCells : 0,
      coveredAreaM2: slot.covered * area,
      overlapAreaM2: slot.overlap * area,
      facilityCoverage: [...dominantCells.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 50)
        .map(([id, cells]) => ({
          id,
          name: facilities.find((f) => f.id === id)?.name ?? null,
          cells,
        })),
    };
  });

  const meta: AnalysisMeta = buildMeta({
    dataCompleteness: input.dataCompleteness,
    dataComplete: input.dataComplete,
    caliber:
      `格网 ${grid.cellM}m（${grid.scopeSource === "boundary" ? "城市真实边界 bbox" : "按中心估算范围"}）；` +
      `覆盖=格网中心到最近充电站球面距离 ≤ 半径；多设施覆盖按并集统计，重叠=同时被 ≥2 站覆盖的格网；` +
      `面积=格网数×${grid.cellM}×${grid.cellM}㎡（采样估算）`,
    limitations: [
      "覆盖面积是格网采样近似，不等于多个服务圆面积的并集真值；cell 越小越接近",
      "仅代表空间邻近，不代表用户真实可达（步行/驾车/排队/枪数均未建模）",
      "设施清单来自库内已采集数据，未覆盖格网也可能实际已有站（覆盖为下限）",
      "facilityCoverage 为『主导覆盖格网数』（该站是最近站），不是该站覆盖圈内的全部格网",
    ],
  });

  return { grid: { rows: grid.rows, cols: grid.cols, cellM: grid.cellM, scopeSource: grid.scopeSource }, radii: perRadius, facilityCount: facilities.length, meta };
}
