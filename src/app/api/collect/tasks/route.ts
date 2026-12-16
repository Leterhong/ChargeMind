import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdminOnly } from "@/lib/auth";
import { resolveCity } from "@/lib/city";
import { createTask, listTasks, recoverInterrupted } from "@/services/collection";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  cityAdcode: z.string().regex(/^\d{6}$/),
  districtAdcode: z.string().regex(/^\d{6}$/).optional(),
  categories: z.array(z.string().min(1).max(40)).min(1).max(20),
});

/** 采集任务列表 / 创建。每次访问先惰性恢复中断任务。 */
export async function GET(req: Request) {
  try {
    await requireAdminOnly(req);
    await recoverInterrupted();
    const url = new URL(req.url);
    const cityAdcode = url.searchParams.get("cityAdcode") ?? undefined;
    const tasks = await listTasks(cityAdcode);
    return ok({ items: tasks });
  } catch (e) {
    return handleApiError(e, "collect.tasks.list");
  }
}

export async function POST(req: Request) {
  try {
    await requireAdminOnly(req);
    const body = createSchema.parse(await req.json());

    const city = await resolveCity(body.cityAdcode);
    if (!city) throw Errors.notFound(`城市 ${body.cityAdcode}`);
    if (city.dataConfidence !== "full") {
      throw Errors.invalid(`该地区数据受限（${city.unsupportedReason ?? "港澳台"}），暂不支持发起采集任务`);
    }

    const task = await createTask({ cityAdcode: city.adcode, districtAdcode: body.districtAdcode, categories: body.categories });
    return ok({ task }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "collect.tasks.create");
  }
}
