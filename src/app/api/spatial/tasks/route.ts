import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { requireCurrentCity } from "@/lib/spatial-api-helpers";
import { createSpatialTask, SPATIAL_KINDS, type SpatialKind } from "@/services/spatial-engine-service";
import { isAdminSession, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const bodySchema = z.object({
  kind: z.enum(SPATIAL_KINDS as [SpatialKind, ...SpatialKind[]]),
  cityAdcode: z.string().regex(/^\d{6}$/).optional(),
  params: z
    .object({
      radii: z.array(z.number()).max(8).optional(),
      gridM: z.number().optional(),
      radiusM: z.number().int().min(200).max(3000).optional(),
      target: z.object({ lng: z.number(), lat: z.number() }).optional(),
      categories: z.array(z.string().max(40)).max(20).optional(),
      weights: z
        .object({ demand: z.number().min(0), supplyGap: z.number().min(0), competition: z.number().min(0), completeness: z.number().min(0) })
        .partial()
        .optional(),
    })
    .optional(),
});

/** 任务列表（仅当前城市） */
export async function GET(req: Request) {
  try {
    const session = await requireAdmin(req);
    const current = await requireCurrentCity(null);
    const url = new URL(req.url);
    const kind = url.searchParams.get("kind");
    const status = url.searchParams.get("status");
    const items = await prisma.spatialAnalysisTask.findMany({
      where: {
        cityAdcode: current,
        ...(isAdminSession(session) ? {} : { ownerKey: (await requireOwnerKey(req)) ?? "__no_owner__" }),
        ...(kind ? { kind } : {}),
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return ok({ items });
  } catch (e) {
    return handleApiError(e, "spatial.tasks.list");
  }
}

/** 创建异步分析任务（同一缓存键的排队/运行任务会复用，避免重复计算） */
export async function POST(req: Request) {
  try {
    const session = await requireAdmin(req);
    const body = bodySchema.parse(await req.json());
    const current = await requireCurrentCity(body.cityAdcode);
    const task = await createSpatialTask({ cityAdcode: current, kind: body.kind, params: body.params ?? {}, ownerKey: isAdminSession(session) ? null : await requireOwnerKey(req) });
    return ok({ task }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "spatial.tasks.create");
  }
}
