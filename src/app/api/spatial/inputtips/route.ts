import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { Errors, handleApiError, ok } from "@/lib/errors";
import { inputTips } from "@/services/amap-webservice";

export const dynamic = "force-dynamic";

const schema = z.object({
  keywords: z.string().trim().min(1).max(80),
  city: z.string().trim().min(1).max(30),
});

/** 输入提示：只做地址检索建议，不自动入库；当前城市由前端传入，与搜索框口径一致。 */
export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw Errors.invalid("请输入 1~80 个字符的关键字与城市");
    const tips = await inputTips(parsed.data.keywords, parsed.data.city);
    return ok({
      tips: tips.slice(0, 10).map((tip) => ({
        id: tip.id ?? null,
        name: tip.name ?? "",
        district: tip.district ?? "",
        adcode: tip.adcode ?? null,
        location: tip.location ?? null,
        address: Array.isArray(tip.address) ? tip.address.join(" ") : (tip.address ?? null),
        typecode: tip.typecode ?? null,
      })).filter((tip) => tip.name),
    });
  } catch (e) {
    return handleApiError(e, "spatial.inputtips");
  }
}
