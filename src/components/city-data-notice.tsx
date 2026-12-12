import { requireCity } from "@/lib/city";
import { getCityStatus } from "@/services/city-status";

/**
 * 城市数据到位提示（服务端组件）。
 *
 * 当城市数据未建立/不完整时，在业务页面顶部明示，并声明"已暂停正式分析"，
 * 杜绝"无数据却生成看似真实的选址结论"。
 */
export async function CityDataNotice({ cityKey }: { cityKey: string }) {
  const city = await requireCity(cityKey);
  const status = await getCityStatus(cityKey);

  // 有数据且可做充电站分析时不打扰
  if (status.hasData && status.chargingStationCount > 0) return null;

  const title =
    city.dataConfidence !== "full"
      ? `${city.name} 数据受限（${city.unsupportedReason ?? "港澳台地区"}）`
      : `${city.name} 数据尚未完整建立`;

  return (
    <div className="rounded-card border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12.5px] leading-relaxed text-warning" role="status">
      <span className="font-semibold">{title}</span>
      {status.missing.length > 0 && <span className="ml-1">：{status.missing.join("；")}。</span>}
      <span className="ml-1">已暂停依赖缺失数据的正式分析，不会生成误导性的评分或排名；可先到「全国城市」页发起采集任务。</span>
    </div>
  );
}
