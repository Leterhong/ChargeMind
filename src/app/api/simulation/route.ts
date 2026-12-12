import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { runSingleCandidateScenario } from "@/services/scenario";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 单候选反事实模拟（six_dim_v2）。
 * 在真实指标快照上按"假设移除竞品 / 调整六维权重"重算，假设项逐条标注。
 */
const simSchema = z.object({
  candidateId: z.string().min(1),
  excludeCompetitorIds: z.array(z.string()).max(100).default([]),
  weights: z.record(z.string(), z.number().min(0).max(100)).optional(),
});

export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = simSchema.parse(await req.json());
    const cityKey = await getCurrentCityKey();
    const result = await runSingleCandidateScenario({
      candidateId: body.candidateId,
      cityKey,
      excludeCompetitorIds: body.excludeCompetitorIds,
      weights: body.weights,
    });
    return ok(result, { status: 201 });
  } catch (e) {
    return handleApiError(e, "simulation");
  }
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const cityKey = await getCurrentCityKey();
    const sims = await prisma.simulation.findMany({
      where: { candidate: { cityKey } },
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

export async function DELETE(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const id = url.searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    await prisma.simulation.delete({ where: { id } });
    return ok({ id, deleted: true });
  } catch (e) {
    return handleApiError(e, "simulation.delete");
  }
}
