import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, audit, clientMeta, actorOf } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { getCandidateComparison } from "@/services/candidate-lifecycle";
import { explainCandidateComparison } from "@/services/candidate-explain";
import { assertOwnedModelConfig } from "@/lib/model-config-access";
import { assertInvestigationAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";

const schema = z.object({
  investigationId: z.string().min(1),
  fromTaskId: z.string().min(1).optional().nullable(),
  toTaskId: z.string().min(1).optional().nullable(),
  modelConfigId: z.string().min(1).optional().nullable(),
});

/** AI 解释只在用户主动点击时调用；没有模型/失败时返回确定性摘要。 */
export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    const session = await requireAdmin(req);
    const body = schema.parse(await req.json());
    const city = await getCurrentCityKey();
    await assertInvestigationAccess(req, body.investigationId, city);
    await assertOwnedModelConfig(req, body.modelConfigId);
    const comparison = await getCandidateComparison(body.investigationId, city, body.fromTaskId ?? undefined, body.toTaskId ?? undefined);
    if (!comparison.hasPrevious) throw Errors.invalid("当前版本没有上一版本，无法生成跨版本解释");
    const result = await explainCandidateComparison({ comparison, modelConfigId: body.modelConfigId ?? null });
    await audit("candidate.changes.explain", {
      ip: meta.ip, userAgent: meta.userAgent, actor: actorOf(session),
      detail: { investigationId: body.investigationId, fromTaskId: comparison.fromTask?.id ?? null, toTaskId: comparison.toTask.id, source: result.source },
    });
    return ok(result);
  } catch (e) {
    return handleApiError(e, "candidates.explain");
  }
}
