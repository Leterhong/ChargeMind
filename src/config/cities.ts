/**
 * 城市注册表。
 * - 深圳中心/焦点区坐标来自阶段0真实地理编码与 POI 检索结果（已验证）。
 * - 成都/杭州中心为示意坐标（centerVerified=false，切换后应以搜索结果定位为准），
 *   不冒充已验证数据。
 */
export interface CityDef {
  key: string;
  name: string;
  adcode: string;
  center: [number, number];
  zoom: number;
  centerVerified: boolean;
  focusArea?: { name: string; center: [number, number]; verified: boolean };
}

export const CITIES: CityDef[] = [
  {
    key: "shenzhen",
    name: "深圳",
    adcode: "440300",
    center: [113.9535, 22.5355],
    zoom: 14,
    centerVerified: true,
    focusArea: { name: "南山科技园片区", center: [113.952743, 22.530351], verified: true },
  },
  {
    key: "chengdu",
    name: "成都",
    adcode: "510100",
    center: [104.0657, 30.5723],
    zoom: 12,
    centerVerified: false,
    focusArea: { name: "高新南区（示意）", center: [104.0633, 30.5484], verified: false },
  },
  {
    key: "hangzhou",
    name: "杭州",
    adcode: "330100",
    center: [120.0265, 30.2795],
    zoom: 12,
    centerVerified: false,
    focusArea: { name: "未来科技城（示意）", center: [119.9985, 30.2839], verified: false },
  },
];

export const CITY_MAP = new Map(CITIES.map((c) => [c.key, c]));