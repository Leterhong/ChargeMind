import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin, requireAdminOnly } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { cityFromAdcode, cityFromCoords, normalizeCityKey } from "@/lib/city";
import { haversineM } from "@/services/scoring";
import { reverseGeocode } from "@/services/amap-webservice";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  name: z.string().min(1).max(80),
  lng: z.number().min(-180).max(180),
  lat: z.number().min(-90).max(90),
  note: z.string().max(500).optional(),
  /** 可选：搜索结果入库时已知的行政区划码 */
  adcode: z.string().max(12).optional(),
  /** 可选：显式指定城市；必须与当前城市一致 */
  cityKey: z.string().max(40).optional(),
});

/** 同城候选列表（V2.2：只返回当前城市，绝不跨城） */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const cityKey = await getCurrentCityKey();
    const candidates = await prisma.candidate.findMany({
      where: { cityKey },
      orderBy: { createdAt: "asc" },
      include: {
        decisionScores: { orderBy: { createdAt: "desc" }, take: 1 },
        metricsSnapshot: { select: { completeness: true, computedAt: true } },
      },
    });
    return ok(
      candidates.map((c) => ({
        id: c.id,
        name: c.name,
        lng: c.lng,
        lat: c.lat,
        cityKey: c.cityKey,
        adcode: c.adcode,
        address: c.address,
        status: c.status,
        note: c.note,
        createdAt: c.createdAt.toISOString(),
        latestScore: c.decisionScores[0]
          ? {
              total: c.decisionScores[0].total,
              rank: c.decisionScores[0].rank,
              model: c.decisionScores[0].model,
              createdAt: c.decisionScores[0].createdAt.toISOString(),
            }
          : null,
        dataCompleteness: c.metricsSnapshot?.completeness ?? null,
        metricsComputedAt: c.metricsSnapshot?.computedAt.toISOString() ?? null,
      })),
    );
  } catch (e) {
    return handleApiError(e, "candidates.list");
  }
}

/**
 * 新建候选点。
 * - 城市归属必填：优先显式 cityKey，其次 adcode 推导，最后按坐标推断最近城市；
 * - **重复检测**（V2.2 M5）：同城 15m 内已存在候选时不再新增，复用既有记录并说明原因。
 */
export async function POST(req: Request) {
  try {
    await requireAdminOnly(req);
    const body = createSchema.parse(await req.json());

    const currentCity = await getCurrentCityKey();
    const submitted = normalizeCityKey(body.cityKey);
    if (submitted && submitted !== currentCity) {
      throw Errors.invalid(`提交的城市（${submitted}）与当前城市（${currentCity}）不一致，请先切换城市`);
    }
    // 归属优先级：显式城市 → adcode 上溯 → 坐标（阈值内）；三者皆无则拒绝，不回落默认城市
    const cityKey =
      submitted ??
      (await cityFromAdcode(body.adcode)) ??
      (await cityFromCoords(body.lng, body.lat));
    if (!cityKey) {
      throw Errors.invalid("无法确定候选点所属城市：坐标不在任何已注册城市范围内，请提供行政区划码");
    }

    // 同城重复检测：15m 内视为同一位置（避免连点重复建点）
    const sameCity = await prisma.candidate.findMany({
      where: { cityKey },
      select: { id: true, name: true, lng: true, lat: true, address: true, createdAt: true },
    });
    const duplicate = sameCity
      .filter((c) => haversineM(c.lng, c.lat, body.lng, body.lat) <= 15)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (duplicate) {
      const d = Math.round(haversineM(duplicate.lng, duplicate.lat, body.lng, body.lat));
      return ok(
        {
          id: duplicate.id,
          name: duplicate.name,
          lng: duplicate.lng,
          lat: duplicate.lat,
          cityKey,
          address: duplicate.address,
          duplicated: true,
          message: `同城 ${d}m 内已存在候选「${duplicate.name}」，已复用该候选`,
        },
        { status: 200 },
      );
    }

    // V2.14：用高德逆地理编码补全候选地址；上游失败不影响建点，地址保留为空。
    let address: string | null = null;
    let regeoAdcode: string | null = null;
    try {
      const regeo = await reverseGeocode(`${body.lng},${body.lat}`);
      address = regeo?.formatted_address ?? null;
      regeoAdcode = regeo?.addressComponent?.adcode ?? null;
    } catch {
      address = null;
    }
    const c = await prisma.candidate.create({
      data: { name: body.name, lng: body.lng, lat: body.lat, note: body.note, cityKey, adcode: body.adcode ?? regeoAdcode, address },
    });
    return ok(
      {
        id: c.id,
        name: c.name,
        lng: c.lng,
        lat: c.lat,
        cityKey: c.cityKey,
        adcode: c.adcode,
        address: c.address,
        status: c.status,
        note: c.note,
        createdAt: c.createdAt.toISOString(),
      },
      { status: 201 },
    );
  } catch (e) {
    return handleApiError(e, "candidates.create");
  }
}
