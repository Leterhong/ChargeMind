import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { scoreCandidate } from "@/services/scoring";

export const dynamic = "force-dynamic";

const simSchema = z.object({
  candidateId: z.string().min(1),
  // 反事实参数：假设移除部分竞品（按 poiId），或调整权重
  excludeCompetitorIds: z.array(z.string()).max(50).default([]),
  weights: z
    .object({ competition: z.number().min(0).max(1), nearestDistance: z.number().min(0).max(1) })
    .optional(),
});

/** 情景模拟：在真实 POI 数据上调整假设参数重算，结果与参数快照落库。 */
export async function POST(req: Request) {
  try {
    const body = simSchema.parse(await req.json());
    const candidate = await prisma.candidate.findUnique({ where: { id: body.candidateId } });
    if (!candidate) throw Errors.notFound("候选点");
    const all = await prisma.poi.findMany({ where: { category: "charging_station" } });
    const competitors = all.filter((p) => !body.excludeCompetitorIds.includes(p.id));
    const base = scoreCandidate(candidate, competitors);
    let total = base.total;
    const weights = body.weights ?? base.weights;
    if (body.weights) {
      const sum = body.weights.competition + body.weights.nearestDistance;
      if (sum <= 0) throw Errors.invalid("权重之和必须大于 0");
      total =
        Math.round(
          ((body.weights.competition * base.metrics.compScore +
            body.weights.nearestDistance * base.metrics.distScore) /
            sum) *
            10,
        ) / 10;
    }
    const sim = await prisma.simulation.create({
      data: {
        candidateId: body.candidateId,
        params: { excludeCompetitorIds: body.excludeCompetitorIds, weights },
        result: { total, metrics: base.metrics, caliber: base.caliber, caliberNote: base.caliberNote },
      },
    });
    return ok({ id: sim.id, candidateId: body.candidateId, total, metrics: base.metrics, weights, caliber: base.caliber }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "simulation");
  }
}

export async function GET() {
  try {
    const sims = await prisma.simulation.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { candidate: { select: { name: true } } },
    });
    return ok(
      sims.map((s) => ({
        id: s.id,
        candidateId: s.candidateId,
        candidateName: s.candidate.name,
        params: s.params,
        result: s.result,
        createdAt: s.createdAt.toISOString(),
      })),
    );
  } catch (e) {
    return handleApiError(e, "simulation.list");
  }
}