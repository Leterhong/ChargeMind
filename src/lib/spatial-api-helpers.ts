import { getCurrentCityKey } from "@/lib/city-context";
import { Errors } from "@/lib/errors";

/**
 * 空间分析的城市权限校验（V2.4）：
 * - 默认只能分析"当前城市"（Cookie cm_city）；
 * - 显式传入其他 cityAdcode → 403，防止通过改参数读取无权限城市的数据。
 */
export async function requireCurrentCity(requested?: string | null): Promise<string> {
  const current = await getCurrentCityKey();
  if (requested && requested !== current) {
    throw Errors.forbidden("只能分析当前城市的数据；请先在顶栏切换城市");
  }
  return current;
}

/** 逗号分隔的数字列表解析（非法项丢弃） */
export function parseNumberList(raw: string | null | undefined): number[] | undefined {
  if (!raw) return undefined;
  const nums = raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
  return nums.length > 0 ? nums : undefined;
}

export function parseStringList(raw: string | null | undefined): string[] | undefined {
  if (!raw) return undefined;
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}
