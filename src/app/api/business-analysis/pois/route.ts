import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { ok, handleApiError } from "@/lib/errors";
import { listPoiPage } from "@/features/business-analysis/poi-query";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  source: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
});

/** Paginated POI table for 商圈分析. The city is always taken from the server-side city context. */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const cityKey = await getCurrentCityKey();
    const url = new URL(req.url);
    const parsed = querySchema.parse({
      q: url.searchParams.get("q") ?? undefined,
      category: url.searchParams.get("category") ?? undefined,
      source: url.searchParams.get("source") ?? undefined,
      page: url.searchParams.get("page") ?? undefined,
    });
    return ok(await listPoiPage({ cityKey, ...parsed }));
  } catch (e) {
    return handleApiError(e, "business-analysis-pois");
  }
}
