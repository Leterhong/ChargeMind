import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { generateDeterministicReflection } from "@/services/strategy-reflection";
import { generateAiReflection } from "@/lib/agent/reflection/reflection-engine";
import { assertTaskAccess } from "@/lib/access-control";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const bodySchema = z
  .object({
    engine: z.enum(["ai", "deterministic"]).optional(),
    decisionRevisionId: z.string().min(1).max(80).optional(),
    forceNewVersion: z.boolean().optional(),
  })
  .passthrough();

/**
 * GET 为兼容 Phase 0 的读取入口，返回最新复盘与版本列表；
 * 新增 AI 版本通过 ?engine=ai 读取。
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    const requestedEngine = new URL(req.url).searchParams.get("engine");
    const { getLatestReflection, listReflectionVersions } = await import("@/services/strategy-reflection");
    const { getLatestAiReflection, listAiReflectionVersions } = await import("@/lib/agent/reflection/reflection-engine");
    const [reflection, versions, aiVersions] = await Promise.all([
      requestedEngine === "ai"
        ? getLatestAiReflection({ taskId: id, cityAdcode: city })
        : getLatestReflection({ taskId: id, cityAdcode: city, engine: "deterministic" }),
      listReflectionVersions({ taskId: id, cityAdcode: city, engine: requestedEngine === "ai" ? "ai" : "deterministic" }),
      listAiReflectionVersions({ taskId: id, cityAdcode: city }),
    ]);
    return ok({ reflection, ...versions, aiVersions });
  } catch (e) {
    return handleApiError(e, "agent.reflection.get");
  }
}

/**
 * POST 兼容两种入口：
 * - 旧客户端带 version/evidenceIds（Phase 0 API 测试）→ 确定性复盘；
 * - 新客户端显式 engine:"ai" 或空对象/forceNewVersion/decisionRevisionId → AI 复盘。
 * 这样不破坏 Phase 0 已验证行为，同时 Phase 1.0 的 POST 默认走 AI。
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    await assertTaskAccess(req, id);
    const city = await getCurrentCityKey();
    const rawBody = await req.json().catch(() => ({}));
    const parsed = bodySchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      const { Errors } = await import("@/lib/errors");
      throw Errors.invalid(msg);
    }
    const body = parsed.data;
    const legacyDeterministic =
      body.engine === "deterministic" ||
      (body.engine === undefined && Object.prototype.hasOwnProperty.call(rawBody ?? {}, "version")) ||
      (body.engine === undefined && Object.prototype.hasOwnProperty.call(rawBody ?? {}, "evidenceIds"));
    if (legacyDeterministic) {
      const result = await generateDeterministicReflection({ taskId: id, cityAdcode: city, kind: "task_complete" });
      return ok(result);
    }
    const result = await generateAiReflection({
      taskId: id,
      cityAdcode: city,
      decisionRevisionId: body.decisionRevisionId ?? null,
      forceNewVersion: body.forceNewVersion ?? false,
    });
    return ok(result);
  } catch (e) {
    return handleApiError(e, "agent.reflection.generate");
  }
}
