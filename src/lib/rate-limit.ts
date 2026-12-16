/**
 * 进程内滑动窗口限流。
 * 适用单实例部署；多副本部署需替换为 Redis 等共享存储（已在文档标注该限制）。
 */
interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 5000;

function sweep(now: number) {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterS: number;
}

export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  if (!buckets.has(key) && buckets.size >= MAX_BUCKETS) {
    sweep(now);
    // 硬上限：即使全部桶都未过期，也淘汰最旧条目，避免 Map 无界增长
    while (buckets.size >= MAX_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }
  const cur = buckets.get(key);
  if (!cur || cur.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: limit - 1, retryAfterS: 0 };
  }
  cur.count += 1;
  if (cur.count > limit) {
    return { ok: false, remaining: 0, retryAfterS: Math.ceil((cur.resetAt - now) / 1000) };
  }
  return { ok: true, remaining: limit - cur.count, retryAfterS: 0 };
}

/** 手动清除（登录成功后重置该 IP 的失败计数） */
export function rateLimitReset(key: string): void {
  buckets.delete(key);
}
