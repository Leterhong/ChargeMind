import { prisma } from "@/lib/prisma";
import { ok, handleApiError, Errors } from "@/lib/errors";
import { requireAdmin } from "@/lib/auth";
import { getCurrentCityKey } from "@/lib/city-context";
import { ownerScope, requireOwnerKey } from "@/lib/access-control";

export const dynamic = "force-dynamic";

/** 当前城市的投资案例列表（访客仅自己创建的，管理员可看全部）。 */
export async function GET(req: Request) {
  try {
    const session = await requireAdmin(req);
    const ownerKey = await requireOwnerKey(req);
    const cityKey = await getCurrentCityKey();
    const url = new URL(req.url);
    const candidateId = url.searchParams.get("candidateId");
    const rows = await prisma.investmentCase.findMany({
      where: {
        cityKey,
        ...(candidateId ? { candidateId } : {}),
        ...ownerScope(session, ownerKey),
      },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    return ok(
      rows.map((row) => ({
        id: row.id,
        candidateId: row.candidateId,
        cityKey: row.cityKey,
        title: row.title,
        modelVersion: row.modelVersion,
        assumptionsHash: row.assumptionsHash,
        assumptions: row.assumptions,
        result: row.result,
        createdAt: row.createdAt.toISOString(),
      })),
    );
  } catch (e) {
    return handleApiError(e, "investment.cases.list");
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await requireAdmin(req);
    const ownerKey = await requireOwnerKey(req);
    const id = new URL(req.url).searchParams.get("id");
    if (!id) throw Errors.invalid("缺少 id");
    const result = await prisma.investmentCase.deleteMany({ where: { id, ...ownerScope(session, ownerKey) } });
    if (result.count === 0) {
      const exists = await prisma.investmentCase.findUnique({ where: { id }, select: { id: true } });
      if (exists) throw Errors.forbidden("无权删除该投资案例");
      throw Errors.notFound("投资案例");
    }
    return ok({ deleted: id });
  } catch (e) {
    return handleApiError(e, "investment.cases.delete");
  }
}
