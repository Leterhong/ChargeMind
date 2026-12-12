import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { request as httpsRequest } from "node:https";
import { Errors } from "@/lib/errors";

/**
 * SSRF 防护（真实网络行为层校验，而非仅字符串判断）。
 *
 * 四道关卡：
 * 1) URL 结构校验：强制 https，禁止 userinfo，禁止特权端口。
 * 2) 主机名黑名单：localhost / .local / .internal / 云元数据域名。
 * 3) DNS 解析后校验：对解析出的每个 IP 逐一检查是否私有/保留/链路本地，
 *    只要存在一个内网地址即拒绝（同时阻断 "公网域名解析到内网 IP" 的手法）。
 * 4) 连接钉住 IP：用自定义 lookup 把已校验的 IP 固定给 socket，
 *    彻底规避 DNS Rebinding（校验与连接使用同一次解析结果）。
 *
 * 另外：不跟随重定向（3xx 直接拒绝）、超时 60s、响应体上限 2MB。
 */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "instance-data",
  "169.254.169.254",
]);

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan"];

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 60000;

function v4ToLong(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const seg of parts) {
    const n = Number(seg);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    acc = acc * 256 + n;
  }
  return acc;
}

const V4_BLOCKED_RANGES: Array<[string, string]> = [
  ["0.0.0.0", "0.255.255.255"], // 本网络
  ["10.0.0.0", "10.255.255.255"], // 私有
  ["100.64.0.0", "100.127.255.255"], // CGNAT
  ["127.0.0.0", "127.255.255.255"], // 环回
  ["169.254.0.0", "169.254.255.255"], // 链路本地（含云元数据 169.254.169.254）
  ["172.16.0.0", "172.31.255.255"], // 私有
  ["192.0.0.0", "192.0.2.255"], // IETF 保留/文档
  ["192.168.0.0", "192.168.255.255"], // 私有
  ["198.18.0.0", "198.19.255.255"], // 基准测试
  ["224.0.0.0", "239.255.255.255"], // 组播
  ["240.0.0.0", "255.255.255.255"], // 保留/广播
];

export function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const long = v4ToLong(ip);
    if (long === null) return true;
    return V4_BLOCKED_RANGES.some(([from, to]) => {
      const a = v4ToLong(from);
      const b = v4ToLong(to);
      return a !== null && b !== null && long >= a && long <= b;
    });
  }
  if (version === 6) {
    const s = (ip.toLowerCase().split("%")[0] ?? ip.toLowerCase()).trim();

    // IPv6 采用保守白名单策略：只有全球单播 2000::/3 允许，
    // 其余一律拒绝。这样可覆盖 ::1 / :: / ::ffff:x.x.x.x（IPv4 映射，
    // 经 URL 规范化会变成 ::ffff:7f00:1 这类十六进制形式）/ fd00::/7 / fe80::/10
    // 等所有内网与保留地址，避免逐个形式枚举时的遗漏。
    if (s.startsWith("::")) return true; // 环回、未指定、IPv4 映射
    if (/^f[cd]/.test(s)) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(s)) return true; // 链路本地 fe80::/10

    const firstGroup = s.split(":")[0] ?? "";
    const n = Number.parseInt(firstGroup, 16);
    if (Number.isNaN(n)) return true; // 无法解析则保守拒绝
    return !(n >= 0x2000 && n <= 0x3fff); // 仅放行 2000::/3 全球单播
  }
  return true; // 非合法 IP 一律拒绝
}

/** 第 1、2 关：URL 结构与主机名黑名单。 */
export function assertSafeUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Errors.blocked("Base URL 格式不合法");
  }
  if (url.protocol !== "https:") throw Errors.blocked("Base URL 必须使用 https");
  if (url.username || url.password) throw Errors.blocked("Base URL 不得包含用户名或密码");

  // hostname 对 IPv6 字面量会带方括号（如 [::1]），必须先剥离再做 IP 判定，
  // 否则 isIP() 返回 0 会跳过整段拦截（曾导致 [::1] 被放行）。
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");

  if (BLOCKED_HOSTNAMES.has(host)) throw Errors.blocked(`禁止访问的目标主机：${host}`);
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) throw Errors.blocked(`禁止访问的内部域名：${host}`);

  const port = url.port ? Number(url.port) : 443;
  if (Number.isNaN(port) || port <= 0 || port > 65535) throw Errors.blocked("Base URL 端口不合法");
  if (port < 1024 && port !== 443) throw Errors.blocked(`禁止使用特权端口 ${port}`);

  // 主机名本身是 IP 字面量时立即校验（避免依赖 DNS 查询）
  if (isIP(host) && isBlockedIp(host)) {
    throw Errors.blocked(`禁止访问内网或保留地址：${host}`);
  }
  return url;
}

export interface ResolvedTarget {
  address: string;
  family: number;
}

/** 第 3 关：DNS 解析后逐 IP 校验（阻断"公网域名→内网 IP"绕过）。 */
export async function resolveAndValidateHost(url: URL): Promise<ResolvedTarget> {
  const host = url.hostname.replace(/^\[|\]$/g, "");

  if (isIP(host)) {
    if (isBlockedIp(host)) throw Errors.blocked(`禁止访问内网或保留地址：${host}`);
    return { address: host, family: isIP(host) };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(host, { all: true });
  } catch {
    throw Errors.upstream("域名解析", { host });
  }
  if (records.length === 0) throw Errors.upstream("域名解析", { host, reason: "无解析结果" });

  for (const r of records) {
    if (isBlockedIp(r.address)) {
      throw Errors.blocked(`目标域名解析到内网或保留地址（${r.address}），已阻断`);
    }
  }
  // 优先选 IPv4：容器/云主机常无 IPv6 出口，钉住 AAAA 会导致连接超时。
  const chosen = records.find((r) => r.family === 4) ?? records[0];
  if (!chosen) throw Errors.upstream("域名解析", { host, reason: "无解析结果" });
  return { address: chosen.address, family: chosen.family };
}

export interface SafePostOptions {
  url: string;
  headers?: Record<string, string>;
  body: string;
  timeoutMs?: number;
}

export interface SafePostResult {
  status: number;
  bodyText: string;
}

/**
 * 受控 HTTPS POST：DNS 校验 + IP 钉住 + 不跟随重定向 + 超时 + 响应体上限。
 * 返回原始状态码与响应体文本，由调用方决定业务语义。
 */
export async function safeHttpsPost(opts: SafePostOptions): Promise<SafePostResult> {
  const url = assertSafeUrl(opts.url);
  const target = await resolveAndValidateHost(url);

  // 第 4 关：把连接钉在已校验的 IP 上，杜绝二次解析被投毒（DNS Rebinding）。
  // Node 20+ 在 autoSelectFamily 路径下会以 `{ all: true }` 调用 lookup，
  // 此时必须回数组，否则抛 ERR_INVALID_IP_ADDRESS。
  type LookupCbArray = (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void;
  const pinnedLookup = ((_hostname: string, options: unknown, callback: unknown) => {
    const wantsAll = Boolean((options as { all?: boolean } | undefined)?.all);
    if (wantsAll) {
      (callback as LookupCbArray)(null, [{ address: target.address, family: target.family }]);
    } else {
      (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
        null,
        target.address,
        target.family,
      );
    }
  }) as LookupFunction;

  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;

  return new Promise<SafePostResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const req = httpsRequest(
      {
        protocol: "https:",
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        servername: url.hostname.replace(/^\[|\]$/g, ""),
        headers: {
          "Content-Length": Buffer.byteLength(opts.body).toString(),
          ...opts.headers,
        },
        lookup: pinnedLookup,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;

        // 不跟随重定向：避免通过 307 跳到未校验目标
        if (status >= 300 && status < 400) {
          res.resume();
          finish(() => reject(Errors.blocked(`目标返回重定向（HTTP ${status}），出于安全策略不予跟随`)));
          return;
        }

        let received = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) {
            req.destroy();
            finish(() => reject(Errors.upstream("模型服务", { reason: `响应体超过 ${MAX_RESPONSE_BYTES} 字节上限` })));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          finish(() => resolve({ status, bodyText: Buffer.concat(chunks).toString("utf8") }));
        });
        res.on("error", (e) => {
          finish(() => reject(Errors.upstream("模型服务", { reason: e.message })));
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(() => reject(Errors.upstream("模型服务", { reason: `请求超时（${timeoutMs}ms）` })));
    });
    req.on("error", (e) => {
      finish(() => reject(Errors.upstream("模型服务", { reason: e.message })));
    });
    req.write(opts.body);
    req.end();
  });
}
