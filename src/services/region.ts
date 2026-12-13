import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { isLimitedAdcode } from "@/lib/city";
import { fetchBoundary, fetchNationalTree, type DistrictNode } from "@/services/amap-district";

/**
 * 全国行政区划服务：导入、查询、级联、搜索、边界。
 *
 * 设计要点：
 * - adcode 是唯一权威标识；名称不作唯一键（不同省存在同名区县）。
 * - 导入幂等：以 adcode 为冲突键做 upsert，重复导入不会产生重复记录。
 * - 失效区划不删除：只把 enabled=false / deprecatedAt 置位，历史数据仍可追溯。
 * - 边界按需加载并缓存到 RegionBoundary（省级单条可达 0.5 MB，绝不塞进主表）。
 */

export const REGION_SOURCE = "amap_district";

/** 直辖市（与 lib/city.ts 保持一致；此处用于列表展示过滤） */
const MUNICIPALITY_SET = new Set(["110000", "120000", "310000", "500000"]);

export interface RegionRow {
  adcode: string;
  name: string;
  shortName: string;
  pinyin: string;
  initials: string;
  level: string;
  parentAdcode: string | null;
  centerLng: number | null;
  centerLat: number | null;
  citycode: string | null;
  dataConfidence: string;
  unsupportedReason: string | null;
}

/** 港澳台：高德有区划数据，但 POI/边界覆盖与大陆不一致，禁止声称完整支持 */
const LIMITED_REGIONS: Record<string, string> = {
  "810000": "香港特别行政区：高德 POI 覆盖与大陆不一致，边界/业务数据未达大陆同等粒度，不纳入正式选址分析",
  "820000": "澳门特别行政区：高德 POI 覆盖有限，不纳入正式选址分析",
  "710000": "台湾省：数据源覆盖与大陆不一致，仅作行政区划展示，不纳入正式选址分析",
};

/** 自治区 / 特别行政区简称特例（按后缀剥离会得到"广西壮族"这类错误结果） */
const SHORT_NAME_OVERRIDE: Record<string, string> = {
  "150000": "内蒙古",
  "450000": "广西",
  "540000": "西藏",
  "640000": "宁夏",
  "650000": "新疆",
  "810000": "香港",
  "820000": "澳门",
};

export function shortNameOf(adcode: string, name: string): string {
  const fixed = SHORT_NAME_OVERRIDE[adcode];
  if (fixed) return fixed;
  return name
    .replace(/特别行政区$/, "")
    .replace(/自治区$/, "")
    .replace(/[省市]$/, "")
    .replace(/(壮族|回族|维吾尔|藏族|蒙古族)$/, "");
}

function parseCenter(center?: string): { lng: number | null; lat: number | null } {
  if (!center) return { lng: null, lat: null };
  const [lngRaw, latRaw] = center.split(",");
  const lng = Number(lngRaw);
  const lat = Number(latRaw);
  return {
    lng: Number.isFinite(lng) ? lng : null,
    lat: Number.isFinite(lat) ? lat : null,
  };
}

function citycodeOf(node: DistrictNode): string | null {
  const c = node.citycode;
  if (!c) return null;
  if (Array.isArray(c)) return c[0] ?? null;
  return c || null;
}

/** 最近一次 flatten 的附加信息（跳过条数 / 重复码），供导入统计如实输出 */
let lastFlattenInfo: { skippedStreet: number; duplicates: string[] } = { skippedStreet: 0, duplicates: [] };

/**
 * 把高德三级树摊平为待入库行（含 country 本身）。
 *
 * **必须跳过 street 级**：实测高德对「不设区的地级市」把镇街的 adcode 直接沿用地级市码
 * （中山 23 个镇街全是 442000、东莞 32 个全是 441900、嘉峪关 5 个全是 620200），
 * 这些 adcode 在表里不唯一，既不能作主键，也不是国家标准意义上的行政区划单位。
 * 本版范围只到区县；直筒子市因此"有市无区县"，由调用方按事实展示。
 */
export function flattenTree(country: DistrictNode, opts?: { includeStreet?: boolean }): RegionRow[] {
  const includeStreet = opts?.includeStreet ?? false;
  const rows: RegionRow[] = [];
  const seen = new Set<string>();
  const duplicates: string[] = [];
  let skippedStreet = 0;

  const push = (node: DistrictNode, parentAdcode: string | null) => {
    if (node.level === "street" && !includeStreet) {
      skippedStreet += 1;
      return;
    }
    if (seen.has(node.adcode)) {
      duplicates.push(`${node.adcode}:${node.name}`);
      return;
    }
    seen.add(node.adcode);
    const { lng, lat } = parseCenter(node.center);
    const limited = LIMITED_REGIONS[node.adcode];
    rows.push({
      adcode: node.adcode,
      name: node.name,
      shortName: shortNameOf(node.adcode, node.name),
      pinyin: "", // 由调用方填充（需要拼音库）
      initials: "",
      level: node.level,
      parentAdcode,
      centerLng: lng,
      centerLat: lat,
      citycode: citycodeOf(node),
      dataConfidence: limited ? "partial" : "full",
      unsupportedReason: limited ?? null,
    });
  };
  push(country, null);
  for (const p of country.districts ?? []) {
    push(p, country.adcode);
    for (const c of p.districts ?? []) {
      push(c, p.adcode);
      for (const d of c.districts ?? []) push(d, c.adcode);
    }
  }

  lastFlattenInfo = { skippedStreet, duplicates };
  return rows;
}


export interface ImportStats {
  datasetVersion: string;
  total: number;
  byLevel: Record<string, number>;
  inserted: number;
  updated: number;
  durationMs: number;
  limitedRegions: number;
  /** 子级为 street 的"直筒子市"（无区县层级） */
  cityWithoutDistrict: string[];
  /** 跳过的 street 级条数（高德镇街沿用市码，adcode 不唯一） */
  skippedStreet: number;
  /** 因 adcode 重复被跳过的条目（应仅出现在 street，若出现在区县须人工核查） */
  duplicateAdcodes: string[];
  /** 本次导入中因上游已不存在而被标记失效的旧码数量（不删除，仅 enabled=false + deprecatedAt） */
  deprecated: number;
  deprecatedAdcodes: string[];
}

/**
 * 全国区划导入（幂等）。一次 district 调用完成省/市/区三级建库。
 * 注意：该操作耗时约 1 分钟（上游单次返回 472 KB），只应在离线脚本中执行。
 */
export async function importNationalRegions(opts?: {
  datasetVersion?: string;
  pinyinOf?: (name: string) => { pinyin: string; initials: string };
}): Promise<ImportStats> {
  const datasetVersion = opts?.datasetVersion ?? new Date().toISOString().slice(0, 7);
  const t0 = Date.now();

  const country = await fetchNationalTree();
  const rows = flattenTree(country);

  if (opts?.pinyinOf) {
    for (const r of rows) {
      // 拼音基于简称：搜「sz」应命中深圳，而不是「szs」（全称含「市」字）
      const p = opts.pinyinOf(r.shortName);
      r.pinyin = p.pinyin;
      r.initials = p.initials;
    }
  }

  const byLevel: Record<string, number> = {};
  for (const r of rows) byLevel[r.level] = (byLevel[r.level] ?? 0) + 1;

  // 直筒子市：该市下没有任何 district 子级（东莞/中山/嘉峪关/儋州等，其下级是镇街）
  const cityWithoutDistrict = rows
    .filter((r) => r.level === "city")
    .filter((c) => !rows.some((x) => x.parentAdcode === c.adcode && x.level === "district"))
    .map((c) => `${c.adcode} ${c.name}`);

  const before = await prisma.administrativeRegion.count();
  const existedCodes = new Set(
    (await prisma.administrativeRegion.findMany({ where: { adcode: { in: rows.map((r) => r.adcode) } }, select: { adcode: true } })).map(
      (r) => r.adcode,
    ),
  );

  // 批量 upsert：分块避免单语句参数过多（PostgreSQL 单语句参数上限 65535）
  const CHUNK = 400;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const values = chunk.map(
      (r) =>
        Prisma.sql`(${r.adcode}, ${r.name}, ${r.shortName}, ${r.pinyin}, ${r.initials}, ${r.level}, ${r.parentAdcode}, ${r.centerLng}, ${r.centerLat}, ${r.citycode}, ${REGION_SOURCE}, ${datasetVersion}, ${r.dataConfidence}, ${r.unsupportedReason}, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    );
    await prisma.$executeRaw`
      INSERT INTO "AdministrativeRegion"
        ("adcode","name","shortName","pinyin","initials","level","parentAdcode","centerLng","centerLat","citycode","source","datasetVersion","dataConfidence","unsupportedReason","enabled","createdAt","updatedAt")
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("adcode") DO UPDATE SET
        "name" = EXCLUDED."name",
        "shortName" = EXCLUDED."shortName",
        "pinyin" = EXCLUDED."pinyin",
        "initials" = EXCLUDED."initials",
        "level" = EXCLUDED."level",
        "parentAdcode" = EXCLUDED."parentAdcode",
        "centerLng" = EXCLUDED."centerLng",
        "centerLat" = EXCLUDED."centerLat",
        "citycode" = EXCLUDED."citycode",
        "datasetVersion" = EXCLUDED."datasetVersion",
        "dataConfidence" = EXCLUDED."dataConfidence",
        "unsupportedReason" = EXCLUDED."unsupportedReason",
        "enabled" = true,
        "deprecatedAt" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    `;
  }

  const after = await prisma.administrativeRegion.count();
  const inserted = after - before;
  const updated = rows.length - existedCodes.size;

  // 失效标记（区划调整）：上游本次全量树里不再出现的旧码**不删除**，只置 enabled=false + deprecatedAt，
  // 历史业务数据仍可追溯。只在本次导入覆盖的层级内判断，避免误伤未导入的 street。
  const upstream = new Set(rows.map((r) => r.adcode));
  const known = await prisma.administrativeRegion.findMany({
    where: { source: REGION_SOURCE, enabled: true, level: { in: ["country", "province", "city", "district"] } },
    select: { adcode: true, name: true },
  });
  const stale = known.filter((r) => !upstream.has(r.adcode));
  if (stale.length > 0) {
    await prisma.administrativeRegion.updateMany({
      where: { adcode: { in: stale.map((r) => r.adcode) } },
      data: { enabled: false, deprecatedAt: new Date() },
    });
    logger.warn("regions_deprecated", { count: stale.length, adcodes: stale.slice(0, 20).map((r) => r.adcode) });
  }

  logger.info("regions_imported", { datasetVersion, total: rows.length, inserted, updated, byLevel });

  return {
    datasetVersion,
    total: rows.length,
    byLevel,
    inserted,
    updated,
    durationMs: Date.now() - t0,
    limitedRegions: rows.filter((r) => r.dataConfidence !== "full").length,
    cityWithoutDistrict,
    skippedStreet: lastFlattenInfo.skippedStreet,
    duplicateAdcodes: lastFlattenInfo.duplicates,
    deprecated: stale.length,
    deprecatedAdcodes: stale.slice(0, 50).map((r) => `${r.adcode} ${r.name}`),
  };
}

// ===== 查询 =====

export async function getRegion(adcode: string) {
  return prisma.administrativeRegion.findUnique({ where: { adcode } });
}

/** 级联：取某行政区的直接下级（默认只返回启用的） */
export async function listChildren(parentAdcode: string, level?: string) {
  return prisma.administrativeRegion.findMany({
    where: { parentAdcode, enabled: true, ...(level ? { level } : {}) },
    orderBy: [{ adcode: "asc" }],
  });
}

/**
 * 某省下的「可选城市」列表。
 * - 普通省：返回 level=city 的子级（省直辖县级市也在其中，高德把它标为 city）；
 * - 直辖市：其下级是"城区/郊县"拆分单元，不能作为城市，故返回直辖市自身。
 */
export async function listSelectableCities(provinceAdcode: string) {
  if (MUNICIPALITY_SET.has(provinceAdcode)) {
    const itself = await prisma.administrativeRegion.findUnique({
      where: { adcode: provinceAdcode },
      select: { adcode: true, name: true, shortName: true, centerLng: true, centerLat: true },
    });
    return itself
      ? [{ ...itself, level: "city" as const, isMunicipality: true }]
      : [];
  }
  const rows = await prisma.administrativeRegion.findMany({
    where: { parentAdcode: provinceAdcode, level: "city", enabled: true, dataConfidence: "full" },
    orderBy: { adcode: "asc" },
    select: { adcode: true, name: true, shortName: true, centerLng: true, centerLat: true },
  });
  // 港澳台（71/81/82 前缀）整片受限：即便下级行的 dataConfidence 仍是 full，也不作为可选城市
  return rows.filter((r) => !isLimitedAdcode(r.adcode)).map((r) => ({ ...r, level: "city" as const, isMunicipality: false }));
}

export async function listByLevel(level: string) {
  return prisma.administrativeRegion.findMany({ where: { level, enabled: true }, orderBy: [{ adcode: "asc" }] });
}

/** 祖先链（区县 → 市 → 省 → 国），用于面包屑与切换城市时定位省份 */
export async function ancestorChain(adcode: string) {
  const chain: Array<{ adcode: string; name: string; level: string }> = [];
  let cursor = adcode;
  for (let i = 0; i < 6; i += 1) {
    const node = await prisma.administrativeRegion.findUnique({
      where: { adcode: cursor },
      select: { adcode: true, name: true, level: true, parentAdcode: true },
    });
    if (!node) break;
    chain.unshift({ adcode: node.adcode, name: node.name, level: node.level });
    if (!node.parentAdcode) break;
    cursor = node.parentAdcode;
  }
  return chain;
}

export interface RegionSearchItem {
  adcode: string;
  name: string;
  shortName: string | null;
  level: string;
  parentAdcode: string | null;
  centerLng: number | null;
  centerLat: number | null;
  dataConfidence: string;
  provinceName?: string | null;
}

/**
 * 名称 / 拼音 / 首字母 / adcode 搜索。
 * 搜索是"辅助定位"，业务城市仍以 adcode 为准。
 */
export async function searchRegions(q: string, opts?: { limit?: number; levels?: string[] }) {
  const keyword = q.trim();
  if (!keyword) return [];
  const limit = Math.min(opts?.limit ?? 20, 50);
  const lower = keyword.toLowerCase();
  const levels = opts?.levels ?? ["city", "district"];

  const rows = await prisma.administrativeRegion.findMany({
    where: {
      enabled: true,
      level: { in: levels },
      OR: [
        { name: { contains: keyword } },
        { shortName: { contains: keyword } },
        { pinyin: { contains: lower } },
        { initials: { contains: lower } },
        { adcode: { startsWith: keyword } },
      ],
    },
    take: limit,
    orderBy: [{ level: "asc" }, { adcode: "asc" }],
  });

  // 补上级（搜索结果显示"城市所属省份"，并用于剔除直辖市的拆分单元）
  const parents = new Set(rows.map((r) => r.parentAdcode).filter((x): x is string => Boolean(x)));
  const parentRows = parents.size
    ? await prisma.administrativeRegion.findMany({
        where: { adcode: { in: [...parents] } },
        select: { adcode: true, name: true, level: true, parentAdcode: true },
      })
    : [];
  const parentMap = new Map(parentRows.map((p) => [p.adcode, p]));

  return rows
    .filter((r) => {
      // 港澳台整片受限：不进入选择器搜索结果（浏览区划走 /cities 详情页）
      if (isLimitedAdcode(r.adcode)) return false;
      // "北京城区/重庆城区/重庆郊县"这类拆分单元不作为可选城市
      if (r.level !== "city") return r.dataConfidence === "full";
      return !(r.parentAdcode && MUNICIPALITY_SET.has(r.parentAdcode));
    })
    .map((r) => {
      const parent = r.parentAdcode ? parentMap.get(r.parentAdcode) : undefined;
      // 直辖市本身：所属省份显示自身（北京/上海/天津/重庆 属直辖市）
      const provinceName = MUNICIPALITY_SET.has(r.adcode)
        ? r.name
        : (parent?.name ?? null);
      return {
        adcode: r.adcode,
        name: r.name,
        shortName: r.shortName,
        level: r.level,
        parentAdcode: r.parentAdcode,
        centerLng: r.centerLng,
        centerLat: r.centerLat,
        dataConfidence: r.dataConfidence,
        provinceName,
        isMunicipality: MUNICIPALITY_SET.has(r.adcode),
      };
    });
}

// ===== 边界 =====

export interface BoundaryResult {
  adcode: string;
  level: string;
  polyline: string;
  pointCount: number;
  byteSize: number;
  fromCache: boolean;
  fetchedAt: string;
}

/**
 * 按需获取边界：先查缓存表，未命中再请求上游并落库。
 * 失败时返回 null（调用方必须区分"无边界"与"加载失败"）。
 */
export async function ensureBoundary(adcode: string): Promise<BoundaryResult | null> {
  const cached = await prisma.regionBoundary.findUnique({ where: { adcode } });
  if (cached) {
    return {
      adcode: cached.adcode,
      level: cached.level,
      polyline: cached.polyline,
      pointCount: cached.pointCount,
      byteSize: cached.byteSize,
      fromCache: true,
      fetchedAt: cached.fetchedAt.toISOString(),
    };
  }

  const fetched = await fetchBoundary(adcode);
  if (!fetched) return null;

  await prisma.regionBoundary.upsert({
    where: { adcode },
    update: {
      level: fetched.level,
      polyline: fetched.polyline,
      pointCount: fetched.pointCount,
      byteSize: fetched.byteSize,
      fetchedAt: new Date(),
    },
    create: {
      adcode,
      level: fetched.level,
      polyline: fetched.polyline,
      pointCount: fetched.pointCount,
      byteSize: fetched.byteSize,
    },
  });
  await prisma.administrativeRegion.update({ where: { adcode }, data: { boundaryRef: adcode } }).catch(() => undefined);

  return { ...fetched, fromCache: false, fetchedAt: new Date().toISOString() };
}

export async function getBoundary(adcode: string) {
  const row = await prisma.regionBoundary.findUnique({ where: { adcode } });
  if (!row) return null;
  return {
    adcode: row.adcode,
    level: row.level,
    polyline: row.polyline,
    pointCount: row.pointCount,
    byteSize: row.byteSize,
    fromCache: true,
    fetchedAt: row.fetchedAt.toISOString(),
  };
}
