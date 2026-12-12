import { prisma } from "@/lib/prisma";
import { ReportsPanel } from "@/features/decision-reports/panel";

export const dynamic = "force-dynamic";

export default async function DecisionReportsPage() {
  const [reports, candidates] = await Promise.all([
    prisma.report.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.candidate.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
  ]);
  return (
    <ReportsPanel
      candidates={candidates}
      initialReports={reports.map((r) => ({
        id: r.id,
        title: r.title,
        candidateId: r.candidateId,
        content: r.content as Record<string, unknown>,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      }))}
    />
  );
}