// 阶段4验收：直调工具执行器验证 report_generate 真实落库（第8工具）
import { executeTool } from "../src/services/agent-tools";
import { prisma } from "../src/lib/prisma";

async function main() {
  const r = await executeTool("report_generate", { title: "工具直调验证报告" });
  console.log("status:", r.error ? "error:" + r.error : "ok");
  console.log("summary:", r.result?.summary);
  const call = await prisma.agentToolCall.findUnique({ where: { id: r.callId } });
  console.log("db_record:", call?.tool, call?.status, "| sources:", JSON.stringify(call?.sources));
  // 清理验证产物
  await prisma.agentToolCall.delete({ where: { id: r.callId } });
  const rep = (r.result?.data as { reportId?: string } | undefined)?.reportId;
  if (rep) await prisma.report.delete({ where: { id: rep } });
  console.log("cleanup_done");
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });