import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { listRevisions } from "@/services/investigation";
import { assertInvestigationAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    await assertInvestigationAccess(req, id, city);
    const url = new URL(req.url);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") ?? 20) || 20));
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
    return ok(await listRevisions(id, city, limit, offset));
  } catch (e) {
    return handleApiError(e, "investigations.revisions");
  }
}
