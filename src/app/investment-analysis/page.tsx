import { requireAdminPage } from "@/lib/page-guard";
import { prisma } from "@/lib/prisma";
import { resolveCity } from "@/lib/city";
import { getCurrentCityKey } from "@/lib/city-context";
import { CityDataNotice } from "@/components/city-data-notice";
import { InvestmentWorkbench } from "@/features/investment/investment-workbench";

export const dynamic = "force-dynamic";

export const metadata = { title: "投资测算 · 电策" };

/**
 * 投资测算页：把空间候选落到 CAPEX/OPEX/收入/NPV/IRR/回收期与敏感性。
 * 候选仍来自当前城市真实库内数据；投资假设由用户在页面显式输入。
 */
export default async function InvestmentAnalysisPage() {
  await requireAdminPage();
  const cityKey = await getCurrentCityKey();
  const city = await resolveCity(cityKey);
  const candidates = await prisma.candidate.findMany({
    where: { cityKey },
    orderBy: { createdAt: "asc" },
    include: {
      metricsSnapshot: { select: { completeness: true } },
      feasibility: { select: { powerCapacityOk: true, landLeaseYears: true, fireCompliant: true } },
    },
  });

  return (
    <div>
      <div className="px-5 pt-5">
        <CityDataNotice cityKey={cityKey} />
      </div>
      <InvestmentWorkbench
        cityKey={cityKey}
        cityName={city?.name ?? cityKey}
        candidates={candidates.map((c) => ({
          id: c.id,
          name: c.name,
          dataCompleteness: c.metricsSnapshot?.completeness ?? null,
          feasibility: c.feasibility
            ? {
                powerCapacityOk: c.feasibility.powerCapacityOk,
                landLeaseYears: c.feasibility.landLeaseYears,
                fireCompliant: c.feasibility.fireCompliant,
              }
            : null,
        }))}
      />
    </div>
  );
}
