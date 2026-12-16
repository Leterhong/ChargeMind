import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { listToolCatalog } from "@/lib/ai-agent/tools";
import { visitorIdFromRequest } from "@/lib/visitor";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const visitorId = await visitorIdFromRequest(req);
    const configs = await prisma.modelConfig.findMany({
      where: { enabled: true, visitorId: visitorId ?? "__none__", scope: "visitor" },
      select: { id: true, displayName: true, modelName: true, toolCalling: true, toolCallingSupported: true },
    });
    return ok({ cityAdcode: city, tools: listToolCatalog(), models: configs });
  } catch (e) {
    return handleApiError(e, "agent.tools");
  }
}
