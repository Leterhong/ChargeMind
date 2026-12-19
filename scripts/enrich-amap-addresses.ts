/**
 * 高德逆地理编码补全脚本（运营工具，不在应用启动时自动执行）。
 *
 * 用法（容器内）：
 *   npx tsx scripts/enrich-amap-addresses.ts --city=440300
 *
 * 说明：
 * - 只处理指定城市；优先级由调用参数决定，默认深圳 440300。
 * - 只补缺失字段（Poi.address / Poi.adcode / Candidate.address），不覆盖已有值。
 * - 使用 batch=true，最多 20 个坐标/请求；逐批写入，失败时保留已成功结果，可重跑续补。
 * - 所有请求从当前部署环境发起，不在本机绕过配额。
 */
import { prisma } from "../src/lib/prisma";
import { reverseGeocodeBatch } from "../src/services/amap-webservice";

const cityArg = process.argv.find((arg) => arg.startsWith("--city="));
const city = cityArg?.split("=")[1] ?? "440300";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function addressOf(regeo: { formatted_address?: string } | undefined): string | null {
  return typeof regeo?.formatted_address === "string" && regeo.formatted_address.trim()
    ? regeo.formatted_address.trim()
    : null;
}

function adcodeOf(regeo: { addressComponent?: { adcode?: string } } | undefined): string | null {
  return typeof regeo?.addressComponent?.adcode === "string" && regeo.addressComponent.adcode.trim()
    ? regeo.addressComponent.adcode.trim()
    : null;
}

async function enrichPois() {
  const rows = await prisma.poi.findMany({
    where: { cityKey: city },
    select: { id: true, lng: true, lat: true, address: true, adcode: true },
  });
  const targets = rows.filter((row) => !row.address || !row.adcode);
  console.log(`POI: total=${rows.length}, need_enrich=${targets.length}`);

  let done = 0;
  for (let i = 0; i < targets.length; i += 20) {
    const chunk = targets.slice(i, i + 20);
    const locations = chunk.map((row) => `${row.lng},${row.lat}`);
    const regeos = await reverseGeocodeBatch(locations);
    const ops = [];
    for (let j = 0; j < chunk.length; j += 1) {
      const row = chunk[j]!;
      const address = addressOf(regeos[j]);
      const adcode = adcodeOf(regeos[j]);
      const data: { address?: string; adcode?: string } = {};
      if (!row.address && address) data.address = address;
      if (!row.adcode && adcode) data.adcode = adcode;
      if (Object.keys(data).length > 0) ops.push(prisma.poi.update({ where: { id: row.id }, data }));
    }
    if (ops.length > 0) await prisma.$transaction(ops);
    done += chunk.length;
    if (done % 200 === 0 || done >= targets.length) {
      console.log(`POI progress ${done}/${targets.length}`);
    }
    await sleep(180);
  }
}

async function enrichCandidates() {
  const rows = await prisma.candidate.findMany({
    where: { cityKey: city, OR: [{ address: null }, { adcode: null }] },
    select: { id: true, lng: true, lat: true, address: true, adcode: true },
  });
  console.log(`Candidate: need_enrich=${rows.length}`);
  for (let i = 0; i < rows.length; i += 20) {
    const chunk = rows.slice(i, i + 20);
    const regeos = await reverseGeocodeBatch(chunk.map((row) => `${row.lng},${row.lat}`));
    const ops = [];
    for (let j = 0; j < chunk.length; j += 1) {
      const row = chunk[j]!;
      const address = addressOf(regeos[j]);
      const adcode = adcodeOf(regeos[j]);
      const data: { address?: string; adcode?: string } = {};
      if (!row.address && address) data.address = address;
      if (!row.adcode && adcode) data.adcode = adcode;
      if (Object.keys(data).length > 0) ops.push(prisma.candidate.update({ where: { id: row.id }, data }));
    }
    if (ops.length > 0) await prisma.$transaction(ops);
    await sleep(180);
  }
  console.log("Candidate done");
}

async function main() {
  console.log(`AMap address enrichment start: city=${city}`);
  await enrichPois();
  await enrichCandidates();
  console.log("AMap address enrichment finished");
}

main()
  .catch((e) => {
    console.error("AMap address enrichment failed:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
