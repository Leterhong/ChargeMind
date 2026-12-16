import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { runSingleCandidateScenario } from "@/services/scenario";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { isAdminSession, ownerScope, requireOwnerKey } from "@/lib/access-control";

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
    const session = await requireAdmin(req);
    const body = simSchema.parse(await req.json());
    const cityKey = await getCurrentCityKey();
    const result = await runSingleCandidateScenario({
      candidateId: body.candidateId,
      cityKey,
      excludeCompetitorIds: body.excludeCompetitorIds,
      weights: body.weights,
      ownerKey: await requireOwnerKey(req),
    });
    return ok(result, { status: 201 });
  } catch (e) {
    return handleApiError(e, "simulation");
  }
}

export async function GET(req: Request) {
  try {
    const session = await requireAdmin(req);
    const cityKey = await getCurrentCityKey();
    const ownerKey = await requireOwnerKey(req);
    const sims = await prisma.simulation.findMany({
      where: { candidate: { cityKey }, ...ownerScope(session, ownerKey) },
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
    const session = await requireAdmin(req);
    const url = new URL(req.url);
    const id = url.searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    const ownerKey = await requireOwnerKey(req);
    const result = await prisma.simulation.deleteMany({ where: { id, ...ownerScope(session, ownerKey) } });
    if (result.count === 0) {
      const exists = await prisma.simulation.findUnique({ where: { id }, select: { id: true } });
      if (exists) throw Errors.forbidden("无权删除该模拟记录");
      throw Errors.notFound("模拟记录");
    }
    return ok({ id, deleted: true });
  } catch (e) {
    return handleApiError(e, "simulation.delete");
  }
}
