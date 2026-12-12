import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { getCurrentCityKey } from "@/lib/city-context";
import { AgentWorkspace } from "@/features/ai-agent/workspace";

export const dynamic = "force-dynamic";

export default async function AiAgentPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const [sessions, candidates] = await Promise.all([
    prisma.chatSession.findMany({ orderBy: { updatedAt: "desc" }, take: 20, include: { _count: { select: { messages: true, toolCalls: true } } } }),
    prisma.candidate.findMany({ where: { cityKey }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, lng: true, lat: true } }),
  ]);
  return (
    <AgentWorkspace
      initialSessions={sessions.map((s) => ({ id: s.id, title: s.title, messageCount: s._count.messages, toolCallCount: s._count.toolCalls, updatedAt: s.updatedAt.toISOString() }))}
      candidates={candidates}
    />
  );
}