import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { ok, handleApiError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import {
  DEMAND_PROXY_RADIUS_M,
  DEMAND_PROXY_WEIGHTS,
  demandProxyHeatCells,
  nearestDemandPoints,
  proxyRelativeIndex,
  summarizeDemandProxy,
} from "@/lib/demand-proxy";

export const dynamic = "force-dynamic";

const schema = z.object({
  lng: z.coerce.number().min(-180).max(180),
  lat: z.coerce.number().min(-90).max(90),
});

/**
 * 客流代理（POI 需求指数）按地址在服务端全量计算。
 * 这样智能选址首屏无需下发全部数万条 POI；选中候选/搜索定位后再按点取结果。
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const q = schema.parse(Object.fromEntries(url.searchParams));
    const cityKey = await getCurrentCityKey();
    const points = await prisma.poi.findMany({
      where: { cityKey, category: { in: Object.keys(DEMAND_PROXY_WEIGHTS) } },
      orderBy: { id: "asc" },
      select: { id: true, name: true, category: true, lng: true, lat: true, address: true },
    });
    const center = { lng: q.lng, lat: q.lat };
    const currentSummary = summarizeDemandProxy(center, points, DEMAND_PROXY_RADIUS_M);
    const neighbors = nearestDemandPoints(center, points, 2000, 6).map((row) => ({
      point: row.point,
      distanceM: row.distanceM,
      summary: summarizeDemandProxy(row.point, points, DEMAND_PROXY_RADIUS_M),
    }));
    const maxWeighted = [currentSummary.weightedCount, ...neighbors.map((n) => n.summary.weightedCount)].reduce(
      (max, value) => Math.max(max, value),
      0,
    );
    const proxy = {
      current: { summary: currentSummary, index: proxyRelativeIndex(currentSummary.weightedCount, maxWeighted) },
      neighbors: neighbors.map((n) => ({
        ...n,
        index: proxyRelativeIndex(n.summary.weightedCount, maxWeighted),
      })),
    };
    return ok({ proxy, heat: demandProxyHeatCells(center, points), poiTotal: points.length });
  } catch (e) {
    return handleApiError(e, "site-selection.demand-proxy");
  }
}
