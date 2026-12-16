import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { SCENARIO_PRESETS, runScenarioSimulation } from "@/services/scenario";
import { MODEL_VERSION } from "@/services/decision-engine";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * 多方案情景模拟（V2.1）：四预设策略 + 显式假设调整 + 敏感性分析。
 * 与旧版"构造模拟数据推演"的本质区别：输入为库内真实候选与真实指标快照，
 * 假设项逐条列出并标记 hypothetical，权重扰动给出名次稳健性结论。
 */
const postSchema = z.object({
  candidateIds: z.array(z.string().min(1)).min(2).max(6),
  presetKeys: z.array(z.string().min(1)).max(4).optional(),
  adjustments: z
    .object({
      excludeCompetitorIds: z.array(z.string()).max(100).optional(),
      addCompetitors: z
        .array(
          z.object({
            lng: z.number().min(-180).max(180),
            lat: z.number().min(-90).max(90),
            label: z.string().max(60).optional(),
          }),
        )
        .max(10)
        .optional(),
      serviceRadiusM: z.number().int().min(100).max(10000).optional(),
    })
    .optional(),
  sensitivityDeltaPoints: z.number().int().min(1).max(30).optional(),
});

export async function POST(req: Request) {
  try {
    await requireAdmin(req);
    const body = postSchema.parse(await req.json());
    const cityKey = await getCurrentCityKey();
    const result = await runScenarioSimulation({
      candidateIds: body.candidateIds,
      cityKey,
      presetKeys: body.presetKeys,
      adjustments: body.adjustments,
      sensitivityDeltaPoints: body.sensitivityDeltaPoints,
      ownerKey: await requireOwnerKey(req),
    });
    return ok(result, { status: 201 });
  } catch (e) {
    return handleApiError(e, "decision.scenario");
  }
}

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    return ok({
      modelVersion: MODEL_VERSION,
      presets: SCENARIO_PRESETS.map((p) => ({ key: p.key, name: p.name, intent: p.intent, weights: p.weights })),
      note: "预设权重为相对比例，运行时强制归一为 100%；情景差异仅来自权重策略与显式假设，不改动库内数据",
    });
  } catch (e) {
    return handleApiError(e, "decision.scenario.list");
  }
}
