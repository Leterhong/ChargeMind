"use client";

import { EChart } from "@/components/charts/echart";

const LABELS: Record<string, string> = {
  "011100": "充电站",
  "011103": "专用充电站",
  "011104": "其他充电站",
  "011101": "换电站",
  "150900": "停车场(相关)",
  "150904": "公共停车场",
  "150905": "专用停车场",
  "150906": "路边停车场",
};

const DATA_FONT = '"Barlow Condensed", "Bahnschrift", sans-serif';

export function SupplyChart({ counts }: { counts: Record<string, number> }) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const names = entries.map(([key]) => LABELS[key] ?? key);
  const max = Math.max(1, ...entries.map(([, value]) => value));
  return (
    <EChart
      className="h-64 w-full"
      option={{
        animationDuration: 500,
        animationEasing: "cubicOut",
        grid: { left: 104, right: 44, top: 8, bottom: 22 },
        tooltip: {
          trigger: "axis",
          axisPointer: { type: "shadow", shadowStyle: { color: "rgba(31,75,255,.045)" } },
          valueFormatter: (value) => `${Number(value).toLocaleString("zh-CN")} 条`,
        },
        xAxis: {
          type: "value",
          max,
          splitNumber: 4,
          axisLabel: { color: "#70829b", fontSize: 11, fontFamily: DATA_FONT },
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { lineStyle: { color: "#edf2f8", type: "dashed" } },
        },
        yAxis: {
          type: "category",
          data: names,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: "#263a55", fontSize: 11.5, margin: 12 },
        },
        series: [
          {
            type: "bar",
            barMaxWidth: 18,
            data: entries.map(([key, value]) => ({
              value,
              itemStyle: {
                color: key.startsWith("0111") ? "#1f4bff" : "#9db1cc",
                borderRadius: [0, 6, 6, 0],
              },
            })),
            emphasis: { itemStyle: { color: "#1439dd" } },
            label: {
              show: true,
              position: "right",
              color: "#0a1834",
              fontFamily: DATA_FONT,
              fontWeight: 600,
              fontSize: 16,
              distance: 7,
            },
          },
        ],
      }}
    />
  );
}
