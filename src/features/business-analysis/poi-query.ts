import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const POI_PAGE_SIZE = 20;

export interface PoiDetailRow {
  id: string;
  name: string;
  category: string;
  adcode: string | null;
  address?: string | null;
  source: string;
}

export interface PoiPageData {
  items: PoiDetailRow[];
  total: number;
  totalAll: number;
  page: number;
  totalPages: number;
  pageSize: number;
}

export interface PoiQueryParams {
  cityKey: string;
  q?: string;
  category?: string;
  source?: string;
  page?: number;
}

const POI_SELECT = { id: true, name: true, category: true, adcode: true, address: true, source: true } as const;

function poiWhere({ cityKey, q, category, source }: Omit<PoiQueryParams, "page">): Prisma.PoiWhereInput {
  const where: Prisma.PoiWhereInput = { cityKey };
  if (category && category !== "all") where.category = category;
  if (source && source !== "all") where.source = source;
  const kw = (q ?? "").trim();
  if (kw) {
    where.OR = [
      { name: { contains: kw, mode: "insensitive" } },
      { address: { contains: kw, mode: "insensitive" } },
      { adcode: { contains: kw } },
    ];
  }
  return where;
}

/** Server-side page of POIs. Only the visible 20 rows ever cross the RSC boundary. */
export async function listPoiPage(params: PoiQueryParams): Promise<PoiPageData> {
  const where = poiWhere(params);
  const hasFilter = Boolean((params.q ?? "").trim()) || (params.category && params.category !== "all") || (params.source && params.source !== "all");
  const [totalAll, filteredTotal] = await Promise.all([
    prisma.poi.count({ where: { cityKey: params.cityKey } }),
    hasFilter ? prisma.poi.count({ where }) : Promise.resolve<number | null>(null),
  ]);
  const total = filteredTotal ?? totalAll;
  const totalPages = Math.max(1, Math.ceil(total / POI_PAGE_SIZE));
  const requestedPage = Number.isFinite(params.page) ? Math.floor(params.page as number) : 1;
  const page = Math.min(totalPages, Math.max(1, requestedPage));
  const items = await prisma.poi.findMany({
    where,
    select: POI_SELECT,
    orderBy: [{ category: "asc" }, { id: "asc" }],
    skip: (page - 1) * POI_PAGE_SIZE,
    take: POI_PAGE_SIZE,
  });
  return { items, total, totalAll, page, totalPages, pageSize: POI_PAGE_SIZE };
}

/** Small GROUP BY results for chart slices and the table's filter options. */
export async function getPoiFacets(cityKey: string): Promise<{ categoryCounts: Record<string, number>; sources: string[] }> {
  const [categoryGroups, sourceGroups] = await Promise.all([
    prisma.poi.groupBy({ by: ["category"], where: { cityKey }, _count: { _all: true } }),
    prisma.poi.groupBy({ by: ["source"], where: { cityKey }, _count: { _all: true } }),
  ]);
  return {
    categoryCounts: Object.fromEntries(categoryGroups.map((row) => [row.category, row._count._all])),
    sources: sourceGroups.map((row) => row.source).sort(),
  };
}
