import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { computeInvestmentModel } from "@/services/investment-model";
import { requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  candidateId: z.string().min(1).max(120),
  title: z.string().min(1).max(120).optional(),
  /** 投资假设；缺省字段由模型默认值补齐并据此计算 */
  assumptions: z.unknown().optional(),
  /** true = 同时保存可追溯的投资案例快照 */
  save: z.boolean().optional().default(false),
});

/** 投资测算：确定性计算，可选保存为投资案例；必须使用当前城市的真实候选。 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const body = bodySchema.parse(await req.json());
    const cityKey = await getCurrentCityKey();

    const candidate = await prisma.candidate.findUnique({
      where: { id: body.candidateId },
      include: {
        feasibility: true,
        metricsSnapshot: true,
      },
    });
    if (!candidate) throw Errors.notFound("候选点");
    if (candidate.cityKey !== cityKey) {
      throw Errors.invalid(`候选不属于当前城市（${cityKey}），请先切换城市后再做投资测算`);
    }

    const metrics = candidate.metricsSnapshot?.metrics as
      | { nearestChargingM?: unknown; chargingWithin500?: unknown }
      | null
      | undefined;
    const result = computeInvestmentModel({
      candidateId: candidate.id,
      candidateName: candidate.name,
      cityKey: candidate.cityKey,
      assumptions: body.assumptions,
      feasibility: candidate.feasibility
        ? {
            powerCapacityOk: candidate.feasibility.powerCapacityOk,
            landLeaseYears: candidate.feasibility.landLeaseYears,
            fireCompliant: candidate.feasibility.fireCompliant,
          }
        : null,
      dataCompleteness: candidate.metricsSnapshot?.completeness ?? null,
      nearestChargingM: typeof metrics?.nearestChargingM === "number" ? metrics.nearestChargingM : null,
      chargingWithin500: typeof metrics?.chargingWithin500 === "number" ? metrics.chargingWithin500 : null,
    });

    let caseId: string | null = null;
    if (body.save) {
      const ownerKey = await requireOwnerKey(req);
      const title = body.title?.trim() || `${candidate.name} 投资测算`;
      const assumptionsHash = createHash("sha256")
        .update(JSON.stringify({ modelVersion: result.modelVersion, assumptions: result.assumptions }))
        .digest("hex");
      const created = await prisma.investmentCase.create({
        data: {
          candidateId: candidate.id,
          cityKey: candidate.cityKey,
          ownerKey,
          title: title.slice(0, 120),
          modelVersion: result.modelVersion,
          assumptions: result.assumptions as unknown as object,
          result: result as unknown as object,
          assumptionsHash,
        },
      });
      caseId = created.id;
      await audit("investment_case.create", {
        ip: meta.ip,
        userAgent: meta.userAgent,
        actor: actorOf(session),
        detail: {
          caseId,
          candidateId: candidate.id,
          city: candidate.cityKey,
          npvWan: result.returns.npvWan,
          irr: result.returns.irr,
          paybackYears: result.returns.paybackYears,
        },
      });
    }

    return ok({ result, caseId }, { status: body.save ? 201 : 200 });
  } catch (e) {
    return handleApiError(e, "investment.analyze");
  }
}
