import Link from "next/link";
import { resolveCity } from "@/lib/city";
import { getCityStatus } from "@/services/city-status";

/**
 * 城市数据到位提示（服务端组件）。
 *
 * 当城市数据未建立/不完整时，在业务页面顶部明示，并声明"已暂停正式分析"，
 * 杜绝"无数据却生成看似真实的选址结论"。
 */
export async function CityDataNotice({ cityKey }: { cityKey: string }) {
  const city = await resolveCity(cityKey);
  if (!city) {
    // 首次部署未配置 AMAP_WEBSERVICE_KEY 时，启动脚本不会导入全国行政区划；
    // 此时页面不应 500，而是明确告诉管理员如何完成初始化。
    const hasKey = Boolean(process.env.AMAP_WEBSERVICE_KEY);
    return (
      <div className="rounded-card border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12.5px] leading-relaxed text-warning" role="status">
        <span className="font-semibold">行政区划数据尚未初始化</span>
        <span className="ml-1">
          {hasKey
            ? "已检测到 AMAP_WEBSERVICE_KEY，但全国行政区划尚未导入：请执行 npm run db:seed:regions，或重启服务后等待自动导入。"
            : "未配置 AMAP_WEBSERVICE_KEY，首次启动无法自动导入全国行政区划：请在 .env 配置该 Key 后重启，或手动执行 npm run db:seed:regions。"}
        </span>
      </div>
    );
  }
  const status = await getCityStatus(cityKey);

  // 有数据且可做充电站分析时不打扰
  if (status.hasData && status.chargingStationCount > 0) return null;

  const title =
    city.dataConfidence !== "full"
      ? `${city.name} 数据受限（${city.unsupportedReason ?? "港澳台地区"}）`
      : `${city.name} 数据尚未完整建立`;

  const emptyCity = status.poiCount === 0 && status.chargingStationCount === 0 && status.candidateCount === 0 && city.dataConfidence === "full";

  return (
    <div className="flex flex-wrap items-start justify-between gap-2 rounded-card border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12.5px] leading-relaxed text-warning" role="status">
      <div className="min-w-0 flex-1">
        {emptyCity ? (
          <>
            <span className="font-semibold">{city.name} · 尚无城市数据</span>
            <span className="ml-1">
              需求 POI、充电站与候选点还未采集，依赖这些数据的分析暂不可用。请先前往「全国城市」发起采集，完成后回到这里查看。
            </span>
          </>
        ) : (
          <>
            <span className="font-semibold">{title}</span>
            {status.missing.length > 0 && <span className="ml-1">：{status.missing.join("；")}。</span>}
            <span className="ml-1">已暂停依赖缺失数据的正式分析，不会生成误导性的评分或排名。</span>
          </>
        )}
      </div>
      <Link
        href="/cities"
        className="shrink-0 rounded-full border border-amber-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-warning transition hover:border-warning/50"
      >
        前往全国城市采集
      </Link>
    </div>
  );
}
