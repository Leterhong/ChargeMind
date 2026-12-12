import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { scoreCandidate } from "@/services/scoring";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";

export const dynamic = "force-dynamic";

const postSchema = z.object({ candidateId: z.string().min(1) });

/** 对候选执行评分：竞品仅取**候选所在城市**的 charging_station POI（V2.2 隔离）。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const { candidateId } = postSchema.parse(await req.json());
    const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
    if (!candidate) throw Errors.notFound("候选点");
    const competitors = await prisma.poi.findMany({
      where: { category: "charging_station", cityKey: candidate.cityKey },
    });
    const result = scoreCandidate(candidate, competitors);
    const score = await prisma.score.create({
      data: {
        candidateId,
        caliber: result.caliber,
        weights: result.weights,
        metrics: { ...result.metrics, note: result.caliberNote },
        total: result.total,
      },
    });
    return ok({ id: score.id, candidateId, ...result, createdAt: score.createdAt.toISOString() }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "scores.create");
  }
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const cityKey = await getCurrentCityKey();
    const candidateId = new URL(req.url).searchParams.get("candidateId");
    const scores = await prisma.score.findMany({
      where: { candidate: { cityKey }, ...(candidateId ? { candidateId } : {}) },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { candidate: { select: { name: true } } },
    });
    return ok(
      scores.map((s) => ({
        id: s.id,
        candidateId: s.candidateId,
        candidateName: s.candidate.name,
        caliber: s.caliber,
        weights: s.weights,
        metrics: s.metrics,
        total: s.total,
        createdAt: s.createdAt.toISOString(),
      })),
    );
  } catch (e) {
    return handleApiError(e, "scores.list");
  }
}