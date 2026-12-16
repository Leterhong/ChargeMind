import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, requireAdminOnly } from "@/lib/auth";

export const dynamic = "force-dynamic";

const schema = z.object({
  candidateId: z.string().min(1),
  powerCapacityOk: z.boolean().nullable(),
  landLeaseYears: z.number().min(0).max(50).nullable(),
  fireCompliant: z.boolean().nullable(),
  note: z.string().max(300).optional(),
});

/** 建设可行性台账回填（踏勘结果）；null=未核实，评分中该维度不可评估。 */
export async function PUT(req: Request) {
  try {
    await requireAdminOnly(req);
    const body = schema.parse(await req.json());
    const candidate = await prisma.candidate.findUnique({ where: { id: body.candidateId } });
    if (!candidate) throw Errors.notFound("候选点");
    const rec = await prisma.feasibilityRecord.upsert({
      where: { candidateId: body.candidateId },
      update: { powerCapacityOk: body.powerCapacityOk, landLeaseYears: body.landLeaseYears, fireCompliant: body.fireCompliant, note: body.note ?? null },
      create: { candidateId: body.candidateId, powerCapacityOk: body.powerCapacityOk, landLeaseYears: body.landLeaseYears, fireCompliant: body.fireCompliant, note: body.note ?? null },
    });
    return ok({ candidateId: rec.candidateId, powerCapacityOk: rec.powerCapacityOk, landLeaseYears: rec.landLeaseYears, fireCompliant: rec.fireCompliant, updatedAt: rec.updatedAt.toISOString() });
  } catch (e) {
    return handleApiError(e, "decision.feasibility");
  }
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const cid = new URL(req.url).searchParams.get("candidateId");
    const rows = await prisma.feasibilityRecord.findMany({ where: cid ? { candidateId: cid } : undefined });
    return ok(rows.map((r) => ({ candidateId: r.candidateId, powerCapacityOk: r.powerCapacityOk, landLeaseYears: r.landLeaseYears, fireCompliant: r.fireCompliant, note: r.note, updatedAt: r.updatedAt.toISOString() })));
  } catch (e) {
    return handleApiError(e, "decision.feasibility.get");
  }
}
