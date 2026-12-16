import {
  LayoutDashboard,
  MapPin,
  Building2,
  Swords,
  SlidersHorizontal,
  Bot,
  FileText,
  Settings,
  Globe2,
  Calculator,
} from "lucide-react";

/** 全站导航与模块注册（侧边栏/路由/页面标题共用同一事实源） */
export const NAV_ITEMS = [
  { href: "/dashboard", label: "总览", icon: LayoutDashboard, desc: "供需态势与关键指标" },
  { href: "/cities", label: "全国城市", icon: Globe2, desc: "行政区划地图与城市数据集" },
  { href: "/site-selection", label: "智能选址", icon: MapPin, desc: "候选点地图评审与评分" },
  { href: "/business-analysis", label: "商圈分析", icon: Building2, desc: "需求锚点与供给盘点" },
  { href: "/competitor-analysis", label: "竞争分析", icon: Swords, desc: "竞品分布与距离矩阵" },
  { href: "/scenario-simulation", label: "情景模拟", icon: SlidersHorizontal, desc: "参数调整与反事实对比" },
  { href: "/ai-agent", label: "AI 投资调查", icon: Bot, desc: "自然语言需求、调查版本与决策" },
  { href: "/investment-analysis", label: "投资测算", icon: Calculator, desc: "CAPEX/OPEX、NPV/IRR、回收期与敏感性" },
  { href: "/decision-reports", label: "决策报告", icon: FileText, desc: "评审材料与结论存档" },
  { href: "/settings", label: "设置", icon: Settings, desc: "模型、数据源与系统状态" },
] as const;

export type NavHref = (typeof NAV_ITEMS)[number]["href"];
