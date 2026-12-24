"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Calculator, Play, RotateCcw, Save, Trash2, TrendingUp, Wallet } from "lucide-react";
import type { EChartsOption } from "echarts";
import { api, ApiClientError } from "@/lib/api-client";
import {
  DEFAULT_INVESTMENT_ASSUMPTIONS,
  type InvestmentAssumptions,
  type InvestmentModelResult,
  type InvestmentWarning,
} from "@/services/investment-model";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Badge, Label } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { EChart } from "@/components/charts/echart";
import { formatDate, cn } from "@/lib/utils";

interface CandidateOption {
  id: string;
  name: string;
  dataCompleteness: number | null;
  feasibility: { powerCapacityOk: boolean | null; landLeaseYears: number | null; fireCompliant: boolean | null } | null;
}

interface SavedCase {
  id: string;
  candidateId: string;
  cityKey: string;
  title: string;
  modelVersion: string;
  assumptionsHash: string;
  assumptions: InvestmentAssumptions;
  result: InvestmentModelResult;
  createdAt: string;
}

interface Props {
  cityKey: string;
  cityName: string;
  candidates: CandidateOption[];
}

function fmtWan(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n.toFixed(digits)} 万`;
}

function fmtPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${(n * 100).toFixed(1)}%`;
}

function fmtYears(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "测算期内未回收";
  return `${n.toFixed(2)} 年`;
}

function fmtInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString("zh-CN");
}

function Field({
  label,
  value,
  onChange,
  suffix,
  step = "1",
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  suffix?: string;
  step?: string;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[12px]">
        {label}
        {suffix ? <span className="ml-1 font-normal text-ink-muted">({suffix})</span> : null}
      </Label>
      <Input
        aria-label={label}
        type="number"
        step={step}
        value={Number.isFinite(value) ? value : ""}
        onChange={(e) => {
          const n = Number(e.target.value);
          onChange(Number.isFinite(n) ? n : 0);
        }}
        className="h-8 text-[13px]"
      />
    </div>
  );
}

function Kpi({
  label,
  value,
  hint,
  tone = "neutral",
  icon,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "positive" | "negative" | "neutral" | "warning";
  icon?: React.ReactNode;
}) {
  const toneCls =
    tone === "positive"
      ? "text-accent"
      : tone === "negative"
        ? "text-danger"
        : tone === "warning"
          ? "text-warning"
          : "text-primary-deep";
  return (
    <div className="rounded-card border border-surface-border bg-surface p-3 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-ink-muted">{label}</span>
        {icon}
      </div>
      <div className={cn("mt-1 truncate text-[18px] font-semibold", toneCls)}>{value}</div>
      {hint && <div className="mt-1 truncate text-[11px] text-ink-muted">{hint}</div>}
    </div>
  );
}

function WarningRow({ warning }: { warning: InvestmentWarning }) {
  const cls =
    warning.level === "high"
      ? "border-red-200 bg-red-50 text-danger"
      : warning.level === "medium"
        ? "border-amber-200 bg-amber-50 text-warning"
        : "border-primary/15 bg-primary-soft text-primary-deep";
  return (
    <div className={cn("flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px] leading-relaxed", cls)}>
      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
      <span>{warning.message}</span>
    </div>
  );
}

export function InvestmentWorkbench({ cityKey, cityName, candidates }: Props) {
  const [candidateId, setCandidateId] = useState(candidates[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [assumptions, setAssumptions] = useState<InvestmentAssumptions>({ ...DEFAULT_INVESTMENT_ASSUMPTIONS });
  const [result, setResult] = useState<InvestmentModelResult | null>(null);
  const [cases, setCases] = useState<SavedCase[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"run" | "save" | "delete" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const activeCandidate = candidates.find((c) => c.id === candidateId) ?? null;

  useEffect(() => {
    api
      .get<SavedCase[]>("/api/investment/cases")
      .then((rows) => setCases(rows))
      .catch(() => undefined);
  }, []);

  const update = <K extends keyof InvestmentAssumptions>(key: K, value: InvestmentAssumptions[K]) => {
    setAssumptions((a) => ({ ...a, [key]: value }));
    setActiveCaseId(null);
  };

  async function run(save: boolean) {
    if (!candidateId) {
      setErr("请先选择候选点");
      return;
    }
    setBusy(save ? "save" : "run");
    setErr(null);
    setMsg(null);
    try {
      const r = await api.post<{ result: InvestmentModelResult; caseId: string | null }>("/api/investment/analyze", {
        candidateId,
        title: title.trim() || undefined,
        assumptions,
        save,
      });
      setResult(r.result);
      if (save) {
        setActiveCaseId(r.caseId);
        setMsg({ tone: "ok", text: `投资案例已保存${r.caseId ? `（${r.caseId.slice(-6)}）` : ""}` });
        const rows = await api.get<SavedCase[]>("/api/investment/cases");
        setCases(rows);
      } else {
        setActiveCaseId(null);
        setMsg({ tone: "ok", text: "测算完成（未保存，可调整假设后保存为案例）" });
      }
    } catch (e) {
      const text = e instanceof ApiClientError ? e.message : "测算失败，请检查输入";
      setErr(text);
    } finally {
      setBusy(null);
    }
  }

  function loadCase(c: SavedCase) {
    setCandidateId(c.candidateId);
    setTitle(c.title);
    setAssumptions(c.assumptions);
    setResult(c.result);
    setActiveCaseId(c.id);
    setErr(null);
    setMsg(null);
  }

  async function removeCase(id: string) {
    setBusy("delete");
    setErr(null);
    try {
      await api.del(`/api/investment/cases?id=${encodeURIComponent(id)}`);
      setCases((rows) => rows.filter((r) => r.id !== id));
      if (activeCaseId === id) {
        setActiveCaseId(null);
        setTitle("");
      }
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "删除失败");
    } finally {
      setBusy(null);
    }
  }

  function resetAssumptions() {
    setAssumptions({ ...DEFAULT_INVESTMENT_ASSUMPTIONS });
    setActiveCaseId(null);
    setMsg(null);
  }

  const cashFlowOption: EChartsOption | null = useMemo(() => {
    if (!result) return null;
    return {
      tooltip: { trigger: "axis" },
      legend: { top: 0, textStyle: { fontSize: 11, color: "#5f6f87" } },
      grid: { left: 56, right: 20, top: 36, bottom: 28 },
      xAxis: {
        type: "category",
        data: result.cashFlows.map((c) => (c.year === 0 ? "期初" : `第${c.year}年`)),
        axisLabel: { fontSize: 10, color: "#5f6f87" },
      },
      yAxis: { type: "value", name: "万元", axisLabel: { fontSize: 10, color: "#5f6f87" } },
      series: [
        {
          name: "年度现金流",
          type: "bar",
          data: result.cashFlows.map((c) => c.cashFlowWan),
          itemStyle: { color: "#1f4bff" },
        },
        {
          name: "累计现金流",
          type: "line",
          smooth: true,
          data: result.cashFlows.map((c) => c.cumulativeWan),
          lineStyle: { width: 2, color: "#00a889" },
          itemStyle: { color: "#00a889" },
        },
      ],
    };
  }, [result]);

  return (
    <div className="space-y-4 p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-primary-deep">
            <Calculator size={18} /> 投资测算
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            把空间候选点落到投资测算：规模、CAPEX、OPEX、服务费、利用率、NPV / IRR / 回收期与敏感性。结果为投前桌面测算，不替代现场踏勘与真实订单数据。
          </p>
        </div>
        <Badge tone="gray">
          {cityName} · {cityKey}
        </Badge>
      </div>

      <div className="grid min-w-0 gap-4 xl:grid-cols-[390px_minmax(0,1fr)]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>候选与投资案例</CardTitle>
              <CardDescription>选择当前城市候选点；保存后会形成可回溯假设与结果快照</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="inv-candidate">候选点</Label>
                <Select
                  id="inv-candidate"
                  value={candidateId}
                  onChange={(e) => {
                    setCandidateId(e.target.value);
                    setActiveCaseId(null);
                  }}
                >
                  {candidates.length === 0 && <option value="">当前城市暂无候选点</option>}
                  {candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </div>
              {activeCandidate && (
                <div className="rounded-lg border border-surface-border bg-surface-muted/60 p-2 text-[11px] leading-relaxed text-ink-muted">
                  <div>
                    数据完整度：
                    <span className="font-medium text-ink">
                      {activeCandidate.dataCompleteness == null ? "尚未取数" : `${Math.round(activeCandidate.dataCompleteness * 100)}%`}
                    </span>
                  </div>
                  <div>
                    可行性台账：
                    <span className="font-medium text-ink">
                      {activeCandidate.feasibility
                        ? `电力 ${activeCandidate.feasibility.powerCapacityOk === null ? "未核实" : activeCandidate.feasibility.powerCapacityOk ? "可行" : "不可行"} / 租期 ${
                            activeCandidate.feasibility.landLeaseYears == null ? "未核实" : `${activeCandidate.feasibility.landLeaseYears}年`
                          } / 消防 ${activeCandidate.feasibility.fireCompliant === null ? "未核实" : activeCandidate.feasibility.fireCompliant ? "合规" : "不合规"}`
                        : "未核实"}
                    </span>
                  </div>
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="inv-title">案例标题（保存时使用）</Label>
                <Input id="inv-title" placeholder="如：高新园站投资测算 v1" value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void run(false)} disabled={Boolean(busy) || !candidateId}>
                  <Play size={14} /> {busy === "run" ? "测算中…" : "运行测算"}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void run(true)} disabled={Boolean(busy) || !candidateId}>
                  <Save size={14} /> {busy === "save" ? "保存中…" : "保存为案例"}
                </Button>
                <Button size="sm" variant="ghost" onClick={resetAssumptions} disabled={Boolean(busy)}>
                  <RotateCcw size={14} /> 恢复默认假设
                </Button>
              </div>
              {err && <div className="rounded-lg border border-red-100 bg-red-50 p-2 text-xs text-danger">{err}</div>}
              {msg && (
                <div
                  className={cn(
                    "rounded-lg border p-2 text-xs",
                    msg.tone === "ok" ? "border-accent/30 bg-accent-soft text-accent" : "border-red-100 bg-red-50 text-danger",
                  )}
                >
                  {msg.text}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>投资假设</CardTitle>
              <CardDescription>所有参数均可调整；默认值只是行业示意，请以当地报价与运营数据校准</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <div className="mb-2 text-[12px] font-semibold text-ink">设备与运营</div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="直流桩数量" value={assumptions.dcChargers} onChange={(v) => update("dcChargers", Math.max(0, Math.round(v)))} suffix="台" />
                  <Field label="直流单桩功率" value={assumptions.dcPowerKw} onChange={(v) => update("dcPowerKw", v)} suffix="kW" />
                  <Field label="交流桩数量" value={assumptions.acChargers} onChange={(v) => update("acChargers", Math.max(0, Math.round(v)))} suffix="台" />
                  <Field label="交流单桩功率" value={assumptions.acPowerKw} onChange={(v) => update("acPowerKw", v)} suffix="kW" />
                  <Field label="直流年利用率" value={assumptions.dcUtilizationPct} onChange={(v) => update("dcUtilizationPct", v)} suffix="%" step="0.5" />
                  <Field label="交流年利用率" value={assumptions.acUtilizationPct} onChange={(v) => update("acUtilizationPct", v)} suffix="%" step="0.5" />
                  <Field label="度电服务费" value={assumptions.serviceFeeYuanPerKwh} onChange={(v) => update("serviceFeeYuanPerKwh", v)} suffix="元/kWh" step="0.05" />
                  <Field label="购电价格" value={assumptions.electricityPriceYuanPerKwh} onChange={(v) => update("electricityPriceYuanPerKwh", v)} suffix="元/kWh" step="0.05" />
                </div>
              </div>

              <div>
                <div className="mb-2 text-[12px] font-semibold text-ink">初始投资 CAPEX</div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="直流设备单价" value={assumptions.dcCapexWanPerUnit} onChange={(v) => update("dcCapexWanPerUnit", v)} suffix="万/台" step="0.5" />
                  <Field label="交流设备单价" value={assumptions.acCapexWanPerUnit} onChange={(v) => update("acCapexWanPerUnit", v)} suffix="万/台" step="0.1" />
                  <Field label="电网/变压器增容" value={assumptions.gridUpgradeWan} onChange={(v) => update("gridUpgradeWan", v)} suffix="万" />
                  <Field label="土建与安装" value={assumptions.constructionWan} onChange={(v) => update("constructionWan", v)} suffix="万" />
                  <Field label="其他前期费用" value={assumptions.otherCapexWan} onChange={(v) => update("otherCapexWan", v)} suffix="万" />
                </div>
              </div>

              <div>
                <div className="mb-2 text-[12px] font-semibold text-ink">年度运营 OPEX</div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="土地租金" value={assumptions.landRentWanPerYear} onChange={(v) => update("landRentWanPerYear", v)} suffix="万/年" />
                  <Field label="运维费用" value={assumptions.oandMWanPerYear} onChange={(v) => update("oandMWanPerYear", v)} suffix="万/年" step="0.5" />
                  <Field label="保险费用" value={assumptions.insuranceWanPerYear} onChange={(v) => update("insuranceWanPerYear", v)} suffix="万/年" step="0.5" />
                  <Field label="平台费率" value={assumptions.platformFeeRatePct} onChange={(v) => update("platformFeeRatePct", v)} suffix="%" step="0.5" />
                  <Field label="其他运营费用" value={assumptions.otherOpexWanPerYear} onChange={(v) => update("otherOpexWanPerYear", v)} suffix="万/年" step="0.5" />
                  <Field label="其他年收入" value={assumptions.otherRevenueWanPerYear} onChange={(v) => update("otherRevenueWanPerYear", v)} suffix="万/年" step="0.5" />
                </div>
              </div>

              <div>
                <div className="mb-2 text-[12px] font-semibold text-ink">财务假设</div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="门槛收益率" value={assumptions.discountRatePct} onChange={(v) => update("discountRatePct", v)} suffix="%" step="0.5" />
                  <Field label="测算期" value={assumptions.projectYears} onChange={(v) => update("projectYears", Math.max(1, Math.round(v)))} suffix="年" />
                  <Field label="期末残值率" value={assumptions.residualValueRatePct} onChange={(v) => update("residualValueRatePct", v)} suffix="%" step="0.5" />
                  <Field label="企业所得税率" value={assumptions.taxRatePct} onChange={(v) => update("taxRatePct", v)} suffix="%" step="0.5" />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>已保存案例（{cases.length}）</CardTitle>
              <CardDescription>按当前城市与访问者隔离；点击可回载假设与结果</CardDescription>
            </CardHeader>
            <CardContent>
              {cases.length === 0 ? (
                <EmptyState title="暂无投资案例" hint="运行测算并保存后，可在这里回看假设和结果" />
              ) : (
                <div className="max-h-80 space-y-1.5 overflow-y-auto">
                  {cases.map((c) => (
                    <div
                      key={c.id}
                      className={cn(
                        "rounded-lg border p-2 text-left text-[12px] transition-colors",
                        c.id === activeCaseId ? "border-primary bg-primary-soft" : "border-surface-border hover:bg-surface-muted",
                      )}
                    >
                      <button type="button" className="w-full text-left" onClick={() => loadCase(c)}>
                        <div className="truncate font-medium text-ink">{c.title}</div>
                        <div className="mt-0.5 text-[11px] text-ink-muted">
                          {candidateId === c.candidateId ? "" : "历史候选 · "}
                          {formatDate(c.createdAt)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-ink-muted">
                          NPV {fmtWan(c.result?.returns?.npvWan)} · IRR {fmtPct(c.result?.returns?.irr)}
                        </div>
                      </button>
                      <div className="mt-1 flex justify-end">
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-danger"
                          onClick={() => void removeCase(c.id)}
                          disabled={busy === "delete"}
                        >
                          <Trash2 size={11} /> 删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-4">
          {!result ? (
            <Card>
              <CardContent className="pt-5">
                <EmptyState
                  title="还没有测算结果"
                  hint="在左侧选择候选点、确认假设，点击「运行测算」；也可以回载已保存案例。"
                />
                <div className="mt-3 rounded-lg border border-surface-border bg-surface-muted/60 p-3 text-[12px] leading-relaxed text-ink-muted">
                  <div className="mb-1 font-medium text-ink">这个测算回答什么</div>
                  在给定桩规模、利用率、服务费、建设与运营成本下，这个候选点的年能量吞吐、EBITDA、NPV、IRR、回收期和保本利用率是多少，以及哪些假设一变化结论就会翻转。
                </div>
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Kpi label="总投资" value={fmtWan(result.capex.totalWan)} hint={`额定功率 ${fmtInt(result.capacity.totalCapacityKw)} kW`} icon={<Wallet size={14} className="text-primary" />} />
                <Kpi label="年服务费毛利" value={fmtWan(result.revenue.serviceGrossProfitWan)} hint={`年吞吐 ${fmtInt(result.energy.totalKwh)} kWh`} icon={<TrendingUp size={14} className="text-primary" />} />
                <Kpi
                  label="NPV"
                  value={fmtWan(result.returns.npvWan)}
                  hint={`门槛收益率 ${result.assumptions.discountRatePct}%`}
                  tone={result.returns.npvWan < 0 ? "negative" : "positive"}
                />
                <Kpi
                  label="IRR"
                  value={result.returns.irr == null ? "不可计算" : fmtPct(result.returns.irr)}
                  hint="现金流入/流出内部收益率"
                  tone={result.returns.irr == null ? "negative" : result.returns.irr < result.assumptions.discountRatePct / 100 ? "warning" : "positive"}
                />
                <Kpi label="年经营现金流" value={fmtWan(result.profitability.annualOperatingCashFlowWan)} hint={`EBITDA ${fmtWan(result.profitability.ebitdaWan)}`} />
                <Kpi
                  label="静态回收期"
                  value={result.returns.paybackYears == null ? "测算期内未回收" : fmtYears(result.returns.paybackYears)}
                  hint={`测算期 ${result.assumptions.projectYears} 年`}
                  tone={result.returns.paybackYears == null ? "negative" : "neutral"}
                />
                <Kpi
                  label="保本利用率"
                  value={result.returns.breakEven ? `${result.returns.breakEven.dcUtilizationPct}% / ${result.returns.breakEven.acUtilizationPct}%` : "无法达到"}
                  hint="直流 / 交流（NPV=0）"
                  tone={result.returns.breakEven ? "neutral" : "negative"}
                />
                <Kpi label="ROI" value={fmtPct(result.returns.roi)} hint={`净收益 ${fmtWan(result.profitability.netGainWan)}`} tone={result.returns.roi < 0 ? "negative" : "positive"} />
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>风险与边界</CardTitle>
                  <CardDescription>
                    目标候选：{result.context.candidateName ?? candidateId}
                    {result.context.dataCompleteness != null ? ` · 数据完整度 ${Math.round(result.context.dataCompleteness * 100)}%` : ""}
                    {result.context.chargingWithin500 != null ? ` · 500m 内充电站 ${result.context.chargingWithin500} 站` : ""}
                    {result.context.nearestChargingM != null ? ` · 最近充电站 ${Math.round(result.context.nearestChargingM)}m` : ""}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {result.warnings.map((w, i) => (
                    <WarningRow key={`${w.code}-${i}`} warning={w} />
                  ))}
                </CardContent>
              </Card>

              <div className="grid gap-4 xl:grid-cols-2">
                <Card>
                  <CardHeader>
                    <CardTitle>年度经营结构</CardTitle>
                    <CardDescription>收入按服务费毛收入口径拆分；购电成本已从充电收入中扣除</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2 text-[12.5px]">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                      <div className="flex justify-between">
                        <span className="text-ink-muted">充电收入</span>
                        <span className="font-medium">{fmtWan(result.revenue.chargingRevenueWan)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-ink-muted">购电成本</span>
                        <span className="font-medium">{fmtWan(result.revenue.electricityCostWan)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-ink-muted">服务费毛利</span>
                        <span className="font-medium">{fmtWan(result.revenue.serviceGrossProfitWan)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-ink-muted">其他收入</span>
                        <span className="font-medium">{fmtWan(result.revenue.otherRevenueWan)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-ink-muted">年度运营费用</span>
                        <span className="font-medium">{fmtWan(result.opex.totalWan)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-ink-muted">EBITDA</span>
                        <span className="font-medium">{fmtWan(result.profitability.ebitdaWan)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-ink-muted">折旧</span>
                        <span className="font-medium">{fmtWan(result.profitability.depreciationWan)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-ink-muted">企业所得税</span>
                        <span className="font-medium">{fmtWan(result.profitability.incomeTaxWan)}</span>
                      </div>
                      <div className="flex justify-between border-t border-surface-border pt-1.5">
                        <span className="text-ink-muted">年经营现金流</span>
                        <span className="font-semibold text-primary-deep">{fmtWan(result.profitability.annualOperatingCashFlowWan)}</span>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>初始投资构成</CardTitle>
                    <CardDescription>总投资 {fmtWan(result.capex.totalWan)}；期末残值 {fmtWan(result.profitability.terminalResidualWan)}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-1.5 text-[12.5px]">
                    {[
                      ["直流设备", result.capex.dcEquipmentWan],
                      ["交流设备", result.capex.acEquipmentWan],
                      ["电网/变压器增容", result.capex.gridUpgradeWan],
                      ["土建与安装", result.capex.constructionWan],
                      ["其他前期费用", result.capex.otherCapexWan],
                    ].map(([label, value]) => (
                      <div key={String(label)} className="flex justify-between">
                        <span className="text-ink-muted">{label}</span>
                        <span className="font-medium">{fmtWan(Number(value))}</span>
                      </div>
                    ))}
                    <div className="flex justify-between border-t border-surface-border pt-1.5 font-semibold text-primary-deep">
                      <span>合计</span>
                      <span>{fmtWan(result.capex.totalWan)}</span>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>现金流与回收轨迹</CardTitle>
                  <CardDescription>第 0 年为初始投资；以后年度为经营现金流，期末含残值</CardDescription>
                </CardHeader>
                <CardContent>
                  {cashFlowOption && <EChart option={cashFlowOption} className="h-64 w-full" />}
                </CardContent>
              </Card>

              <div className="grid gap-4 xl:grid-cols-2">
                <Card>
                  <CardHeader>
                    <CardTitle>利用率情景</CardTitle>
                    <CardDescription>保守/基准/乐观；假设服务费、成本与费率保持不变</CardDescription>
                  </CardHeader>
                  <CardContent className="overflow-x-auto">
                    <table className="data-table text-[12px]">
                      <thead>
                        <tr>
                          <th>情景</th>
                          <th>直流/交流利用率</th>
                          <th>服务费毛利</th>
                          <th>EBITDA</th>
                          <th>NPV</th>
                          <th>IRR</th>
                          <th>回收期</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.scenarios.map((s) => (
                          <tr key={s.key}>
                            <td>{s.label}</td>
                            <td>
                              {s.dcUtilizationPct}% / {s.acUtilizationPct}%
                            </td>
                            <td>{fmtWan(s.serviceGrossProfitWan)}</td>
                            <td>{fmtWan(s.ebitdaWan)}</td>
                            <td>{fmtWan(s.npvWan)}</td>
                            <td>{s.irr == null ? "—" : fmtPct(s.irr)}</td>
                            <td>{s.paybackYears == null ? "—" : fmtYears(s.paybackYears)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>单因素敏感性</CardTitle>
                    <CardDescription>仅改变一个假设，其余保持基准；用于判断结论脆弱点</CardDescription>
                  </CardHeader>
                  <CardContent className="overflow-x-auto">
                    <table className="data-table text-[12px]">
                      <thead>
                        <tr>
                          <th>变量</th>
                          <th>变动</th>
                          <th>NPV</th>
                          <th>NPV 相对基准</th>
                          <th>IRR</th>
                          <th>回收期</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.sensitivity.map((s) => (
                          <tr key={s.key}>
                            <td>{s.label}</td>
                            <td>{s.change}</td>
                            <td>{fmtWan(s.npvWan)}</td>
                            <td className={s.npvDeltaWan < 0 ? "text-danger" : "text-accent"}>
                              {s.npvDeltaWan >= 0 ? "+" : ""}
                              {s.npvDeltaWan.toFixed(2)} 万
                            </td>
                            <td>{s.irr == null ? "—" : fmtPct(s.irr)}</td>
                            <td>{s.paybackYears == null ? "—" : fmtYears(s.paybackYears)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>
              </div>

              <div className="rounded-card border border-primary/15 bg-primary-soft/60 p-3 text-[12px] leading-relaxed text-ink-muted">
                <div className="font-medium text-primary-deep">测算口径与边界</div>
                {result.disclaimer}
                <div className="mt-1">
                  模型版本 {result.modelVersion} · 生成时间 {formatDate(result.generatedAt)} · 结果可复算；保存案例会同时保留假设与结果快照。
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
