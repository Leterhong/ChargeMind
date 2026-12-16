import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { cleanReportContent } from "@/lib/version";
import { assertOwned, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin(req);
    const { id } = await ctx.params;
    const report = await prisma.report.findUnique({ where: { id } });
    if (!report) throw Errors.notFound("报告");
    assertOwned(session, await requireOwnerKey(req), report.ownerKey, "无权读取该报告");
    const city = await getCurrentCityKey();
    if (report.cityKey && report.cityKey !== city) throw Errors.forbidden("报告不属于当前城市");
    return ok({
      id: report.id,
      title: report.title,
      cityKey: report.cityKey,
      taskId: report.taskId,
      version: report.version,
      supersedesId: report.supersedesId,
      status: report.status,
      content: cleanReportContent(report.content),
      createdAt: report.createdAt.toISOString(),
    });
  } catch (e) {
    return handleApiError(e, "reports.detail");
  }
}
