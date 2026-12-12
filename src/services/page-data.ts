import { prisma } from "@/lib/prisma";
import { getServerEnv, getAmapClientConfig } from "@/lib/env";

/** 服务端页面公共配置（不含任何密钥值） */
export async function getPageConfig() {
  const env = getServerEnv();
  const jsapi = getAmapClientConfig();
  return { jsapiKey: jsapi.key, securityCode: jsapi.securityCode, webserviceConfigured: Boolean(env.AMAP_WEBSERVICE_KEY) };
}

export async function getPois() {
  const pois = await prisma.poi.findMany({ orderBy: { category: "asc" } });
  return pois.map((p) => ({ id: p.id, name: p.name, category: p.category, lng: p.lng, lat: p.lat, adcode: p.adcode, source: p.source }));
}

export async function getCandidates() {
  const cs = await prisma.candidate.findMany({ orderBy: { createdAt: "asc" } });
  return cs.map((c) => ({ id: c.id, name: c.name, lng: c.lng, lat: c.lat, status: c.status, note: c.note, createdAt: c.createdAt.toISOString() }));
}