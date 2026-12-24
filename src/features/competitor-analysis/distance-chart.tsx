"use client";

import { EChart } from "@/components/charts/echart";

export function DistanceChart({ rows }: { rows: Array<{ name: string; nearest: number; within500: number }> }) {
  return (
    <EChart
      className="h-56 w-full"
      option={{
        grid: { left: 60, right: 60, top: 30, bottom: 30 },
        tooltip: { trigger: "axis" },
        legend: { top: 0, textStyle: { color: "#5f6f87", fontSize: 12 } },
        xAxis: { type: "category", data: rows.map((r) => r.name), axisLabel: { color: "#0b1930", fontSize: 11 } },
        yAxis: [
          { type: "value", name: "最近距离(m)", axisLabel: { color: "#5f6f87" } },
          { type: "value", name: "500m内站数", axisLabel: { color: "#5f6f87" }, minInterval: 1 },
        ],
        series: [
          { name: "最近竞品距离", type: "bar", data: rows.map((r) => r.nearest), itemStyle: { color: "#1f4bff", borderRadius: [4, 4, 0, 0] }, barMaxWidth: 40 },
          { name: "500m内竞品数", type: "line", yAxisIndex: 1, data: rows.map((r) => r.within500), itemStyle: { color: "#e45042" }, lineStyle: { width: 2 } },
        ],
      }}
    />
  );
}