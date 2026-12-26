import { prisma } from "@/lib/prisma";
import { currentOwnerKey } from "@/lib/visitor";
import { getAmapJsapiSettingForOwner, getAmapWebServiceKeyForOwner } from "@/services/user-amap-settings";
import { getCityStatus } from "@/services/city-status";
import { resolveCity } from "@/lib/city";
import { dedupeCandidatesForDisplay } from "@/services/candidate-display";

/**
 * 服务端页面公共配置（不含任何服务端密钥）。
 * JSAPI Key 优先读取设置页保存的运行时配置，回落构建期环境变量。
 */
export async function getPageConfig() {
  const ownerKey = await currentOwnerKey();
  const [jsapi, web] = await Promise.all([
    getAmapJsapiSettingForOwner(ownerKey),
    getAmapWebServiceKeyForOwner(ownerKey),
  ]);
  return {
    jsapiKey: jsapi.key,
    securityCode: jsapi.securityCode,
    jsapiSource: jsapi.source,
    webserviceConfigured: web.source !== "none",
  };
}

/**
 * 智能选址的初始地图数据（按城市过滤）。
 * 全城可能有三万条 POI，不能把全部点作为 RSC props 或一次性创建数万个地图覆盖物：
 * 页面只接收每类最多 200 个确定性的均匀样本 + 各类真实总数；需求代理在服务端按全量计算。
 */
export async function getSiteSelectionPois(cityKey: string, samplePerCategory = 200) {
  const rows = await prisma.poi.findMany({
    where: { cityKey },
    orderBy: { id: "asc" },
    select: { id: true, name: true, category: true, lng: true, lat: true, adcode: true, source: true },
  });
  const grouped = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = grouped.get(row.category);
    if (list) list.push(row);
    else grouped.set(row.category, [row]);
  }
  const counts: Record<string, number> = {};
  const sample: Array<(typeof rows)[number]> = [];
  for (const [category, list] of grouped) {
    counts[category] = list.length;
    if (list.length <= samplePerCategory) {
      sample.push(...list);
      continue;
    }
    const step = list.length / samplePerCategory;
    for (let i = 0; i < samplePerCategory; i += 1) sample.push(list[Math.floor(i * step)]!);
  }
  return { counts, sample, total: rows.length };
}

/**
 * 候选点列表（**按城市过滤**），并附带最近一次六维评分与完整度，
 * 供工作台直接展示评估状态（V2.2 M5）。
 */
export async function getCandidates(cityKey: string) {
  const cs = await prisma.candidate.findMany({
    where: { cityKey },
    orderBy: { createdAt: "asc" },
    include: {
      decisionScores: { orderBy: { createdAt: "desc" }, take: 1 },
      metricsSnapshot: { select: { completeness: true, computedAt: true } },
    },
  });
  const rows = cs.map((c) => {
    const score = c.decisionScores[0] ?? null;
    return {
      id: c.id,
      name: c.name,
      lng: c.lng,
      lat: c.lat,
      cityKey: c.cityKey,
      adcode: c.adcode,
      address: c.address,
      status: c.status,
      note: c.note,
      createdAt: c.createdAt.toISOString(),
      latestScore: score ? { total: score.total, rank: score.rank, model: score.model, createdAt: score.createdAt.toISOString() } : null,
      dataCompleteness: c.metricsSnapshot?.completeness ?? null,
      metricsComputedAt: c.metricsSnapshot?.computedAt.toISOString() ?? null,
    };
  });
  return dedupeCandidatesForDisplay(rows).items;
}

/** 页面所需的城市上下文（城市定义 + 数据到位情况；区划缺失时降级为可渲染状态，不 500） */
export async function getCityContext(cityKey: string) {
  const city = await resolveCity(cityKey);
  const status = await getCityStatus(cityKey);
  if (!city) {
    return {
      city: {
        adcode: cityKey,
        name: cityKey,
        shortName: cityKey,
        level: "city",
        center: null,
        zoom: 11,
        provinceAdcode: null,
        provinceName: null,
        dataConfidence: "full",
        unsupportedReason: null,
      },
      status,
    };
  }
  return { city, status };
}
