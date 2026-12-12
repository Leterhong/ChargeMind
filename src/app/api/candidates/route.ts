import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  name: z.string().min(1).max(80),
  lng: z.number().min(-180).max(180),
  lat: z.number().min(-90).max(90),
  note: z.string().max(500).optional(),
});

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const candidates = await prisma.candidate.findMany({
      orderBy: { createdAt: "asc" },
      include: { scores: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    return ok(
      candidates.map((c) => ({
        id: c.id,
        name: c.name,
        lng: c.lng,
        lat: c.lat,
        status: c.status,
        note: c.note,
        createdAt: c.createdAt.toISOString(),
        latestScore: c.scores[0]
          ? { total: c.scores[0].total, caliber: c.scores[0].caliber, createdAt: c.scores[0].createdAt.toISOString() }
          : null,
      })),
    );
  } catch (e) {
    return handleApiError(e, "candidates.list");
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = createSchema.parse(await req.json());
    const c = await prisma.candidate.create({ data: body });
    return ok({ id: c.id, name: c.name, lng: c.lng, lat: c.lat, status: c.status, note: c.note, createdAt: c.createdAt.toISOString() }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "candidates.create");
  }
}