"use client";

import { EChart } from "@/components/charts/echart";

export const CATEGORY_LABELS: Record<string, string> = {
  charging_station: "充电站",
  metro_station: "地铁站",
  industrial_park: "产业园区",
  parking: "停车场",
  searched: "检索入库",
};

export function PoiCategoryChart({ counts }: { counts: Record<string, number> }) {
  const entries = Object.entries(counts);
  return (
    <EChart
      className="h-64 w-full"
      option={{
        tooltip: { trigger: "item" },
        legend: { bottom: 0, textStyle: { color: "#6b7686", fontSize: 12 } },
        series: [
          {
            type: "pie",
            radius: ["42%", "68%"],
            center: ["50%", "44%"],
            data: entries.map(([k, v], i) => ({
              name: CATEGORY_LABELS[k] ?? k,
              value: v,
              itemStyle: { color: ["#e02b2b", "#1668dc", "#0e9f8a", "#8a94a6", "#c07f13"][i % 5] },
            })),
            label: { color: "#1d2733", fontSize: 12 },
          },
        ],
      }}
    />
  );
}