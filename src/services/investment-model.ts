import { z } from "zod";

/**
 * 充电站投资测算模型（investment_v1）。
 *
 * 边界：
 * - 输入是用户/示范假设（利用率、服务费、设备与建设成本、融资/税等），不是现场经营数据；
 * - 输出是确定性结果，核心指标全部可复算；不产生虚假的“已验证收益”；
 * - 可行性台账（电力/土地/消防）只作为一票否决与风险提示，不替代实地踏勘。
 */
export const INVESTMENT_MODEL_VERSION = "investment_v1";
export const INVESTMENT_DISCLAIMER =
  "本测算基于输入的利用率、服务费、建设与运营成本等假设，属于投前桌面测算，不是对真实收益的承诺；投资前需以现场踏勘、设备报价、土地/电力条件和真实订单数据校准。";

const percent = (max = 100) => z.number().min(0).max(max);

export const investmentAssumptionsSchema = z
  .object({
    // 规模
    dcChargers: z.number().int().min(0).max(200).default(6),
    dcPowerKw: z.number().min(0).max(600).default(120),
    acChargers: z.number().int().min(0).max(200).default(4),
    acPowerKw: z.number().min(0).max(60).default(7),
    // 运营假设
    dcUtilizationPct: percent().default(12),
    acUtilizationPct: percent().default(5),
    serviceFeeYuanPerKwh: z.number().min(0).max(10).default(0.55),
    electricityPriceYuanPerKwh: z.number().min(0).max(10).default(0.65),
    otherRevenueWanPerYear: z.number().min(0).max(100_000).default(0),
    // CAPEX（万元）
    dcCapexWanPerUnit: z.number().min(0).max(1_000).default(6),
    acCapexWanPerUnit: z.number().min(0).max(1_000).default(0.4),
    gridUpgradeWan: z.number().min(0).max(100_000).default(20),
    constructionWan: z.number().min(0).max(100_000).default(20),
    otherCapexWan: z.number().min(0).max(100_000).default(5),
    // OPEX（万元/年）
    landRentWanPerYear: z.number().min(0).max(100_000).default(15),
    oandMWanPerYear: z.number().min(0).max(100_000).default(3),
    insuranceWanPerYear: z.number().min(0).max(100_000).default(1),
    platformFeeRatePct: percent().default(2),
    otherOpexWanPerYear: z.number().min(0).max(100_000).default(1),
    // 财务假设
    discountRatePct: percent().default(8),
    projectYears: z.number().int().min(1).max(30).default(10),
    residualValueRatePct: percent().default(5),
    taxRatePct: percent().default(25),
  })
  .refine((a) => a.dcChargers * a.dcPowerKw + a.acChargers * a.acPowerKw > 0, {
    message: "至少需要配置一台功率大于 0 的充电设备",
  });

export type InvestmentAssumptions = z.infer<typeof investmentAssumptionsSchema>;

export const DEFAULT_INVESTMENT_ASSUMPTIONS: InvestmentAssumptions = investmentAssumptionsSchema.parse({});

export interface InvestmentFeasibility {
  powerCapacityOk: boolean | null;
  landLeaseYears: number | null;
  fireCompliant: boolean | null;
}

export interface InvestmentContext {
  candidateId: string | null;
  candidateName: string | null;
  cityKey: string | null;
  feasibility: InvestmentFeasibility | null;
  dataCompleteness: number | null;
  nearestChargingM: number | null;
  chargingWithin500: number | null;
}

export interface InvestmentWarning {
  level: "high" | "medium" | "info";
  code: string;
  message: string;
}

export interface InvestmentScenarioRow {
  key: string;
  label: string;
  utilizationScale: number;
  dcUtilizationPct: number;
  acUtilizationPct: number;
  totalEnergyKwh: number;
  serviceGrossProfitWan: number;
  ebitdaWan: number;
  npvWan: number;
  irr: number | null;
  paybackYears: number | null;
}

export interface InvestmentSensitivityRow {
  key: string;
  label: string;
  change: string;
  npvWan: number;
  npvDeltaWan: number;
  irr: number | null;
  paybackYears: number | null;
}

export interface InvestmentCashFlowRow {
  year: number;
  cashFlowWan: number;
  cumulativeWan: number;
}

export interface InvestmentModelResult {
  modelVersion: string;
  generatedAt: string;
  assumptions: InvestmentAssumptions;
  context: InvestmentContext;
  capex: {
    dcEquipmentWan: number;
    acEquipmentWan: number;
    gridUpgradeWan: number;
    constructionWan: number;
    otherCapexWan: number;
    totalWan: number;
  };
  capacity: {
    dcCapacityKw: number;
    acCapacityKw: number;
    totalCapacityKw: number;
  };
  energy: {
    dcKwh: number;
    acKwh: number;
    totalKwh: number;
  };
  revenue: {
    chargingRevenueWan: number;
    electricityCostWan: number;
    serviceGrossProfitWan: number;
    otherRevenueWan: number;
  };
  opex: {
    landRentWan: number;
    oandMWan: number;
    insuranceWan: number;
    platformFeeWan: number;
    otherOpexWan: number;
    totalWan: number;
  };
  profitability: {
    ebitdaWan: number;
    depreciationWan: number;
    taxableIncomeWan: number;
    incomeTaxWan: number;
    netIncomeWan: number;
    annualOperatingCashFlowWan: number;
    terminalResidualWan: number;
    netGainWan: number;
  };
  returns: {
    npvWan: number;
    irr: number | null;
    paybackYears: number | null;
    roi: number;
    breakEven: {
      dcUtilizationPct: number;
      acUtilizationPct: number;
      utilizationScale: number;
    } | null;
  };
  cashFlows: InvestmentCashFlowRow[];
  scenarios: InvestmentScenarioRow[];
  sensitivity: InvestmentSensitivityRow[];
  warnings: InvestmentWarning[];
  disclaimer: string;
}

export interface InvestmentModelInput {
  candidateId?: string | null;
  candidateName?: string | null;
  cityKey?: string | null;
  assumptions?: unknown;
  feasibility?: InvestmentFeasibility | null;
  dataCompleteness?: number | null;
  nearestChargingM?: number | null;
  chargingWithin500?: number | null;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function npv(rate: number, cashFlows: number[]): number {
  return cashFlows.reduce((sum, cf, t) => sum + cf / (1 + rate) ** t, 0);
}

function irr(cashFlows: number[]): number | null {
  const hasNegative = cashFlows.some((x) => x < 0);
  const hasPositive = cashFlows.some((x) => x > 0);
  if (!hasNegative || !hasPositive) return null;
  let lo = -0.999;
  let hi = 5;
  let fLo = npv(lo, cashFlows);
  let fHi = npv(hi, cashFlows);
  if (Number.isNaN(fLo) || Number.isNaN(fHi) || fLo * fHi > 0) return null;
  for (let i = 0; i < 100; i += 1) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid, cashFlows);
    if (Math.abs(fMid) < 1e-8) return mid;
    if (fLo * fMid <= 0) {
      hi = mid;
      fHi = fMid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return (lo + hi) / 2;
}

function paybackYears(cashFlows: number[]): number | null {
  let cumulative = cashFlows[0] ?? 0;
  if (cumulative >= 0) return 0;
  for (let year = 1; year < cashFlows.length; year += 1) {
    const previous = cumulative;
    cumulative += cashFlows[year] ?? 0;
    if (cumulative >= 0) {
      const yearFlow = cashFlows[year] ?? 0;
      return yearFlow > 0 ? year - 1 + Math.abs(previous) / yearFlow : year;
    }
  }
  return null;
}

interface CoreFinancials {
  capex: InvestmentModelResult["capex"];
  capacity: InvestmentModelResult["capacity"];
  energy: InvestmentModelResult["energy"];
  revenue: InvestmentModelResult["revenue"];
  opex: InvestmentModelResult["opex"];
  profitability: InvestmentModelResult["profitability"];
  returns: { npvWan: number; irr: number | null; paybackYears: number | null; roi: number };
  cashFlows: number[];
}

function computeCore(a: InvestmentAssumptions): CoreFinancials {
  const dcCapacityKw = a.dcChargers * a.dcPowerKw;
  const acCapacityKw = a.acChargers * a.acPowerKw;
  const totalCapacityKw = dcCapacityKw + acCapacityKw;

  const dcKwh = dcCapacityKw * 8760 * (a.dcUtilizationPct / 100);
  const acKwh = acCapacityKw * 8760 * (a.acUtilizationPct / 100);
  const totalKwh = dcKwh + acKwh;

  const chargingRevenueWan = (totalKwh * (a.electricityPriceYuanPerKwh + a.serviceFeeYuanPerKwh)) / 10_000;
  const electricityCostWan = (totalKwh * a.electricityPriceYuanPerKwh) / 10_000;
  const serviceGrossProfitWan = (totalKwh * a.serviceFeeYuanPerKwh) / 10_000;

  const dcEquipmentWan = a.dcChargers * a.dcCapexWanPerUnit;
  const acEquipmentWan = a.acChargers * a.acCapexWanPerUnit;
  const totalCapexWan = dcEquipmentWan + acEquipmentWan + a.gridUpgradeWan + a.constructionWan + a.otherCapexWan;

  const platformFeeWan = serviceGrossProfitWan * (a.platformFeeRatePct / 100);
  const totalOpexWan =
    a.landRentWanPerYear + a.oandMWanPerYear + a.insuranceWanPerYear + platformFeeWan + a.otherOpexWanPerYear;
  const ebitdaWan = serviceGrossProfitWan + a.otherRevenueWanPerYear - totalOpexWan;

  const residualValueWan = totalCapexWan * (a.residualValueRatePct / 100);
  const depreciationWan = Math.max(0, (totalCapexWan - residualValueWan) / a.projectYears);
  const taxableIncomeWan = ebitdaWan - depreciationWan;
  const incomeTaxWan = taxableIncomeWan > 0 ? taxableIncomeWan * (a.taxRatePct / 100) : 0;
  const netIncomeWan = taxableIncomeWan - incomeTaxWan;
  const annualOperatingCashFlowWan = ebitdaWan - incomeTaxWan;

  const cashFlows: number[] = [-totalCapexWan];
  for (let year = 1; year <= a.projectYears; year += 1) {
    cashFlows.push(annualOperatingCashFlowWan + (year === a.projectYears ? residualValueWan : 0));
  }
  const npvWan = npv(a.discountRatePct / 100, cashFlows);
  const irrValue = irr(cashFlows);
  const payback = paybackYears(cashFlows);
  const netGainWan = cashFlows.reduce((sum, x) => sum + x, 0);
  const roi = totalCapexWan > 0 ? netGainWan / totalCapexWan : 0;

  return {
    capex: {
      dcEquipmentWan: round(dcEquipmentWan),
      acEquipmentWan: round(acEquipmentWan),
      gridUpgradeWan: round(a.gridUpgradeWan),
      constructionWan: round(a.constructionWan),
      otherCapexWan: round(a.otherCapexWan),
      totalWan: round(totalCapexWan),
    },
    capacity: {
      dcCapacityKw: round(dcCapacityKw),
      acCapacityKw: round(acCapacityKw),
      totalCapacityKw: round(totalCapacityKw),
    },
    energy: {
      dcKwh: round(dcKwh, 0),
      acKwh: round(acKwh, 0),
      totalKwh: round(totalKwh, 0),
    },
    revenue: {
      chargingRevenueWan: round(chargingRevenueWan),
      electricityCostWan: round(electricityCostWan),
      serviceGrossProfitWan: round(serviceGrossProfitWan),
      otherRevenueWan: round(a.otherRevenueWanPerYear),
    },
    opex: {
      landRentWan: round(a.landRentWanPerYear),
      oandMWan: round(a.oandMWanPerYear),
      insuranceWan: round(a.insuranceWanPerYear),
      platformFeeWan: round(platformFeeWan),
      otherOpexWan: round(a.otherOpexWanPerYear),
      totalWan: round(totalOpexWan),
    },
    profitability: {
      ebitdaWan: round(ebitdaWan),
      depreciationWan: round(depreciationWan),
      taxableIncomeWan: round(taxableIncomeWan),
      incomeTaxWan: round(incomeTaxWan),
      netIncomeWan: round(netIncomeWan),
      annualOperatingCashFlowWan: round(annualOperatingCashFlowWan),
      terminalResidualWan: round(residualValueWan),
      netGainWan: round(netGainWan),
    },
    returns: { npvWan: round(npvWan), irr: irrValue === null ? null : round(irrValue, 4), paybackYears: payback === null ? null : round(payback), roi: round(roi, 4) },
    cashFlows: cashFlows.map((x) => x),
  };
}

function scaleUtilization(a: InvestmentAssumptions, scale: number): InvestmentAssumptions {
  return {
    ...a,
    dcUtilizationPct: Math.min(100, a.dcUtilizationPct * scale),
    acUtilizationPct: Math.min(100, a.acUtilizationPct * scale),
  };
}

function findBreakEven(a: InvestmentAssumptions): InvestmentModelResult["returns"]["breakEven"] {
  const limits: number[] = [];
  if (a.dcUtilizationPct > 0) limits.push(100 / a.dcUtilizationPct);
  if (a.acUtilizationPct > 0) limits.push(100 / a.acUtilizationPct);
  if (limits.length === 0) return null;
  const maxScale = Math.min(...limits);
  const npvAt = (scale: number) => computeCore(scaleUtilization(a, scale)).returns.npvWan;
  if (npvAt(0) >= 0) {
    return { dcUtilizationPct: 0, acUtilizationPct: 0, utilizationScale: 0 };
  }
  if (npvAt(maxScale) < 0) return null;
  let lo = 0;
  let hi = maxScale;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (npvAt(mid) >= 0) hi = mid;
    else lo = mid;
  }
  const scale = (lo + hi) / 2;
  return {
    dcUtilizationPct: round(a.dcUtilizationPct * scale),
    acUtilizationPct: round(a.acUtilizationPct * scale),
    utilizationScale: round(scale, 4),
  };
}

function toScenarioRow(key: string, label: string, scale: number, a: InvestmentAssumptions): InvestmentScenarioRow {
  const scaled = scaleUtilization(a, scale);
  const core = computeCore(scaled);
  return {
    key,
    label,
    utilizationScale: round(scale, 3),
    dcUtilizationPct: round(scaled.dcUtilizationPct),
    acUtilizationPct: round(scaled.acUtilizationPct),
    totalEnergyKwh: core.energy.totalKwh,
    serviceGrossProfitWan: core.revenue.serviceGrossProfitWan,
    ebitdaWan: core.profitability.ebitdaWan,
    npvWan: core.returns.npvWan,
    irr: core.returns.irr,
    paybackYears: core.returns.paybackYears,
  };
}

function toSensitivityRow(
  key: string,
  label: string,
  change: string,
  baseNpv: number,
  a: InvestmentAssumptions,
  mutated: InvestmentAssumptions,
): InvestmentSensitivityRow {
  const core = computeCore(mutated);
  return {
    key,
    label,
    change,
    npvWan: core.returns.npvWan,
    npvDeltaWan: round(core.returns.npvWan - baseNpv),
    irr: core.returns.irr,
    paybackYears: core.returns.paybackYears,
  };
}

function scaleCapex(a: InvestmentAssumptions, factor: number): InvestmentAssumptions {
  return {
    ...a,
    dcCapexWanPerUnit: a.dcCapexWanPerUnit * factor,
    acCapexWanPerUnit: a.acCapexWanPerUnit * factor,
    gridUpgradeWan: a.gridUpgradeWan * factor,
    constructionWan: a.constructionWan * factor,
    otherCapexWan: a.otherCapexWan * factor,
  };
}

export function computeInvestmentModel(input: InvestmentModelInput = {}): InvestmentModelResult {
  const parsed = investmentAssumptionsSchema.parse(input.assumptions ?? {});
  const a = parsed;
  const core = computeCore(a);
  const breakEven = findBreakEven(a);
  const baseNpv = core.returns.npvWan;

  const scenarios = [
    toScenarioRow("conservative", "保守（利用率 -30%）", 0.7, a),
    toScenarioRow("base", "基准", 1, a),
    toScenarioRow("optimistic", "乐观（利用率 +30%）", 1.3, a),
  ];

  const sensitivity = [
    toSensitivityRow("util_low", "利用率", "-20%", baseNpv, a, scaleUtilization(a, 0.8)),
    toSensitivityRow("util_high", "利用率", "+20%", baseNpv, a, scaleUtilization(a, 1.2)),
    toSensitivityRow("fee_low", "服务费", "-10%", baseNpv, a, { ...a, serviceFeeYuanPerKwh: a.serviceFeeYuanPerKwh * 0.9 }),
    toSensitivityRow("fee_high", "服务费", "+10%", baseNpv, a, { ...a, serviceFeeYuanPerKwh: a.serviceFeeYuanPerKwh * 1.1 }),
    toSensitivityRow("capex_low", "总投资", "-15%", baseNpv, a, scaleCapex(a, 0.85)),
    toSensitivityRow("capex_high", "总投资", "+15%", baseNpv, a, scaleCapex(a, 1.15)),
  ];

  const feasibility = input.feasibility ?? null;
  const warnings: InvestmentWarning[] = [];
  if (feasibility?.powerCapacityOk === false) {
    warnings.push({ level: "high", code: "POWER_CAPACITY", message: "电力容量台账为不可行：需先完成增容或更换场址，投资测算不改变该一票否决结论。" });
  }
  if (feasibility?.fireCompliant === false) {
    warnings.push({ level: "high", code: "FIRE_COMPLIANCE", message: "消防台账为不合规：需先完成消防整改或重新评估场址。" });
  }
  if (feasibility?.landLeaseYears != null && feasibility.landLeaseYears < a.projectYears) {
    warnings.push({
      level: "high",
      code: "LEASE_SHORTER_THAN_PROJECT",
      message: `土地租期 ${feasibility.landLeaseYears} 年短于测算期 ${a.projectYears} 年：回收期与残值假设不可直接套用。`,
    });
  }
  if (
    !feasibility ||
    feasibility.powerCapacityOk == null ||
    feasibility.landLeaseYears == null ||
    feasibility.fireCompliant == null
  ) {
    warnings.push({
      level: "medium",
      code: "FEASIBILITY_UNVERIFIED",
      message: "可行性台账尚未完全核实（电力/土地/消防）：当前结果是桌面测算，需现场踏勘确认。",
    });
  }
  if (input.dataCompleteness != null && input.dataCompleteness < 0.6) {
    warnings.push({
      level: "medium",
      code: "LOW_DATA_COMPLETENESS",
      message: `空间数据完整度 ${(input.dataCompleteness * 100).toFixed(0)}% 偏低：需求与竞争判断可信度有限。`,
    });
  }
  if (core.returns.paybackYears == null) {
    warnings.push({ level: "high", code: "NO_PAYBACK", message: "在测算期内无法回收初始投资：当前假设下项目现金流为负或回收期超过测算期。" });
  }
  if (core.returns.npvWan < 0) {
    warnings.push({ level: "high", code: "NEGATIVE_NPV", message: `NPV 为负（${core.returns.npvWan.toFixed(2)} 万元）：未达到设定的资金成本/门槛收益率。` });
  } else if (core.returns.irr != null && core.returns.irr < a.discountRatePct / 100) {
    warnings.push({ level: "medium", code: "IRR_BELOW_HURDLE", message: `IRR ${(core.returns.irr * 100).toFixed(1)}% 低于门槛收益率 ${a.discountRatePct}%：项目在财务上不具吸引力。` });
  }
  if (core.returns.irr == null) {
    warnings.push({ level: "high", code: "NO_IRR", message: "当前现金流无法计算 IRR（可能全程无法回收投资）。" });
  }
  if (breakEven == null) {
    warnings.push({
      level: "medium",
      code: "NO_BREAKEVEN",
      message: "即使设备利用率达到 100%，在给定服务费与成本假设下也无法达到 NPV=0。",
    });
  }
  warnings.push({
    level: "info",
    code: "ASSUMPTIONS_NOT_OBSERVED",
    message: "本测算使用输入/默认的行业示意假设（利用率、服务费、成本等），不是现场经营数据；需以踏勘、报价和真实订单校准。",
  });

  const cashFlowRows: InvestmentCashFlowRow[] = [];
  let cumulative = 0;
  core.cashFlows.forEach((cf, year) => {
    cumulative += cf;
    cashFlowRows.push({ year, cashFlowWan: round(cf), cumulativeWan: round(cumulative) });
  });

  return {
    modelVersion: INVESTMENT_MODEL_VERSION,
    generatedAt: new Date().toISOString(),
    assumptions: a,
    context: {
      candidateId: input.candidateId ?? null,
      candidateName: input.candidateName ?? null,
      cityKey: input.cityKey ?? null,
      feasibility,
      dataCompleteness: input.dataCompleteness ?? null,
      nearestChargingM: input.nearestChargingM ?? null,
      chargingWithin500: input.chargingWithin500 ?? null,
    },
    capex: core.capex,
    capacity: core.capacity,
    energy: core.energy,
    revenue: core.revenue,
    opex: core.opex,
    profitability: core.profitability,
    returns: {
      npvWan: core.returns.npvWan,
      irr: core.returns.irr,
      paybackYears: core.returns.paybackYears,
      roi: core.returns.roi,
      breakEven,
    },
    cashFlows: cashFlowRows,
    scenarios,
    sensitivity,
    warnings,
    disclaimer: INVESTMENT_DISCLAIMER,
  };
}
