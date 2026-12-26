import { z } from "zod";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { requireOwnerKey } from "@/lib/access-control";
import { resolveCity } from "@/lib/city";
import { createTask, listTasks, recoverInterrupted } from "@/services/collection";
import { getUserAmapConfig } from "@/services/user-amap-settings";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  cityAdcode: z.string().regex(/^\d{6}$/),
  districtAdcode: z.string().regex(/^\d{6}$/).optional(),
  categories: z.array(z.string().min(1).max(40)).min(1).max(20),
});

/** 采集任务列表 / 创建。每次访问先惰性恢复中断任务。 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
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
    const session = await requireAdmin(req);
    const ownerKey = await requireOwnerKey(req);
    const body = createSchema.parse(await req.json());

    const city = await resolveCity(body.cityAdcode);
    if (!city) throw Errors.notFound(`城市 ${body.cityAdcode}`);
    if (city.dataConfidence !== "full") {
      throw Errors.invalid(`该地区数据受限（${city.unsupportedReason ?? "港澳台"}），暂不支持发起采集任务`);
    }

    const ownKey = ownerKey ? Boolean((await getUserAmapConfig(ownerKey)).webServiceKey) : false;
    const isAdmin = (session.role ?? "admin") === "admin";
    if (!isAdmin && !ownKey) {
      throw Errors.invalid("请先在「设置」中填写自己的高德 Web 服务 Key，再发起采集；采集结果会写入全城共享数据集");
    }
    const task = await createTask({
      cityAdcode: city.adcode,
      districtAdcode: body.districtAdcode,
      categories: body.categories,
      // 自己的 Key 只在服务端按 ownerKey 取用；管理员没有个人 Key 时沿用平台默认。
      ownerKey: ownKey ? ownerKey : null,
    });
    return ok({ task }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "collect.tasks.create");
  }
}
