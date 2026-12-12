import { z } from "zod";
import { ok, handleApiError } from "@/lib/errors";
import { computeDimensions, scoreWithWeights, DEFAULT_WEIGHTS, type Weights, type MetricsSnapshot } from "@/services/decision-engine";

export const dynamic = "force-dynamic";

/**
 * 三个业务推演场景。
 * 输入指标为显式构造的模拟数据（isSimulated=true 强制标注），
 * 评分计算复用与真实链路完全相同的确定性引擎——推演展示的是"引擎在该输入下的行为"，
 * 不冒充真实地块评估结论。
 */

interface ScenarioDef {
  key: string;
  name: string;
  description: string;
  weights: Weights;
  candidates: Array<{ name: string; metrics: MetricsSnapshot; access: Array<{ anchorName: string; drivingDistanceM: number; drivingDurationS: number }> | null; feasibility: { powerCapacityOk: boolean | null; landLeaseYears: number | null; fireCompliant: boolean | null } | null }>;
}

const SIM_TIME = "simulated";

function simMetrics(rings: Record<string, number>, nearest: number | null, within500: number): MetricsSnapshot {
  return {
    rings1km: Object.fromEntries(Object.entries(rings).map(([k, v]) => [k, { records: v, subjects: v }])),
    nearestChargingM: nearest,
    chargingWithin500: within500,
    computedAt: SIM_TIME,
    sources: ["SIMULATED_INPUT"],
  };
}

const SCENARIOS: ScenarioDef[] = [
  {
    key: "commercial_center",
    name: "商业中心充电站布局",
    description: "模拟推演：两个商圈候选，A 商业密集但竞争激烈，B 商业稍弱但覆盖缺口大。权重向商业场景与需求倾斜。",
    weights: { ...DEFAULT_WEIGHTS, commercial: 0.2, demand: 0.3, coverage: 0.15, competition: 0.15, accessibility: 0.1, feasibility: 0.1 },
    candidates: [
      {
        name: "模拟候选A·核心商圈",
        metrics: simMetrics({ residential: 8, office: 15, mall: 6, consumption: 20, charging_station: 5 }, 180, 4),
        access: [{ anchorName: "模拟地铁站", drivingDistanceM: 900, drivingDurationS: 300 }],
        feasibility: { powerCapacityOk: true, landLeaseYears: 8, fireCompliant: true },
      },
      {
        name: "模拟候选B·商圈边缘",
        metrics: simMetrics({ residential: 12, office: 8, mall: 2, consumption: 10, charging_station: 1 }, 1400, 0),
        access: [{ anchorName: "模拟地铁站", drivingDistanceM: 2100, drivingDurationS: 720 }],
        feasibility: { powerCapacityOk: true, landLeaseYears: 6, fireCompliant: true },
      },
    ],
  },
  {
    key: "residential_supplement",
    name: "居住区充电设施补充",
    description: "模拟推演：老旧小区密集区 vs 新建商品房区。权重向潜在需求与覆盖缺口倾斜；新建区可行性台账未回填（演示缺失不默认满分）。",
    weights: { ...DEFAULT_WEIGHTS, demand: 0.35, coverage: 0.3, competition: 0.1, accessibility: 0.1, commercial: 0.05, feasibility: 0.1 },
    candidates: [
      {
        name: "模拟候选C·老旧小区片区",
        metrics: simMetrics({ residential: 30, office: 2, mall: 1, consumption: 6, charging_station: 1 }, 1100, 0),
        access: [{ anchorName: "模拟社区中心", drivingDistanceM: 600, drivingDurationS: 240 }],
        feasibility: { powerCapacityOk: false, landLeaseYears: 6, fireCompliant: true },
      },
      {
        name: "模拟候选D·新建商品房片区",
        metrics: simMetrics({ residential: 18, office: 4, mall: 2, consumption: 8, charging_station: 2 }, 700, 1),
        access: null,
        feasibility: null,
      },
    ],
  },
  {
    key: "transit_hub",
    name: "城市交通枢纽充电设施布局",
    description: "模拟推演：枢纽旁高密度快充 vs 外围停车场慢充。权重向可达性与需求倾斜；演示硬约束一票否决（消防不合规记0分）。",
    weights: { ...DEFAULT_WEIGHTS, accessibility: 0.3, demand: 0.3, coverage: 0.1, competition: 0.1, commercial: 0.05, feasibility: 0.15 },
    candidates: [
      {
        name: "模拟候选E·枢纽站前广场",
        metrics: simMetrics({ residential: 5, office: 10, mall: 3, consumption: 15, charging_station: 6 }, 120, 6),
        access: [{ anchorName: "模拟高铁站", drivingDistanceM: 400, drivingDurationS: 180 }],
        feasibility: { powerCapacityOk: true, landLeaseYears: 10, fireCompliant: true },
      },
      {
        name: "模拟候选F·外围换乘停车场",
        metrics: simMetrics({ residential: 10, office: 3, mall: 0, consumption: 4, charging_station: 0 }, 2500, 0),
        access: [{ anchorName: "模拟高铁站", drivingDistanceM: 3200, drivingDurationS: 900 }],
        feasibility: { powerCapacityOk: true, landLeaseYears: 7, fireCompliant: false },
      },
    ],
  },
];

const schema = z.object({ scenario: z.enum(["commercial_center", "residential_supplement", "transit_hub"]) });

export async function POST(req: Request) {
  try {
    const body = schema.parse(await req.json());
    const sc = SCENARIOS.find((s) => s.key === body.scenario)!;
    const results = sc.candidates.map((c, i) => {
      const dims = computeDimensions({ candidateId: `sim-${sc.key}-${i}`, metrics: c.metrics, access: c.access, feasibility: c.feasibility });
      const out = scoreWithWeights(dims, sc.weights);
      return { name: c.name, total: out.total, evaluableWeight: out.evaluableWeight, dimensions: dims };
    });
    results.sort((a, b) => b.total - a.total);
    return ok({
      scenario: { key: sc.key, name: sc.name, description: sc.description },
      isSimulated: true,
      simulationNotice: "⚠ 模拟推演：输入指标为构造数据，非真实地块评估；评分引擎与真实链路一致（six_dim_v1 确定性计算）",
      weights: sc.weights,
      results: results.map((r, i) => ({ ...r, rank: i + 1 })),
    });
  } catch (e) {
    return handleApiError(e, "decision.scenario");
  }
}

export async function GET() {
  return ok({ scenarios: SCENARIOS.map((s) => ({ key: s.key, name: s.name, description: s.description })), isSimulated: true });
}