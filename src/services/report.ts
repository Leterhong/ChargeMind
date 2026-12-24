import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { MODEL_VERSION } from "@/services/decision-engine";
import { requireCity } from "@/lib/city";
import { buildEvidenceChain, dimensionLegend, flattenEvidence, type EvidenceChain } from "@/services/evidence";

/**
 * 专业决策报告生成与导出。
 *
 * 报告正文全部由库内真实记录与证据链拼装，不含任何 AI 生成段落；
 * 导出为自包含 HTML（内联样式 + 打印样式），可直接浏览器打印为 PDF。
 */

export interface ReportSection {
  heading: string;
  body: string;
  /** 表格型内容的表头（可选） */
  table?: { headers: string[]; rows: string[][] };
  /** 该节的证据/口径提示 */
  note?: string;
}

export interface ReportContent {
  modelVersion: string;
  generatedAt: string;
  city: { key: string; name: string; adcode: string };
  candidate: { id: string; name: string; lng: number; lat: number; status: string } | null;
  sections: ReportSection[];
  evidence: EvidenceChain | null;
  legend: ReturnType<typeof dimensionLegend>;
  missing: Array<{ item: string; reason: string; impact: string }>;
  dataSources: string[];
  disclaimer: string;
}

const DISCLAIMER =
  "本报告由 ChargeMind 依据库内真实数据与确定性评分引擎自动生成；" +
  "评分权重与标准化阈值为演示口径，未经业务验证；" +
  "竞品为站点级口径（不含枪数、功率、价格、利用率）；" +
  "直线距离不等于驾车可达性；缺失数据一律标注为不可评估，不做默认填充。";

export async function buildReportContent(opts: { candidateId?: string; title: string; cityKey: string }): Promise<ReportContent> {
  const city = await requireCity(opts.cityKey);
  const cityInfo = { key: city.adcode, name: city.name, adcode: city.adcode };
  const snapshot = await prisma.supplySnapshot.findFirst({
    where: { cityKey: opts.cityKey },
    orderBy: { collectedAt: "desc" },
  });

  if (!opts.candidateId) {
    // 区域级报告：只汇总**当前城市**确实存在的记录，不虚构候选结论
    const [candidateCount, poiCount, scoredCount] = await Promise.all([
      prisma.candidate.count({ where: { cityKey: opts.cityKey } }),
      prisma.poi.count({ where: { cityKey: opts.cityKey } }),
      prisma.decisionScore.count({ where: { candidate: { cityKey: opts.cityKey } } }),
    ]);
    return {
      modelVersion: MODEL_VERSION,
      generatedAt: new Date().toISOString(),
      city: cityInfo,
      candidate: null,
      sections: [
        { heading: "报告范围", body: `${city.name}区域级供给与决策现状汇总（未指定具体候选点）`, note: "报告已绑定城市，不包含其他城市数据" },
        {
          heading: "库内数据规模（本城）",
          body: `候选点 ${candidateCount} 个；POI 记录 ${poiCount} 条；六维评分记录 ${scoredCount} 条。`,
          note: "以上为当前城市数据库实际计数，非估算值。",
        },
        {
          heading: "供给背景",
          body: snapshot ? `${snapshot.areaName}（半径 ${snapshot.radiusM}m）：${JSON.stringify(snapshot.categoryCounts)}。${snapshot.note ?? ""}` : "本城暂无供给快照。",
          note: snapshot ? `快照采集于 ${snapshot.collectedAt.toISOString()}` : undefined,
        },
        { heading: "建议下一步", body: "在智能选址页对具体候选执行六维评分后，可生成含完整证据链的候选级决策报告。" },
      ],
      evidence: null,
      legend: dimensionLegend(),
      missing: [{ item: "候选级证据链", reason: "本次未指定候选点", impact: "报告不含评分结论与证据链" }],
      dataSources: ["db_candidates", "db_poi", "db_decision_scores", "db_supply_snapshot"],
      disclaimer: DISCLAIMER,
    };
  }

  const chain = await buildEvidenceChain(opts.candidateId);
  const candidate = await prisma.candidate.findUnique({
    where: { id: opts.candidateId },
    include: { metricsSnapshot: true, decisionScores: { orderBy: { createdAt: "desc" }, take: 1 } },
  });
  if (!candidate) throw Errors.notFound("候选点");
  if (candidate.cityKey !== opts.cityKey) {
    throw Errors.invalid(`候选点不属于当前城市（${opts.cityKey}），拒绝生成跨城报告`);
  }

  const score = candidate.decisionScores[0] ?? null;
  const flat = flattenEvidence(chain);
  const legend = dimensionLegend();

  const sections: ReportSection[] = [
    {
      heading: "一、评审对象与数据口径",
      body:
        `城市：${city.name}（adcode ${city.adcode}）。候选点「${candidate.name}」（GCJ02 ${candidate.lng.toFixed(6)}, ${candidate.lat.toFixed(6)}），状态 ${candidate.status}。` +
        `评分模型 ${chain.modelVersion}，评分时间 ${chain.scoredAt ?? "未评分"}。` +
        `数据完整度 ${chain.evaluableWeight !== null ? `${Math.round(chain.evaluableWeight * 100)}%` : "—"}（${chain.completenessBasis}）。`,
      note: "完整度 = 可评估维度权重占比；缺失维度不计分，不做默认填充。",
    },
    {
      heading: "二、评分结论",
      body: score
        ? `综合得分 ${score.total}（排名 ${score.rank ?? "—"}；批次 ${score.batchId ?? "—"}）。` +
          `有效权重和 ${Object.values(score.weights as unknown as Record<string, number>).reduce((s, w) => s + w, 0).toFixed(4)}` +
          `${chain.weightsNormalized ? "（已归一为 100%）" : ""}。`
        : "该候选暂无评分记录，无法给出结论。请先在智能选址页执行评分。",
      note: "总分 = Σ(可评估维度分 × 归一权重) / Σ(可评估维度权重)。",
    },
  ];

  if (chain.nodes.length > 0) {
    sections.push({
      heading: "三、证据链（结论 → 维度 → 原始指标 → 来源）",
      body: `共 ${flat.length} 个证据节点，逐级可回溯；每条均标注来源与采集时间。`,
      table: {
        headers: ["层级", "内容", "取值", "来源", "采集时间"],
        rows: flat.map((f) => [f.level, f.label, f.value, f.source, f.collectedAt]),
      },
      note: "来源标识含义：amap_webservice:* = 高德实时接口；db_poi_sample = 库内真实样本；decision_engine:* = 确定性引擎计算。",
    });
  }

  sections.push({
    heading: "四、评分模型与公式",
    body: "六维定义、默认权重与标准化公式如下；运行时权重按 DIMENSIONS 顺序归一，保证权重和恒为 100%。",
    table: {
      headers: ["维度", "默认权重", "标准化公式", "阈值/口径"],
      rows: legend.map((l) => [l.label, `${Math.round(l.defaultWeight * 100)}%`, l.formula, l.threshold]),
    },
  });

  sections.push({
    heading: "五、缺失数据与局限",
    body: chain.missing.length > 0 ? `本次共 ${chain.missing.length} 项数据缺失，逐项说明如下。` : "本次未发现数据缺失项。",
    table:
      chain.missing.length > 0
        ? {
            headers: ["缺失项", "原因", "影响"],
            rows: chain.missing.map((m) => [m.item, m.reason, m.impact]),
          }
        : undefined,
    note: "缺失项不参与计分，也不被当作 0 或满分；这会使结论强度下降，需在决策时显式考虑。",
  });

  if (chain.apiCalls.length > 0) {
    sections.push({
      heading: "六、上游取数记录",
      body: `列出最近 ${chain.apiCalls.length} 条高德接口调用记录，用于核验数据来源真实性（参数不含 Key）。`,
      table: {
        headers: ["接口", "状态", "infocode", "结果数", "耗时(ms)", "时间"],
        rows: chain.apiCalls.slice(0, 15).map((a) => [
          a.endpoint,
          a.status,
          a.infocode ?? "—",
          a.count === null ? "—" : String(a.count),
          a.durationMs === null ? "—" : String(a.durationMs),
          a.createdAt,
        ]),
      },
    });
  }

  sections.push({
    heading: "七、待人工确认事项",
    body:
      "以下内容无法由开放平台数据推出，必须现场踏勘或由业务方确认后方可进入投资决策：" +
      "1) 电力容量与增容成本；2) 用地性质、租期与租金；3) 消防间距与验收要求；" +
      "4) 竞品枪数、功率、价格与利用率；5) 实际车流与排队情况。",
  });

  return {
    modelVersion: chain.modelVersion,
    generatedAt: new Date().toISOString(),
    city: cityInfo,
    candidate: { id: candidate.id, name: candidate.name, lng: candidate.lng, lat: candidate.lat, status: candidate.status },
    sections,
    evidence: chain,
    legend,
    missing: chain.missing,
    dataSources: ["db_decision_scores", "db_candidate_metrics", "db_feasibility_records", "db_api_call_logs", "db_supply_snapshot"],
    disclaimer: DISCLAIMER,
  };
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ESC[c] ?? c);
}

/** 自包含 HTML 导出（含打印样式），可直接打印为 PDF。 */
export function renderReportHtml(title: string, content: ReportContent): string {
  const table = (t: { headers: string[]; rows: string[][] }) => `
    <table>
      <thead><tr>${t.headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${t.rows
        .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody>
    </table>`;

  const sections = content.sections
    .map(
      (s) => `
    <section>
      <h2>${esc(s.heading)}</h2>
      <p>${esc(s.body)}</p>
      ${s.table ? table(s.table) : ""}
      ${s.note ? `<p class="note">口径提示：${esc(s.note)}</p>` : ""}
    </section>`,
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 40px; font-family: -apple-system, "Noto Sans SC Variable", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif; color: #0b1930; background: #fff; line-height: 1.65; font-size: 13.5px; }
  h1 { font-size: 22px; margin: 0 0 6px; letter-spacing: .2px; }
  .meta { color: #5f6f87; font-size: 12px; margin-bottom: 22px; border-bottom: 1px solid #e5e9f0; padding-bottom: 12px; }
  section { margin-bottom: 22px; }
  h2 { font-size: 15px; margin: 0 0 8px; padding-left: 9px; border-left: 3px solid #1f4bff; }
  p { margin: 6px 0; }
  .note { color: #5f6f87; font-size: 12px; background: #f5f7fa; padding: 8px 10px; border-radius: 6px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 12px; }
  th, td { border: 1px solid #e5e9f0; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f5f7fa; font-weight: 600; white-space: nowrap; }
  tbody tr:nth-child(even) td { background: #fafbfc; }
  .disclaimer { margin-top: 26px; padding: 10px 12px; border-radius: 6px; background: #fff8e6; border: 1px solid #f0d9a8; font-size: 11.5px; color: #7a5c00; }
  @media print {
    body { padding: 0; font-size: 12px; }
    section { break-inside: avoid; }
    table { break-inside: auto; }
    tr { break-inside: avoid; }
    thead { display: table-header-group; }
  }
  @page { size: A4; margin: 16mm 14mm; }
</style></head>
<body>
  <h1>${esc(title)}</h1>
  <div class="meta">
    模型版本 ${esc(content.modelVersion)} ·
    生成时间 ${esc(content.generatedAt)} ·
    ${content.candidate ? `候选 ${esc(content.candidate.name)}（${content.candidate.lng.toFixed(6)}, ${content.candidate.lat.toFixed(6)}）` : "区域级报告"}
  </div>
  ${sections}
  <div class="disclaimer">${esc(content.disclaimer)}</div>
</body></html>`;
}
