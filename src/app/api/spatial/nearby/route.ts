import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { nearbyAnalysis } from "@/services/spatial-analysis";
import { requireAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  lng: z.number().min(-180).max(180),
  lat: z.number().min(-90).max(90),
  radii: z.array(z.number().int().min(100).max(5000)).min(1).max(4).default([500, 1000, 2000]),
});

/** 选点触发的周边 POI 分析 + 多半径统计（真实取数，未配置 Key 返回 409）。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = schema.parse(await req.json());
    const result = await nearbyAnalysis({ lng: body.lng, lat: body.lat }, body.radii);
    return ok(result);
  } catch (e) {
    return handleApiError(e, "spatial.nearby");
  }
}