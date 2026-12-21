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
import type { LucideIcon } from "lucide-react";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  desc: string;
};

type NavGroup = {
  label: string;
  items: readonly NavItem[];
};

/**
 * 全站导航与模块注册（侧边栏/顶栏/页面标题共用同一事实源）。
 *
 * 按实际使用顺序分组：先看总体态势与市场，再做选址和投资判断，最后是系统配置。
 * 只调整视觉分组与顺序，所有路由、名称和图标保持不变。
 */
export const NAV_GROUPS = [
  {
    label: "工作台",
    items: [
      { href: "/dashboard", label: "总览", icon: LayoutDashboard, desc: "供需态势与关键指标" },
    ],
  },
  {
    label: "市场研判",
    items: [
      { href: "/cities", label: "全国城市", icon: Globe2, desc: "行政区划地图与城市数据集" },
      { href: "/business-analysis", label: "商圈分析", icon: Building2, desc: "需求锚点与供给盘点" },
      { href: "/competitor-analysis", label: "竞争分析", icon: Swords, desc: "竞品分布与距离矩阵" },
      { href: "/scenario-simulation", label: "情景模拟", icon: SlidersHorizontal, desc: "参数调整与反事实对比" },
    ],
  },
  {
    label: "投资决策",
    items: [
      { href: "/site-selection", label: "智能选址", icon: MapPin, desc: "候选点地图评审与评分" },
      { href: "/ai-agent", label: "AI 投资调查", icon: Bot, desc: "自然语言需求、调查版本与决策" },
      { href: "/investment-analysis", label: "投资测算", icon: Calculator, desc: "CAPEX/OPEX、NPV/IRR、回收期与敏感性" },
      { href: "/decision-reports", label: "决策报告", icon: FileText, desc: "评审材料与结论存档" },
    ],
  },
  {
    label: "系统",
    items: [
      { href: "/settings", label: "设置", icon: Settings, desc: "模型、数据源与系统状态" },
    ],
  },
] as const satisfies readonly NavGroup[];

/** 扁平视图：顶栏标题查找等仍按原方式使用，路由与顺序自动与分组保持一致。 */
export const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((group): NavItem[] => [...group.items]);

export type NavHref = (typeof NAV_GROUPS)[number]["items"][number]["href"];
