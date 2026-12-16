import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCandidateComparison } from "@/services/candidate-lifecycle";
import { assertInvestigationAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const city = await getCurrentCityKey();
    await assertInvestigationAccess(req, id, city);
    const url = new URL(req.url);
    return ok(await getCandidateComparison(id, city, url.searchParams.get("fromTaskId") ?? undefined, url.searchParams.get("toTaskId") ?? undefined));
  } catch (e) {
    return handleApiError(e, "candidates.compare");
  }
}
