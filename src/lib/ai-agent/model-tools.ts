/**
 * 暴露给大模型的工具协议（OpenAI tools 格式）。
 *
 * 安全边界：
 * - 不含 cityAdcode：城市由服务端从当前城市上下文注入，模型无法跨城；
 * - 参数仅允许业务字段，additionalProperties=false；
 * - 模型只能看到这些只读工具；生成报告/写库由服务端在模型结束后执行。
 */
import type { ToolName } from "@/lib/ai-agent/tools";

export interface ModelToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

const empty = { type: "object", properties: {}, additionalProperties: false } as const;

function obj(props: Record<string, unknown>): Record<string, unknown> {
  return { type: "object", properties: props, additionalProperties: false };
}

export const MODEL_TOOLS: ModelToolDef[] = [
  {
    type: "function",
    function: {
      name: "get_city_dataset",
      description: "获取当前城市的城市数据集状态：记录数、类别完整度、缺失类别、最后采集时间。开始分析前先调用。",
      parameters: empty,
    },
  },
  {
    type: "function",
    function: {
      name: "get_city_data_quality",
      description: "评估当前城市需求 POI 的空间代表性、重复设施与数据风险。数据是否足够做推荐必须参考此结果。",
      parameters: empty,
    },
  },
  {
    type: "function",
    function: {
      name: "get_city_facilities",
      description: "获取当前城市充电设施数量、来源与样本（最多 50 条）。",
      parameters: obj({ limit: { type: "integer", minimum: 1, maximum: 50, description: "样本数量" } }),
    },
  },
  {
    type: "function",
    function: {
      name: "get_city_pois",
      description: "按类别统计当前城市需求 POI（住宅/办公/商业/交通/消费/教育/运动/停车/加油站）。",
      parameters: empty,
    },
  },
  {
    type: "function",
    function: {
      name: "get_city_statistics",
      description: "获取当前城市设施/候选/数据集完整度综合统计。",
      parameters: empty,
    },
  },
  {
    type: "function",
    function: {
      name: "analyze_coverage",
      description: "调用 V2.4 多半径覆盖分析（并集覆盖/重叠/未覆盖）。返回各半径覆盖率与面积，不返回收益。",
      parameters: obj({
        radii: { type: "array", items: { type: "integer", minimum: 200, maximum: 3000 }, maxItems: 5, description: "半径档位（米）" },
        gridM: { type: "integer", minimum: 250, maximum: 2000, description: "格网边长（米）" },
      }),
    },
  },
  {
    type: "function",
    function: {
      name: "analyze_density",
      description: "调用 V2.4 需求密度分析（POI 类别加权）。可指定类别以匹配住宅/商业/枢纽等策略。",
      parameters: obj({
        gridM: { type: "integer", minimum: 250, maximum: 2000 },
        categories: { type: "array", items: { type: "string" }, maxItems: 9, description: "需求类别 key" },
      }),
    },
  },
  {
    type: "function",
    function: {
      name: "analyze_competition",
      description: "调用 V2.4 竞争设施分析（多半径设施数/密度/最近站/重叠）。",
      parameters: obj({
        radii: { type: "array", items: { type: "integer", minimum: 200, maximum: 3000 }, maxItems: 5 },
        lng: { type: "number", minimum: -180, maximum: 180 },
        lat: { type: "number", minimum: -90, maximum: 90 },
      }),
    },
  },
  {
    type: "function",
    function: {
      name: "analyze_blindspots",
      description: "调用 V2.4 服务盲区分析（高/中/低/数据不足）。数据不足必须保留，不得当作低潜力。",
      parameters: obj({
        radiusM: { type: "integer", minimum: 200, maximum: 3000 },
        gridM: { type: "integer", minimum: 250, maximum: 2000 },
      }),
    },
  },
  {
    type: "function",
    function: {
      name: "analyze_opportunities",
      description: "调用 V2.4 投资机会评分（需求/供给缺口/竞争/完整度）。评分仅空间代理，不是收益预测。",
      parameters: obj({
        radiusM: { type: "integer", minimum: 200, maximum: 3000 },
        gridM: { type: "integer", minimum: 250, maximum: 2000 },
      }),
    },
  },
  {
    type: "function",
    function: {
      name: "search_candidate_areas",
      description: "从机会分析结果中筛选候选区域。必须先调用 analyze_opportunities。数量不足时如实返回更少，不凑数。",
      parameters: obj({
        count: { type: "integer", minimum: 1, maximum: 10 },
        minScore: { type: "number", minimum: 0, maximum: 100 },
      }),
    },
  },
  {
    type: "function",
    function: {
      name: "get_candidate_details",
      description: "获取已筛选候选区域的详细指标、优势、风险与调查建议。",
      parameters: empty,
    },
  },
  {
    type: "function",
    function: {
      name: "compare_candidate_areas",
      description: "对候选区域做横向比较并给出推荐。缺候选时调用会失败。",
      parameters: empty,
    },
  },
  {
    type: "function",
    function: {
      name: "get_candidate_risks",
      description: "获取候选区域风险与待调查事项。",
      parameters: empty,
    },
  },
];

export const MODEL_TOOL_NAMES = new Set(MODEL_TOOLS.map((t) => t.function.name));

/** 模型工具名 → 内部工具名（两者当前同名，保留映射便于未来隔离）。 */
export function toRegistryToolName(name: string): ToolName | null {
  return MODEL_TOOL_NAMES.has(name) ? (name as ToolName) : null;
}
