import { prisma } from "@/lib/prisma";

export interface LegacyWorkspaceMigrationResult {
  moved: boolean;
  modelConfigs: number;
  investigations: number;
  agentTasks: number;
  chatSessions: number;
  reports: number;
  simulations: number;
  spatialTasks: number;
  investmentCases: number;
  total: number;
}

function emptyResult(moved = false): LegacyWorkspaceMigrationResult {
  return {
    moved,
    modelConfigs: 0,
    investigations: 0,
    agentTasks: 0,
    chatSessions: 0,
    reports: 0,
    simulations: 0,
    spatialTasks: 0,
    investmentCases: 0,
    total: 0,
  };
}

/**
 * 旧版邀请码访客的工作区数据以浏览器签名 cm_visitor UUID 为 ownerKey。
 * 同一浏览器首次用邮箱注册/登录后，把该访客名下的数据迁移到账号 userId，
 * 使旧用户不需要重新配置模型或丢弃调查/报告。
 *
 * 只迁移 ownerKey 精确等于当前浏览器 visitorId 的记录；其他账号的数据不会被动到。
 * 操作幂等，可安全地在每次邮箱登录时调用。
 */
export async function migrateLegacyWorkspace(
  legacyVisitorId: string | null | undefined,
  userId: string,
): Promise<LegacyWorkspaceMigrationResult> {
  if (!legacyVisitorId || legacyVisitorId === userId) return emptyResult();

  const [modelConfigs, investigations, agentTasks, chatSessions, reports, simulations, spatialTasks, investmentCases] =
    await prisma.$transaction([
      prisma.modelConfig.updateMany({ where: { visitorId: legacyVisitorId }, data: { visitorId: userId } }),
      prisma.investigation.updateMany({ where: { ownerKey: legacyVisitorId }, data: { ownerKey: userId } }),
      prisma.agentTask.updateMany({ where: { ownerKey: legacyVisitorId }, data: { ownerKey: userId } }),
      prisma.chatSession.updateMany({ where: { ownerKey: legacyVisitorId }, data: { ownerKey: userId } }),
      prisma.report.updateMany({ where: { ownerKey: legacyVisitorId }, data: { ownerKey: userId } }),
      prisma.simulation.updateMany({ where: { ownerKey: legacyVisitorId }, data: { ownerKey: userId } }),
      prisma.spatialAnalysisTask.updateMany({ where: { ownerKey: legacyVisitorId }, data: { ownerKey: userId } }),
      prisma.investmentCase.updateMany({ where: { ownerKey: legacyVisitorId }, data: { ownerKey: userId } }),
    ]);

  const counts = {
    modelConfigs: modelConfigs.count,
    investigations: investigations.count,
    agentTasks: agentTasks.count,
    chatSessions: chatSessions.count,
    reports: reports.count,
    simulations: simulations.count,
    spatialTasks: spatialTasks.count,
    investmentCases: investmentCases.count,
  };
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return { moved: total > 0, ...counts, total };
}
