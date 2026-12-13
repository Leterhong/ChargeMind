import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin, audit, clientMeta } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireCity } from "@/lib/city";
import { parseRequirement, normalizeConfirmedRequirement } from "@/lib/ai-agent/requirements";
import { createInvestigation, listInvestigations } from "@/services/investigation";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  rawInput: z.string().min(2).max(4000),
  requirement: z.record(z.string(), z.unknown()).optional().nullable(),
});

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const url = new URL(req.url);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") ?? 20) || 20));
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
    return ok(await listInvestigations(city, limit, offset));
  } catch (e) {
    return handleApiError(e, "investigations.list");
  }
}

export async function POST(req: Request) {
  const meta = clientMeta(req);
  try {
    await requireAdmin(req);
    const body = createSchema.parse(await req.json());
    const city = await requireCity(await getCurrentCityKey());
    const requirement = body.requirement
      ? normalizeConfirmedRequirement(body.requirement, city.adcode, city.name)
      : (await parseRequirement(body.rawInput, city.adcode)).requirement;
    const inv = await createInvestigation({
      cityAdcode: city.adcode,
      title: body.title ?? null,
      rawInput: body.rawInput,
      requirement,
    });
    await audit("investigation.create", { ip: meta.ip, userAgent: meta.userAgent, detail: { investigationId: inv.id, city: city.adcode } });
    return ok(inv, { status: 201 });
  } catch (e) {
    return handleApiError(e, "investigations.create");
  }
}
