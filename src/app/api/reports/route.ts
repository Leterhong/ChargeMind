import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  title: z.string().min(1).max(120),
  candidateId: z.string().optional(),
});

/** 生成结构化评审报告：内容全部来自库内真实数据与评分记录。 */
export async function POST(req: Request) {
  try {
    const body = createSchema.parse(await req.json());
    const candidate = body.candidateId
      ? await prisma.candidate.findUnique({ where: { id: body.candidateId }, include: { scores: { orderBy: { createdAt: "desc" }, take: 1 } } })
      : null;
    if (body.candidateId && !candidate) throw Errors.notFound("候选点");
    const snapshot = await prisma.supplySnapshot.findFirst({ orderBy: { collectedAt: "desc" } });
    const content = {
      sections: [
        {
          heading: "评审对象",
          body: candidate ? `${candidate.name}（${candidate.status}）` : "区域供给评审（未指定候选）",
        },
        {
          heading: "供给背景",
          body: snapshot
            ? `${snapshot.areaName}：${JSON.stringify(snapshot.categoryCounts)}。${snapshot.note ?? ""}`
            : "暂无供给快照",
        },
        {
          heading: "评分结论",
          body: candidate?.scores[0]
            ? `总分 ${candidate.scores[0].total}（口径 ${candidate.scores[0].caliber}，演示公式未经业务验证）。指标：${JSON.stringify(candidate.scores[0].metrics)}`
            : "该候选暂无评分记录，请先在智能选址页执行评分。",
        },
        {
          heading: "待人工确认",
          body: "电力容量与增容成本、用地性质与租期、消防间距、竞品枪数与功率（当前为站点级样本口径）。",
        },
      ],
      dataSources: ["高德开放平台（阶段0真实样本）", "库内评分与快照记录"],
      generatedAt: new Date().toISOString(),
    };
    const report = await prisma.report.create({
      data: { title: body.title, candidateId: body.candidateId ?? null, content },
    });
    return ok({ id: report.id, title: report.title, candidateId: report.candidateId, content, status: report.status, createdAt: report.createdAt.toISOString() }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "reports.create");
  }
}

export async function GET() {
  try {
    const reports = await prisma.report.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
    return ok(
      reports.map((r) => ({
        id: r.id,
        title: r.title,
        candidateId: r.candidateId,
        content: r.content,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      })),
    );
  } catch (e) {
    return handleApiError(e, "reports.list");
  }
}