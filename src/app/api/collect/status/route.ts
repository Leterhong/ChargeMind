import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { workerStatus } from "@/services/collection-worker";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    return ok(await workerStatus());
  } catch (e) {
    return handleApiError(e, "collect.worker.status");
  }
}
