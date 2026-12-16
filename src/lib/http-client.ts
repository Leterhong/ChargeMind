import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { request as httpsRequest } from "node:https";
import { isBlockedIp } from "@/lib/ssrf-guard";

/**
 * 服务端出站 HTTP 客户端（仅 Node 运行时使用，禁止被客户端组件引用）。
 *
 * 解决的问题：Node 20+ 默认开启 autoSelectFamily（Happy Eyeballs）。在没有 IPv6
 * 出口的容器/云主机上，它会先尝试 AAAA 记录并等到超时才回退，对外表现为
 * `fetch failed / cause=ETIMEDOUT`，而同环境 wget / curl 完全正常。
 *
 * 处理方式（不做进程级全局开关，避免污染运行时语义）：
 * 1) 只查询 **A 记录**（`family: 4`），从源头排除 IPv6 分支；
 * 2) 用自定义 `lookup` 把连接钉在已选定的 IPv4 上，一次解析一次使用；
 * 3) 不跟随重定向、超时受控、响应体上限受控；
 * 4) 仅对网络层瞬时错误重试，HTTP 状态与业务错误交给调用方判断。
 */

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const RETRYABLE = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "EPIPE"]);

export class OutboundError extends Error {
  constructor(
    message: string,
    public code: string,
    public detail?: unknown,
  ) {
    super(message);
    this.name = "OutboundError";
  }
}

export interface GetJsonOptions {
  timeoutMs?: number;
  attempts?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
}

export interface GetJsonResult<T> {
  status: number;
  body: T;
  address: string;
}

/** 只解析 IPv4（A 记录），并按稳定顺序取第一条。 */
async function resolveIpv4(host: string): Promise<{ address: string; family: 4 }> {
  const lower = host.toLowerCase().replace(/\.$/, "");
  if (lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local") || lower.endsWith(".internal")) {
    throw new OutboundError(`禁止访问内部主机：${host}`, "BLOCKED_TARGET", { host });
  }
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(host, { all: true, family: 4 });
  } catch (err) {
    const code = (err as { code?: string }).code ?? "DNS_ERROR";
    throw new OutboundError(`DNS 解析失败：${host}`, code, { host });
  }
  const v4 = records.find((r) => r.family === 4);
  if (!v4) throw new OutboundError(`目标主机没有可用的 IPv4 地址：${host}`, "NO_IPV4", { host });
  if (isBlockedIp(v4.address)) {
    throw new OutboundError(`目标主机解析到内网或保留地址（${v4.address}），已阻断`, "BLOCKED_TARGET", { host });
  }
  return { address: v4.address, family: 4 };
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

async function once<T>(target: URL, address: string, opts: GetJsonOptions): Promise<GetJsonResult<T>> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const host = target.hostname.replace(/^\[|\]$/g, "");

  // 把连接钉在已解析的 IPv4 上，杜绝二次解析走 IPv6 或发生 DNS Rebinding。
  // 注意：Node 20+ 在启用 autoSelectFamily 时会以 `{ all: true }` 调用 lookup，
  // 此时回调必须返回地址数组；否则会抛 ERR_INVALID_IP_ADDRESS。
  type LookupCbArray = (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void;
  const pinnedLookup = ((_hostname: string, options: unknown, callback: unknown) => {
    const wantsAll = Boolean((options as { all?: boolean } | undefined)?.all);
    if (wantsAll) {
      (callback as LookupCbArray)(null, [{ address, family: 4 }]);
    } else {
      (callback as (err: NodeJS.ErrnoException | null, addr: string, family: number) => void)(null, address, 4);
    }
  }) as LookupFunction;

  return new Promise<GetJsonResult<T>>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const req = httpsRequest(
      {
        protocol: "https:",
        hostname: host,
        port: target.port ? Number(target.port) : 443,
        path: `${target.pathname}${target.search}`,
        method: "GET",
        servername: host,
        headers: { Accept: "application/json", "User-Agent": "ChargeMind/2.1", ...opts.headers },
        lookup: pinnedLookup,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (isRedirect(status)) {
          res.resume();
          finish(() => reject(new OutboundError(`目标返回重定向（HTTP ${status}），不予跟随`, "REDIRECT", { status })));
          return;
        }
        let received = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > maxBytes) {
            req.destroy();
            finish(() => reject(new OutboundError(`响应体超过 ${maxBytes} 字节上限`, "RESPONSE_TOO_LARGE")));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            const body = JSON.parse(text) as T;
            finish(() => resolve({ status, body, address }));
          } catch {
            finish(() =>
              reject(new OutboundError("上游返回非 JSON 内容", "INVALID_JSON", { status, sample: text.slice(0, 200) })),
            );
          }
        });
        res.on("error", (e) => {
          finish(() => reject(new OutboundError(`读取响应失败：${e.message}`, "RESPONSE_ERROR")));
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(() => reject(new OutboundError(`请求超时（${timeoutMs}ms）`, "TIMEOUT")));
    });
    req.on("error", (e: NodeJS.ErrnoException) => {
      finish(() => reject(new OutboundError(`连接失败：${e.message}`, e.code ?? "CONNECT_ERROR")));
    });
    req.end();
  });
}

/**
 * GET 并解析 JSON。网络层错误会按 attempts 重试（默认 2 次）。
 * 返回原始 HTTP 状态码，业务错误由调用方判定。
 */
export async function getJson<T>(rawUrl: string | URL, opts: GetJsonOptions = {}): Promise<GetJsonResult<T>> {
  const target = typeof rawUrl === "string" ? new URL(rawUrl) : rawUrl;
  if (target.protocol !== "https:") {
    throw new OutboundError("出站请求必须使用 https", "INSECURE_PROTOCOL", { protocol: target.protocol });
  }
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const target_ipv4 = await resolveIpv4(host);

  const attempts = Math.max(1, opts.attempts ?? 2);
  let lastErr: unknown;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      return await once<T>(target, target_ipv4.address, opts);
    } catch (err) {
      lastErr = err;
      const code = err instanceof OutboundError ? err.code : "UNKNOWN";
      const retryable = RETRYABLE.has(code) || code === "TIMEOUT";
      if (i < attempts && retryable) {
        await new Promise((r) => setTimeout(r, 300 * i));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}
