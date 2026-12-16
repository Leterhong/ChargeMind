import { prisma } from "@/lib/prisma";
import { handleApiError, Errors } from "@/lib/errors";
import { renderReportHtml, type ReportContent } from "@/services/report";
import { requireAdmin } from "@/lib/auth";
import { cleanReportContent } from "@/lib/version";
import { assertOwned, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/**
 * 报告导出：返回自包含 HTML（内联样式 + A4 打印样式）。
 * 前端可直接新窗口打开后打印为 PDF，服务端不引入 headless 浏览器依赖。
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin(req);
    const { id } = await ctx.params;
    const report = await prisma.report.findUnique({ where: { id } });
    if (!report) throw Errors.notFound("报告");
    assertOwned(session, await requireOwnerKey(req), report.ownerKey, "无权导出该报告");
    const content = cleanReportContent(report.content as unknown as ReportContent);
    const html = renderReportHtml(report.title, content);
    const url = new URL(req.url);
    const download = url.searchParams.get("download") === "1";
    const filename = encodeURIComponent(`${report.title}.html`);
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        ...(download ? { "Content-Disposition": `attachment; filename*=UTF-8''${filename}` } : {}),
      },
    });
  } catch (e) {
    return handleApiError(e, "reports.export");
  }
}
