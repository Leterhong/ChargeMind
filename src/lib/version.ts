/** 产品版本只在大屏左下角统一展示；页面与报告正文不再重复产品版本标签。 */
export const APP_VERSION = "V2.10";

/** 移除文本中的产品版本标记（如 V2.7、V2.9 Phase 2），保留业务版本号（如 v1/v2）。 */
export function stripVersionLabels(input: string): string {
  return input
    .replace(/[（(]\s*V\d+(?:\.\d+)+(?:\s*Phase\s*[0-9.]+)?\s*[）)]/g, "")
    .replace(/V\d+(?:\.\d+)+(?:\s*Phase\s*[0-9.]+)?/g, "")
    .replace(/由\s+空间/g, "由空间")
    .replace(/ChargeMind\s+AI/g, "ChargeMind AI")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** 报告内容展示清理：兼容已落库的旧报告，不改数据库历史。 */
export function cleanReportContent<T>(value: T): T {
  if (typeof value === "string") return stripVersionLabels(value) as T;
  if (Array.isArray(value)) return value.map((item) => cleanReportContent(item)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = cleanReportContent(item);
    }
    const table = out.table as { rows?: unknown[] } | undefined;
    if (table && Array.isArray(table.rows)) {
      table.rows = table.rows.filter((row) => !(Array.isArray(row) && row[0] === "报告版本"));
    }
    return out as T;
  }
  return value;
}
