/**
 * POI 业务类别注册表。
 * 编码全部经高德 POI 分类编码表查表 + 前缀回查核验（阶段2，2026-12-10），
 * 不凭记忆猜测；大中小类无层级覆盖，需逐码罗列。
 */
export interface PoiCategoryDef {
  key: string;
  label: string;
  codes: string[];
  color: string;
  caliber: string;
}

export const POI_CATEGORIES: PoiCategoryDef[] = [
  {
    key: "charging_station",
    label: "充电站",
    codes: ["011100", "011102", "011103"],
    color: "#e02b2b",
    caliber: "充电站/充换电站/专用充电站三类记录；含少量电动自行车站名混入（011100 底库噪声），主体数为名称聚合口径，非枪数",
  },
  {
    key: "mall",
    label: "商业综合体",
    codes: ["060100", "060101", "060102"],
    color: "#c07f13",
    caliber: "商场/购物中心/普通商场；同一商场多馆多入口会拆多条记录，需同名合并",
  },
  {
    key: "residential",
    label: "住宅小区",
    codes: ["120300", "120301", "120302", "120303"],
    color: "#0e9f8a",
    caliber: "住宅区/别墅/住宅小区/宿舍；不含社区中心(120304)；分期开发小区常拆多条记录",
  },
  {
    key: "office",
    label: "办公楼宇",
    codes: ["120201", "120203"],
    color: "#1668dc",
    caliber: "商务写字楼/商住两用楼宇；不含工业大厦(120202)；楼宇不等于入驻企业数",
  },
  {
    key: "parking",
    label: "停车场",
    codes: ["150900", "150903", "150904", "150905", "150906"],
    color: "#8a94a6",
    caliber: "停车场相关/换乘/公共/专用/路边；已剔除出入口类(150907-09)避免同一场站重复计数",
  },
  {
    key: "transit_hub",
    label: "交通枢纽",
    codes: ["150200", "150400", "150500", "150104"],
    color: "#7b5cd6",
    caliber: "火车站/长途汽车站/地铁站/飞机场主体码；不含出入口与站内设施小类，避免枢纽被拆分计数",
  },
  {
    key: "consumption",
    label: "消费场景",
    codes: ["050100", "050300", "100100", "090100"],
    color: "#d6699e",
    caliber: "中餐厅/快餐厅/宾馆酒店/综合医院汇总码；仅作驻留场景强度示意，不含全部小类细分",
  },
  {
    key: "gas_station",
    label: "加油站",
    codes: ["010100"],
    color: "#b45309",
    caliber:
      "010100 汽车服务-加油站（实测返回「中国石化/中国石油」子类）；作为充电替代竞争场景，不等于充电站，也不含枪数与油品销量",
  },
  {
    key: "education",
    label: "教育机构",
    codes: ["141200", "141201", "141202", "141203"],
    color: "#0f766e",
    caliber:
      "141200 学校汇总码 + 高等院校/中学/小学细分（实测 typecode 为「科教文化服务;学校;*」）；学校数不等于在校人数，仅作日间驻留需求代理",
  },
  {
    key: "sports",
    label: "运动场馆",
    codes: ["080100"],
    color: "#7c3aed",
    caliber: "080100 体育休闲服务-运动场馆（实测返回羽毛球场/台球厅/健身中心）；场馆数不等于客流，仅作周末驻留场景代理",
  },
];

export const CATEGORY_MAP = new Map(POI_CATEGORIES.map((c) => [c.key, c]));

export function categoryByCode(code: string): PoiCategoryDef | undefined {
  return POI_CATEGORIES.find((c) => c.codes.includes(code));
}