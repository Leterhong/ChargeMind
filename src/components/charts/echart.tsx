"use client";

import { useEffect, useRef } from "react";
import * as echarts from "echarts";

const FONT =
  '"Noto Sans SC Variable", "Noto Sans SC", "Microsoft YaHei", "PingFang SC", sans-serif';

echarts.registerTheme("chargemind", {
  color: ["#1f4bff", "#00a889", "#ffad36", "#7a6af6", "#e45042", "#3d8fd6", "#8ea3bd", "#c8f169"],
  backgroundColor: "transparent",
  textStyle: { fontFamily: FONT, color: "#35506f" },
  title: { textStyle: { color: "#0a1834", fontWeight: 700, fontFamily: FONT } },
  legend: { textStyle: { color: "#5f6f87", fontFamily: FONT } },
  tooltip: {
    backgroundColor: "#08172b",
    borderWidth: 0,
    padding: [9, 12],
    textStyle: { color: "#f2f7ff", fontFamily: FONT, fontSize: 12 },
    extraCssText: "border-radius:10px;box-shadow:0 18px 40px -18px rgba(7,20,38,.55);",
  },
  categoryAxis: {
    axisLine: { lineStyle: { color: "#dbe4ef" } },
    axisTick: { show: false },
    axisLabel: { color: "#5f6f87", fontFamily: FONT },
    splitLine: { lineStyle: { color: "#edf2f8", type: "dashed" } },
  },
  valueAxis: {
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: "#64768f", fontFamily: FONT },
    splitLine: { lineStyle: { color: "#edf2f8", type: "dashed" } },
  },
});

/** ECharts 封装：实例复用、尺寸自适应、卸载销毁。 */
export function EChart({ option, className }: { option: echarts.EChartsOption; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current, "chargemind", { renderer: "canvas" });
    chartRef.current = chart;
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, true);
  }, [option]);

  return <div ref={ref} className={className ?? "h-64 w-full"} />;
}
