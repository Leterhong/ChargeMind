type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function level(): Level {
  const v = process.env.LOG_LEVEL;
  if (v === "debug" || v === "info" || v === "warn" || v === "error") return v;
  return "info";
}

/** 结构化日志：单行 JSON，敏感字段脱敏。 */
function emit(lv: Level, msg: string, ctx?: Record<string, unknown>) {
  if (ORDER[lv] < ORDER[level()]) return;
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ctx ?? {})) {
    if (/key|secret|password|token|authorization/i.test(k)) {
      safe[k] = "[REDACTED]";
    } else if (v instanceof Error) {
      safe[k] = { name: v.name, message: v.message };
    } else {
      safe[k] = v;
    }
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