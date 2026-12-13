import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getInvestigationDetail, listRevisions } from "@/services/investigation";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    const url = new URL(req.url);
    const versionLimit = Math.min(50, Math.max(1, Number(url.searchParams.get("versionLimit") ?? 20) || 20));
    const revisionLimit = Math.min(50, Math.max(1, Number(url.searchParams.get("revisionLimit") ?? 20) || 20));
    const detail = await getInvestigationDetail(id, city, { versionLimit, revisionLimit });
    return ok(detail);
  } catch (e) {
    return handleApiError(e, "investigations.detail");
  }
}
