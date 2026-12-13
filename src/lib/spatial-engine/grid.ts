/** 网格生成：按城市 bbox（优先真实边界，缺失时按中心估算）切分方形格网。 */
import { haversineM, metersToDegrees } from "./geo";
import { DEFAULT_MAX_CELLS } from "./config";
import type { BBox, GridCell, GridSpec } from "./types";

export interface BuildGridInput {
  bbox: BBox;
  cellM: number;
  maxCells?: number;
  scopeSource: GridSpec["scopeSource"];
}

/**
 * 生成格网。
 * - 行/列数超过 maxCells 时**自动放大 cellM**（并在结果中返回实际 cell），避免一次分析打爆浏览器/服务端；
 * - 格网中心按 bbox 均分，面积按 cellM² 计（方形格网，米制）。
 */
export function buildGrid(input: BuildGridInput): GridSpec {
  const { bbox, scopeSource } = input;
  const maxCells = input.maxCells ?? DEFAULT_MAX_CELLS;
  const midLat = (bbox.minLat + bbox.maxLat) / 2;
  const widthM = haversineM({ lng: bbox.minLng, lat: midLat }, { lng: bbox.maxLng, lat: midLat });
  const heightM = haversineM({ lng: midLat, lat: bbox.minLat }, { lng: midLat, lat: bbox.maxLat });

  let cellM = Math.max(50, Math.round(input.cellM));
  let rows = Math.max(1, Math.ceil(heightM / cellM));
  let cols = Math.max(1, Math.ceil(widthM / cellM));
  while (rows * cols > maxCells) {
    cellM = Math.round(cellM * 1.25);
    rows = Math.max(1, Math.ceil(heightM / cellM));
    cols = Math.max(1, Math.ceil(widthM / cellM));
  }

  const { dLat, dLng } = metersToDegrees(cellM, midLat);
  const cells: GridCell[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      cells.push({
        row,
        col,
        lng: bbox.minLng + (col + 0.5) * dLng,
        lat: bbox.minLat + (row + 0.5) * dLat,
        cellM,
        areaM2: cellM * cellM,
      });
    }
  }

  return { rows, cols, cellM, bbox, scopeSource, cells };
}

/** 由中心点与跨度生成 bbox（无边界数据时的显式估算，结果里必须标注 scopeSource=estimated） */
export function bboxFromCenter(center: { lng: number; lat: number }, spanM: number): BBox {
  const { dLat, dLng } = metersToDegrees(spanM / 2, center.lat);
  return {
    minLng: center.lng - dLng,
    maxLng: center.lng + dLng,
    minLat: center.lat - dLat,
    maxLat: center.lat + dLat,
  };
}

/** 点落在哪个格网（用于把 POI 聚合到格网，O(1) 定位） */
export function cellIndexAt(grid: GridSpec, lng: number, lat: number): { row: number; col: number } | null {
  const midLat = (grid.bbox.minLat + grid.bbox.maxLat) / 2;
  const { dLat, dLng } = metersToDegrees(grid.cellM, midLat);
  const col = Math.floor((lng - grid.bbox.minLng) / dLng);
  const row = Math.floor((lat - grid.bbox.minLat) / dLat);
  if (row < 0 || row >= grid.rows || col < 0 || col >= grid.cols) return null;
  return { row, col };
}
