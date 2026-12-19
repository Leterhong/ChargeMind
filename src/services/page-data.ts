import { prisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";
import { getCityStatus } from "@/services/city-status";
import { resolveCity } from "@/lib/city";
import { dedupeCandidatesForDisplay } from "@/services/candidate-display";

/**
 * 服务端页面公共配置（不含任何服务端密钥）。
 * JSAPI Key 优先读取设置页保存的运行时配置，回落构建期环境变量。
 */
export async function getPageConfig() {
  const env = getServerEnv();
  const jsapi = await getAmapJsapiSetting();
  return {
    jsapiKey: jsapi.key,
    securityCode: jsapi.securityCode,
    jsapiSource: jsapi.source,
    webserviceConfigured: Boolean(env.AMAP_WEBSERVICE_KEY),
  };
}

/** POI 列表（**按城市过滤**，V2.2 城市隔离） */
export async function getPois(cityKey: string) {
  const pois = await prisma.poi.findMany({ where: { cityKey }, orderBy: { category: "asc" } });
  return pois.map((p) => {
    const raw = p.rawPayload && typeof p.rawPayload === "object" ? (p.rawPayload as { address?: unknown }) : null;
    const rawAddress = typeof raw?.address === "string"
      ? raw.address
      : Array.isArray(raw?.address)
        ? raw.address.filter((part): part is string => typeof part === "string").join(" ")
        : null;
    return {
      id: p.id,
      name: p.name,
      category: p.category,
      lng: p.lng,
      lat: p.lat,
      adcode: p.adcode,
      cityKey: p.cityKey,
      source: p.source,
      address: p.address ?? rawAddress ?? null,
    };
  });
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
