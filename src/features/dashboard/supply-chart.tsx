"use client";

import { EChart } from "@/components/charts/echart";

const LABELS: Record<string, string> = {
  "011100": "充电站",
  "011103": "专用充电站",
  "150900": "停车场(相关)",
  "150904": "公共停车场",
  "150905": "专用停车场",
  "150906": "路边停车场",
};

export function SupplyChart({ counts }: { counts: Record<string, number> }) {
  const entries = Object.entries(counts);
  return (
    <EChart
      className="h-64 w-full"
      option={{
        grid: { left: 90, right: 30, top: 10, bottom: 24 },
        xAxis: { type: "value", axisLabel: { color: "#6b7686" } },
        yAxis: {
          type: "category",
          data: entries.map(([k]) => LABELS[k] ?? k),
          axisLabel: { color: "#1d2733", fontSize: 12 },
        },
        tooltip: { trigger: "axis" },
        series: [
          {
            type: "bar",
            data: entries.map(([k, v]) => ({
              value: v,
              itemStyle: { color: k.startsWith("0111") ? "#e02b2b" : "#1668dc", borderRadius: [0, 4, 4, 0] },
            })),
            label: { show: true, position: "right", color: "#1d2733" },
            barMaxWidth: 22,
          },
        ],
      }}
    />
  );
}