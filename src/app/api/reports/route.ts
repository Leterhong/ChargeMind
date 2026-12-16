import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { buildReportContent } from "@/services/report";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireAdmin } from "@/lib/auth";
import { cleanReportContent } from "@/lib/version";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const createSchema = z.object({
  title: z.string().min(1).max(120),
  candidateId: z.string().min(1).optional(),
});

/**
 * 生成决策报告：正文与证据链全部来自库内真实记录（DecisionScore / CandidateMetrics /
 * FeasibilityRecord / ApiCallLog），不含 AI 生成内容。
 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = createSchema.parse(await req.json());
    const cityKey = await getCurrentCityKey();
    // 候选级报告：候选必须属于当前城市（V2.2 隔离），报告继承候选城市
    if (body.candidateId) {
      const cand = await prisma.candidate.findUnique({ where: { id: body.candidateId }, select: { cityKey: true } });
      if (cand && cand.cityKey !== cityKey) {
        throw Errors.invalid(`候选不属于当前城市（${cityKey}），请先切换城市再生成报告`);
      }
    }
    const content = await buildReportContent({ candidateId: body.candidateId, title: body.title, cityKey });
    const report = await prisma.report.create({
      data: {
        title: body.title,
        candidateId: body.candidateId ?? null,
        cityKey,
        content: JSON.parse(JSON.stringify(content)) as object,
      },
    });
    return ok(
      {
        id: report.id,
        title: report.title,
        candidateId: report.candidateId,
        status: report.status,
        content,
        createdAt: report.createdAt.toISOString(),
      },
      { status: 201 },
    );
  } catch (e) {
    return handleApiError(e, "reports.create");
  }
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const id = url.searchParams.get("id");
    if (id) {
      const r = await prisma.report.findUnique({ where: { id } });
      if (!r) return ok(null);
      return ok({
        id: r.id,
        title: r.title,
        candidateId: r.candidateId,
        content: cleanReportContent(r.content),
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      });
    }
    const cityKey = await getCurrentCityKey();
    const reports = await prisma.report.findMany({ where: { cityKey }, orderBy: { createdAt: "desc" }, take: 50 });
    return ok(
      reports.map((r) => ({
        id: r.id,
        title: r.title,
        candidateId: r.candidateId,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        modelVersion: (r.content as { modelVersion?: string } | null)?.modelVersion ?? null,
        hasEvidence: Boolean((r.content as { evidence?: unknown } | null)?.evidence),
      })),
    );
  } catch (e) {
    return handleApiError(e, "reports.list");
  }
}

export async function DELETE(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const id = url.searchParams.get("id");
    if (!id) return ok({ deleted: false });
    await prisma.report.delete({ where: { id } });
    return ok({ id, deleted: true });
  } catch (e) {
    return handleApiError(e, "reports.delete");
  }
}
