import { prisma } from "@/lib/prisma";

/**
 * 证据归属校验（V2.9）：AI 或规则引用的证据必须真实存在，且属于同一任务、同一城市。
 * 只读查询；任何调用方（策略引擎、模型路径、AI 建议校验）共用同一规则。
 */
export async function validateEvidenceIds(
  taskId: string,
  cityAdcode: string,
  ids: string[],
): Promise<{ valid: string[]; rejected: string[] }> {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
  if (unique.length === 0) return { valid: [], rejected: [] };
  const rows = await prisma.agentEvidence.findMany({
    where: { id: { in: unique }, taskId, cityAdcode },
    select: { id: true },
  });
  const valid = rows.map((r) => r.id);
  const validSet = new Set(valid);
  return { valid, rejected: unique.filter((id) => !validSet.has(id)) };
}
