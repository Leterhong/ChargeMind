import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { assessDataQuality } from "@/services/data-quality";

/** V2.8：城市数据快照 + 质量档案；只记录真实库内统计。 */
export async function createCitySnapshot(opts: { cityAdcode: string; taskId?: string | null; dataVersion: string }) {
  const [pois, quality] = await Promise.all([
    prisma.poi.findMany({ where: { cityKey: opts.cityAdcode, status: "active" }, select: { category: true } }),
    assessDataQuality(opts.cityAdcode).catch(() => null),
  ]);
  const categoryCounts: Record<string, number> = {};
  for (const p of pois) categoryCounts[p.category] = (categoryCounts[p.category] ?? 0) + 1;
  const fingerprint = createHash("sha1")
    .update(JSON.stringify({ city: opts.cityAdcode, count: pois.length, categoryCounts, quality }))
    .digest("hex");
  const q = quality ? (quality as unknown as object) : {};
  return prisma.cityDataSnapshot.upsert({
    where: { cityAdcode_dataVersion: { cityAdcode: opts.cityAdcode, dataVersion: opts.dataVersion } },
    update: { poiCount: pois.length, categoryCounts, quality: q, fingerprint, taskId: opts.taskId ?? null },
    create: { cityAdcode: opts.cityAdcode, dataVersion: opts.dataVersion, taskId: opts.taskId ?? null, poiCount: pois.length, categoryCounts, quality: q, fingerprint },
  });
}
