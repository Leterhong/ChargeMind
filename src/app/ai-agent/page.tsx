import { prisma } from "@/lib/prisma";
import { AgentWorkspace } from "@/features/ai-agent/workspace";

export const dynamic = "force-dynamic";

export default async function AiAgentPage() {
  const [sessions, candidates] = await Promise.all([
    prisma.chatSession.findMany({ orderBy: { updatedAt: "desc" }, take: 20, include: { _count: { select: { messages: true, toolCalls: true } } } }),
    prisma.candidate.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, lng: true, lat: true } }),
  ]);
  return (
    <AgentWorkspace
      initialSessions={sessions.map((s) => ({ id: s.id, title: s.title, messageCount: s._count.messages, toolCallCount: s._count.toolCalls, updatedAt: s.updatedAt.toISOString() }))}
      candidates={candidates}
    />
  );
}