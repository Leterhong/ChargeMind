type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function level(): Level {
  const v = process.env.LOG_LEVEL;
  if (v === "debug" || v === "info" || v === "warn" || v === "error") return v;
  return "info";
}

const SENSITIVE_KEY = /key|secret|password|passwd|token|authorization|cookie|session/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[TRUNCATED]";
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? "[REDACTED]" : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && value.length > 4000) return `${value.slice(0, 4000)}…`;
  return value;
}

/** 结构化日志：单行 JSON，敏感字段递归脱敏。 */
function emit(lv: Level, msg: string, ctx?: Record<string, unknown>) {
  if (ORDER[lv] < ORDER[level()]) return;
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ctx ?? {})) {
    safe[k] = SENSITIVE_KEY.test(k) ? "[REDACTED]" : redact(v);
  }
  const line = JSON.stringify({ ts: new Date().toISOString(), level: lv, msg, ...safe });
  if (lv === "error") console.error(line);
  else if (lv === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (msg: string, ctx?: Record<string, unknown>) => emit("debug", msg, ctx),
  info: (msg: string, ctx?: Record<string, unknown>) => emit("info", msg, ctx),
  warn: (msg: string, ctx?: Record<string, unknown>) => emit("warn", msg, ctx),
  error: (msg: string, ctx?: Record<string, unknown>) => emit("error", msg, ctx),
};
