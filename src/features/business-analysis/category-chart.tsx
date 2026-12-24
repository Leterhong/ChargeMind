"use client";

import { EChart } from "@/components/charts/echart";

export const CATEGORY_LABELS: Record<string, string> = {
  charging_station: "充电站",
  metro_station: "地铁站",
  industrial_park: "产业园区",
  parking: "停车场",
  searched: "检索入库",
  mall: "商业综合体",
  residential: "住宅小区",
  office: "写字楼",
  transit_hub: "交通枢纽",
  consumption: "消费场景",
  gas_station: "加油站",
  education: "教育机构",
  sports: "运动场馆",
};

const COLORS = ["#1f4bff", "#00a889", "#ffad36", "#7a6af6", "#e45042", "#3d8fd6", "#8ea3bd", "#e6b73c", "#60758f"];
const DATA_FONT = '"Barlow Condensed", "Bahnschrift", sans-serif';

export function PoiCategoryChart({ counts, className }: { counts: Record<string, number>; className?: string }) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, value]) => sum + value, 0);
  const top = entries.slice(0, 8);
  const rest = entries.slice(8).reduce((sum, [, value]) => sum + value, 0);
  const slices = [
    ...top.map(([key, value]) => ({ name: CATEGORY_LABELS[key] ?? key, value })),
    ...(rest > 0 ? [{ name: "其他类别", value: rest }] : []),
  ];

  if (total === 0) {
    return (
      <div
        className={`${className ?? "h-64 w-full"} flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-surface-border bg-surface-muted/30 px-4 text-center`}
      >
        <p className="text-sm font-medium text-ink">暂无需求 POI</p>
        <p className="max-w-xs text-xs leading-relaxed text-ink-muted">当前城市尚未完成需求数据采集，完成后这里会按类别显示结构。</p>
      </div>
    );
  }

  return (
    <EChart
      className={className ?? "h-64 w-full"}
      option={{
        animationDuration: 550,
        animationEasing: "cubicOut",
        tooltip: {
          trigger: "item",
          valueFormatter: (value) => `${Number(value).toLocaleString("zh-CN")} 条`,
        },
        legend: {
          bottom: 0,
          left: "center",
          icon: "circle",
          itemWidth: 8,
          itemHeight: 8,
          itemGap: 14,
          textStyle: { color: "#566982", fontSize: 11.5 },
        },
        title: {
          text: total.toLocaleString("zh-CN"),
          subtext: "库内 POI",
          left: "center",
          top: "32%",
          itemGap: 3,
          textStyle: { color: "#0a1834", fontFamily: DATA_FONT, fontWeight: 600, fontSize: 29 },
          subtextStyle: { color: "#687b95", fontSize: 11, fontWeight: 400 },
        },
        series: [
          {
            type: "pie",
            radius: ["55%", "77%"],
            center: ["50%", "43%"],
            avoidLabelOverlap: true,
            padAngle: 2,
            itemStyle: { borderRadius: 5, borderColor: "#fff", borderWidth: 2 },
            emphasis: { scale: true, scaleSize: 4 },
            label: { show: false },
            labelLine: { show: false },
            data: slices.map((item, index) => ({
              ...item,
              itemStyle: { color: COLORS[index % COLORS.length] },
            })),
          },
        ],
      }}
    />
  );
}
