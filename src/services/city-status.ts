import { prisma } from "@/lib/prisma";
import { describeMissing, requireCity, type CityStatus } from "@/lib/city";

/**
 * 城市数据到位情况。
 * 用于前端「该城市尚未建立数据」空态，以及切换城市时的即时反馈。
 * 所有计数都按城市过滤——绝不把其他城市的数据算进来充数。
 */
export async function getCityStatus(cityKey: string): Promise<CityStatus> {
  const city = await requireCity(cityKey);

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
