import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { resolveCity } from "@/lib/city";
import { getDataset, listAllCityDatasets, refreshDataset } from "@/services/city-dataset";

export const dynamic = "force-dynamic";

/**
 * 城市数据集。
 * - GET /api/city/datasets                  → 全国概览（所有可选城市 + 各自数据集现状）
 * - GET /api/city/datasets?cityAdcode=xxx   → 单城市数据集（不存在则即时统计返回）
 * - POST /api/city/datasets                 → 重算某城市数据集统计并落库（body: { cityAdcode }）
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const cityAdcode = url.searchParams.get("cityAdcode");

    if (!cityAdcode) {
      const rows = await listAllCityDatasets();
      const totals = rows.reduce(
        (acc, r) => {
          acc.byStatus[r.status] = (acc.byStatus[r.status] ?? 0) + 1;
          acc.totalPoi += r.recordCount;
          return acc;
        },
        { totalPoi: 0, byStatus: {} as Record<string, number> },
      );
      return ok({ items: rows, totals: { ...totals, totalCities: rows.length } });
    }

    if (!/^\d{6}$/.test(cityAdcode)) throw Errors.invalid("cityAdcode 需为 6 位");
    const city = await resolveCity(cityAdcode);
    if (!city) throw Errors.notFound(`城市 ${cityAdcode}`);
    const existing = await getDataset(city.adcode);
    const data = existing ?? (await refreshDataset(city.adcode));
    return ok({ dataset: { ...data, cityName: city.name, provinceName: city.provinceName } });
  } catch (e) {
    return handleApiError(e, "city.datasets");
  }
}

const refreshSchema = z.object({ cityAdcode: z.string().regex(/^\d{6}$/) });

export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = refreshSchema.parse(await req.json());
    const city = await resolveCity(body.cityAdcode);
    if (!city) throw Errors.notFound(`城市 ${body.cityAdcode}`);
    const data = await refreshDataset(city.adcode);
    return ok({ dataset: { ...data, cityName: city.name, provinceName: city.provinceName } });
  } catch (e) {
    return handleApiError(e, "city.datasets.refresh");
  }
}
