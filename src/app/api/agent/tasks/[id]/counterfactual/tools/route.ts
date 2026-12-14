import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { listToolCatalog } from "@/lib/ai-agent/tools";

export const dynamic = "force-dynamic";

/** 反事实场景可引用的真实工具清单；不存在/未注册的工具不会出现在这里。 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    return ok({
      cityAdcode: city,
      tools: listToolCatalog().map((tool) => ({ ...tool, availability: "available" as const })),
    });
  } catch (e) {
    return handleApiError(e, "agent.counterfactual.tools");
  }
}
