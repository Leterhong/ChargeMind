import { prisma } from "@/lib/prisma";

/**
 * V2.8 数据源配额保护。
 * 默认值是保守的本地保护阈值，不代表高德官方账号配额；可通过环境变量覆盖。
 * 不做多 IP/多账号绕过；达到阈值时任务等待，不继续请求。
 */
const MINUTE_LIMIT = Math.max(1, Number(process.env.AMAP_COLLECTION_MINUTE_LIMIT ?? 60));
const DAY_LIMIT = Math.max(1, Number(process.env.AMAP_COLLECTION_DAY_LIMIT ?? 5000));

function minuteStart(d = new Date()) {
  const x = new Date(d);
  x.setSeconds(0, 0);
  return x;
}
function dayStart(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export async function getQuota() {
  const q = await prisma.dataSourceQuota.upsert({
    where: { id: "amap_webservice" },
    update: {},
    create: { id: "amap_webservice", minuteLimit: MINUTE_LIMIT, dayLimit: DAY_LIMIT },
  });
  return q;
}

export async function acquireQuota(): Promise<{ ok: boolean; reason?: string; waitMs?: number }> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const q = await tx.dataSourceQuota.upsert({
      where: { id: "amap_webservice" },
      update: {},
      create: { id: "amap_webservice", minuteLimit: MINUTE_LIMIT, dayLimit: DAY_LIMIT },
    });
    if (q.disabledUntil && q.disabledUntil > now) return { ok: false, reason: `quota disabled until ${q.disabledUntil.toISOString()}`, waitMs: q.disabledUntil.getTime() - now.getTime() };
    const ms = minuteStart(now);
    const ds = dayStart(now);
    const minuteUsed = q.minuteWindow < ms ? 0 : q.minuteUsed;
    const dayUsed = q.dayWindow < ds ? 0 : q.dayUsed;
    if (minuteUsed >= q.minuteLimit) return { ok: false, reason: "minute quota exhausted", waitMs: 60000 - (now.getTime() % 60000) };
    if (dayUsed >= q.dayLimit) return { ok: false, reason: "daily quota exhausted", waitMs: 3600000 };
    await tx.dataSourceQuota.update({
      where: { id: "amap_webservice" },
      data: { minuteWindow: ms, dayWindow: ds, minuteUsed: minuteUsed + 1, dayUsed: dayUsed + 1 },
    });
    return { ok: true };
  });
}

export async function markQuotaError(reason: string) {
  const until = new Date(Date.now() + 60_000);
  await prisma.dataSourceQuota.upsert({
    where: { id: "amap_webservice" },
    update: { disabledUntil: until, lastError: reason.slice(0, 500) },
    create: { id: "amap_webservice", disabledUntil: until, lastError: reason.slice(0, 500) },
  });
}
