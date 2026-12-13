import { pinyin } from "pinyin-pro";

/**
 * 行政区划名称 → 拼音 / 首字母（区划导入共用）。
 *
 * 多音字只覆盖已确认的常见误读；首字母始终由拼音库生成（多音字不影响首字母），
 * 且基于**简称**生成 → 深圳 → shenzhen / sz（而不是 shenzhenshi / szs）。
 */
const PINYIN_OVERRIDE: Record<string, string> = {
  重庆: "chongqing",
  厦门: "xiamen",
  长沙: "changsha",
  长春: "changchun",
  长治: "changzhi",
  六安: "luan",
  丽水: "lishui",
  亳州: "bozhou",
  乐山: "leshan",
  蚌埠: "bengbu",
};

export function pinyinOf(name: string): { pinyin: string; initials: string } {
  const arr = pinyin(name, { toneType: "none", type: "array" });
  const joined = arr.join("").toLowerCase();
  const initials = arr.map((s: string) => s.charAt(0)).join("").toLowerCase();
  const override = PINYIN_OVERRIDE[name.replace(/[省市]$/, "")];
  return { pinyin: override ?? joined, initials };
}
