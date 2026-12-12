import { prisma } from "@/lib/prisma";
import { describeMissing, resolveCity, type CityStatus } from "@/lib/city";

/**
 * 城市数据到位情况。
 * 用于前端「该城市尚未建立数据」空态，以及切换城市时的即时反馈。
 * 所有计数都按城市过滤——绝不把其他城市的数据算进来充数。
 *
 * V2.3：行政区划表为空（首次部署尚未导入）或城市码不存在时**不抛 500**，
 * 返回一份零数据状态并给出一条可执行的修复指引，避免整站不可用。
 */
export async function getCityStatus(cityKey: string): Promise<CityStatus> {
  const city = await resolveCity(cityKey);
  if (!city) {
    return {
      cityKey,
      cityName: cityKey,
      adcode: cityKey,
      centerVerified: false,
      hasData: false,
      poiCount: 0,
      chargingStationCount: 0,
      candidateCount: 0,
      scoredCandidateCount: 0,
      reportCount: 0,
      missing: [
        "当前城市在行政区划库中不存在：请先执行 `npx tsx prisma/seed-regions.ts` 导入全国行政区划，或在顶栏重新选择城市",
      ],
    };
  }

  const [poiCount, chargingStationCount, candidateCount, scoredRows, reportCount] = await Promise.all([
    prisma.poi.count({ where: { cityKey } }),
    prisma.poi.count({ where: { cityKey, category: "charging_station" } }),
    prisma.candidate.count({ where: { cityKey } }),
    prisma.decisionScore.findMany({ where: { candidate: { cityKey } }, select: { candidateId: true }, distinct: ["candidateId"] }),
    prisma.report.count({ where: { cityKey } }),
  ]);

  const scoredCandidateCount = scoredRows.length;
  const hasData = poiCount > 0 || candidateCount > 0;

  return {
    cityKey,
    cityName: city.name,
    adcode: city.adcode,
    centerVerified: city.dataConfidence === "full",
    hasData,
    poiCount,
    chargingStationCount,
    candidateCount,
    scoredCandidateCount,
    reportCount,
    missing: describeMissing({ poiCount, chargingStationCount, candidateCount, scoredCandidateCount }),
  };
}
