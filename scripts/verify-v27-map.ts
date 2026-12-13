/**
 * V2.7 地图坐标/边界解析基础测试（不依赖地图 SDK）。
 * 运行：npx tsx scripts/verify-v27-map.ts
 */
import { bd09ToGcj02, gcj02ToBd09, gcj02ToWgs84, isValidLngLat, parseAmapPolyline, toGcj02, wgs84ToGcj02, haversineM } from "@/lib/spatial-engine/geo";

let pass = 0; let fail = 0;
const ck = (n: string, ok: boolean, d = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "✓" : "✗"} ${n}${d ? ` — ${d}` : ""}`); };

const shenzhen = { lng: 113.9336, lat: 22.5164 };
ck("深圳 GCJ02 坐标合法", isValidLngLat(shenzhen));
ck("NaN 坐标被拒绝", !isValidLngLat({ lng: NaN, lat: 22 }));
ck("纬度越界被拒绝", !isValidLngLat({ lng: 113, lat: 91 }));
ck("经度越界被拒绝", !isValidLngLat({ lng: 181, lat: 22 }));

const wgs = gcj02ToWgs84(shenzhen);
const back = wgs84ToGcj02(wgs);
const roundTrip = haversineM(shenzhen, back);
ck("GCJ02→WGS84→GCJ02 往返 < 1m", roundTrip < 1, `${roundTrip.toFixed(3)}m`);
const offset = haversineM(shenzhen, wgs);
ck("GCJ02 与 WGS84 不可混用（偏移 > 100m）", offset > 100, `${offset.toFixed(1)}m`);

const bd = gcj02ToBd09(shenzhen);
const backBd = bd09ToGcj02(bd);
const bdRound = haversineM(shenzhen, backBd);
ck("GCJ02→BD09→GCJ02 往返 < 1m", bdRound < 1, `${bdRound.toFixed(3)}m`);

const idem = toGcj02(shenzhen, "GCJ02");
ck("GCJ02 输入不重复转换", idem.lng === shenzhen.lng && idem.lat === shenzhen.lat);

const rings = parseAmapPolyline("113.9,22.5;114.0,22.5;114.0,22.6;113.9,22.5|113.95,22.52;113.96,22.52;113.96,22.53");
ck("高德 boundary 多段解析", rings.length === 2 && rings.every((r) => r.length >= 3), `${rings.length} rings`);
ck("边界解析过滤非法点", parseAmapPolyline("a,b;113.9,22.5;114,22.5;114,22.6").length === 1);

console.log(`\n== 地图坐标/边界：通过 ${pass}，失败 ${fail} ==`);
if (fail > 0) process.exitCode = 1;
