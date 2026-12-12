import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { competitionDistance, accessibility } from "@/services/spatial-analysis";
import { requireAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  candidateId: z.string().min(1),
  anchorIds: z.array(z.string()).max(5).default([]),
});

/** 竞争距离 + 道路可达性（可达性需 Web 服务 Key；失败逐锚点如实标注）。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = schema.parse(await req.json());
    const competition = await competitionDistance(body.candidateId);
    const access = body.anchorIds.length > 0 ? await accessibility(body.candidateId, body.anchorIds) : null;
    return ok({ competition, accessibility: access });
  } catch (e) {
    return handleApiError(e, "spatial.competition");
  }
}