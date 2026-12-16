import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { listAgentTasks } from "@/lib/ai-agent/executor";
import { isAdminSession, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const session = await requireAdmin(req);
    const city = await getCurrentCityKey();
    const limit = Math.min(50, Math.max(1, Number(new URL(req.url).searchParams.get("limit") ?? 20) || 20));
    const tasks = await listAgentTasks(city, limit, await requireOwnerKey(req), isAdminSession(session));
    return ok(
      tasks.map((t) => ({
        id: t.id,
        status: t.status,
        progress: t.progress,
        requirement: t.requirement,
        summary: t.summary,
        reportId: t.reportId,
        candidateCount: t._count.candidates,
        toolCallCount: t._count.toolCalls,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      })),
    );
  } catch (e) {
    return handleApiError(e, "agent.tasks.list");
  }
}
