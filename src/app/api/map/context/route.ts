import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { prisma } from "@/lib/prisma";
import { bboxOf, isValidLngLat, metersToDegrees } from "@/lib/spatial-engine/geo";

export const dynamic = "force-dynamic";

/**
 * 地图上下文（V2.7 Map）：
 * - 只返回当前任务/版本的城市内空间数据，不跨城、不跨版本；
 * - POI / 候选坐标均为 GCJ02（高德）；服务端只做合法性过滤，不改原始库值；
 * - bbox 由该版本候选点外扩 5km，限制返回量，避免把全城 7000+ 点全部塞给前端。
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const city = await getCurrentCityKey();
    const url = new URL(req.url);
    const taskId = url.searchParams.get("taskId");
    if (!taskId) throw Errors.invalid("缺少 taskId");

    const task = await prisma.agentTask.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        cityAdcode: true,
        investigationId: true,
        revision: true,
        requirement: true,
        candidates: { orderBy: { rank: "asc" } },
        evidence: { where: { kind: "data_quality" }, select: { summary: true }, take: 1 },
      },
    });
    if (!task) throw Errors.notFound("智能体任务");
    if (task.cityAdcode !== city) throw Errors.forbidden("任务不属于当前城市");

    const candidates = task.candidates
      .filter((c) => isValidLngLat({ lng: c.centerLng, lat: c.centerLat }))
      .map((c) => ({
        id: c.id,
        rank: c.rank,
        name: c.name,
        lng: c.centerLng,
        lat: c.centerLat,
        cellM: c.cellM,
        score: c.score,
        grade: c.grade,
      }));

    const requirement = (task.requirement ?? null) as { radiusM?: number; categories?: string[] } | null;
    const radiusM = Number(requirement?.radiusM) > 0 ? Number(requirement!.radiusM) : 1000;

    if (candidates.length === 0) {
      return ok({
        taskId: task.id,
        investigationId: task.investigationId,
        revision: task.revision,
        cityAdcode: city,
        hasSpatialData: false,
        coordinateSystem: "GCJ02",
        radiusM,
        bbox: null,
        charging: [],
        demand: [],
        counts: { charging: 0, demand: 0, chargingLoaded: 0, demandLoaded: 0 },
        truncated: false,
        quality: null,
        note: "该版本没有保存候选空间结果，不能使用当前版本数据替代。",
      });
    }

    const rawBox = bboxOf(candidates.map((c) => ({ lng: c.lng, lat: c.lat })))!;
    const pad = metersToDegrees(5000, rawBox.minLat);
    const bbox = {
      minLng: rawBox.minLng - pad.dLng,
      minLat: rawBox.minLat - pad.dLat,
      maxLng: rawBox.maxLng + pad.dLng,
      maxLat: rawBox.maxLat + pad.dLat,
    };
    const whereBase = { cityKey: city, lng: { gte: bbox.minLng, lte: bbox.maxLng }, lat: { gte: bbox.minLat, lte: bbox.maxLat } };
    // 地图展示限制：每类 800 个最近点，避免一次传输数千点；计数仍返回库内总数
    const LIMIT = 800;

    const [charging, demand, chargingTotal, demandTotal] = await Promise.all([
      prisma.poi.findMany({
        where: { ...whereBase, category: "charging_station" },
        select: { id: true, name: true, lng: true, lat: true, source: true, category: true },
      }),
      prisma.poi.findMany({
        where: { ...whereBase, category: { not: "charging_station" } },
        select: { id: true, name: true, lng: true, lat: true, source: true, category: true },
      }),
      prisma.poi.count({ where: { ...whereBase, category: "charging_station" } }),
      prisma.poi.count({ where: { ...whereBase, category: { not: "charging_station" } } }),
    ]);

    const sanitize = (rows: typeof charging) =>
      rows
        .filter((p) => isValidLngLat({ lng: p.lng, lat: p.lat }))
        .map((p) => ({ id: p.id, name: p.name, lng: p.lng, lat: p.lat, source: p.source, category: p.category }));

    // 以最近候选距离排序后截断，确保候选附近的点优先进入地图
    const minDist = (p: { lng: number; lat: number }) =>
      Math.min(...candidates.map((c) => (Math.abs(p.lng - c.lng) * 111320 * Math.cos((c.lat * Math.PI) / 180)) ** 2 + (Math.abs(p.lat - c.lat) * 111320) ** 2));
    const byNear = <T extends { lng: number; lat: number }>(rows: T[]) => rows.map((r) => ({ r, d: minDist(r) })).sort((a, b) => a.d - b.d).slice(0, LIMIT).map((x) => x.r);
    const chargingNear = byNear(sanitize(charging));
    const demandNear = byNear(sanitize(demand));

    const q = (task.evidence[0]?.summary ?? null) as { level?: string; notes?: string[]; demandPoiCount?: number; occupancy500m?: number; topGridShare?: number } | null;

    return ok({
      taskId: task.id,
      investigationId: task.investigationId,
      revision: task.revision,
      cityAdcode: city,
      hasSpatialData: true,
      coordinateSystem: "GCJ02",
      radiusM,
      bbox,
      charging: chargingNear,
      demand: demandNear,
      counts: { charging: chargingTotal, demand: demandTotal, chargingLoaded: chargingNear.length, demandLoaded: demandNear.length },
      truncated: chargingTotal > chargingNear.length || demandTotal > demandNear.length,
      quality: q ? { level: q.level ?? null, notes: q.notes ?? [], demandPoiCount: q.demandPoiCount ?? null, occupancy500m: q.occupancy500m ?? null } : null,
      note: "充电站/需求 POI 均来自库内高德数据（GCJ02）；需求 POI 是空间代理，不等于真实市场需求。",
    });
  } catch (e) {
    return handleApiError(e, "map.context");
  }
}
