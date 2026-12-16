import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdminOnly } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveCity } from "@/lib/city";
import { resolveCategories } from "@/services/collection";

export const dynamic = "force-dynamic";

const schema = z.object({
  cityAdcode: z.string().regex(/^\d{6}$/),
  districtAdcode: z.string().regex(/^\d{6}$/).optional().nullable(),
  categories: z.array(z.string()).min(1),
  cadence: z.enum(["daily", "weekly"]).default("daily"),
  enabled: z.boolean().default(true),
});

export async function GET(req: Request) {
  try {
    await requireAdminOnly(req);
    const items = await prisma.collectionSchedule.findMany({ orderBy: { nextRunAt: "asc" }, take: 100 });
    return ok(items);
  } catch (e) { return handleApiError(e, "collect.schedules.list"); }
}

export async function POST(req: Request) {
  try {
    await requireAdminOnly(req);
    const body = schema.parse(await req.json());
    const city = await resolveCity(body.cityAdcode);
    if (!city) throw Errors.invalid(`城市 ${body.cityAdcode} 不存在`);
    const categories = resolveCategories(body.categories);
    const next = new Date();
    next.setDate(next.getDate() + (body.cadence === "weekly" ? 7 : 1));
    next.setHours(3, 0, 0, 0);
    const row = await prisma.collectionSchedule.create({
      data: { cityAdcode: city.adcode, districtAdcode: body.districtAdcode ?? null, categories, cadence: body.cadence, enabled: body.enabled, nextRunAt: next },
    });
    return ok(row, { status: 201 });
  } catch (e) { return handleApiError(e, "collect.schedules.create"); }
}

export async function PATCH(req: Request) {
  try {
    await requireAdminOnly(req);
    const body = z.object({ id: z.string(), enabled: z.boolean().optional(), cadence: z.enum(["daily", "weekly"]).optional() }).parse(await req.json());
    const next = new Date();
    next.setDate(next.getDate() + 1);
    next.setHours(3, 0, 0, 0);
    const row = await prisma.collectionSchedule.update({ where: { id: body.id }, data: { enabled: body.enabled, cadence: body.cadence, nextRunAt: next } });
    return ok(row);
  } catch (e) { return handleApiError(e, "collect.schedules.update"); }
}

export async function DELETE(req: Request) {
  try {
    await requireAdminOnly(req);
    const id = new URL(req.url).searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    await prisma.collectionSchedule.delete({ where: { id } });
    return ok({ deleted: id });
  } catch (e) { return handleApiError(e, "collect.schedules.delete"); }
}
