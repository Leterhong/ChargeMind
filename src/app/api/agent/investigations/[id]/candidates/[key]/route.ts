import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCandidateHistory } from "@/services/candidate-lifecycle";
import { assertInvestigationAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string; key: string }> }) {
  try {
    await requireAdmin(req);
    const { id, key } = await ctx.params;
    const city = await getCurrentCityKey();
    await assertInvestigationAccess(req, id, city);
    return ok(await getCandidateHistory(id, city, key));
  } catch (e) {
    return handleApiError(e, "candidates.history");
  }
}
