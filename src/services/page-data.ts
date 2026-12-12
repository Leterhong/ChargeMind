import { prisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { getAmapJsapiSetting } from "@/services/app-settings";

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

export async function getPois() {
  const pois = await prisma.poi.findMany({ orderBy: { category: "asc" } });
  return pois.map((p) => ({ id: p.id, name: p.name, category: p.category, lng: p.lng, lat: p.lat, adcode: p.adcode, source: p.source }));
}

export async function getCandidates() {
  const cs = await prisma.candidate.findMany({ orderBy: { createdAt: "asc" } });
  return cs.map((c) => ({ id: c.id, name: c.name, lng: c.lng, lat: c.lat, status: c.status, note: c.note, createdAt: c.createdAt.toISOString() }));
}