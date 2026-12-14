/**
 * V2.10 Phase 1.0：AI 复盘 API 真实 HTTP 验证。
 *
 * 需要本地 Next.js 服务在 127.0.0.1:3000 运行。
 * 使用真实任务 cmxmyf0pz0002ez4gtlbawgo7 与已有真实 AI 复盘；
 * POST 默认 AI 路径会命中同一事实输入的 completed 版本，不重复消耗模型调用。
 */
export {};

const BASE = process.env.API_BASE ?? "http://127.0.0.1:3000";
const PW = process.env.ADMIN_PASSWORD ?? "";
const TASK_ID = "cmxmyf0pz0002ez4gtlbawgo7";

if (!PW) {
  console.error("缺少 ADMIN_PASSWORD");
  process.exit(1);
}
let pass = 0;
let fail = 0;
const ck = (name: string, ok: boolean, detail = "") => {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const jar = new Map<string, string>();
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");

async function req(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body) headers["Content-Type"] = "application/json";
  headers.Cookie = cookie();
  const res = await fetch(BASE + path, { ...init, headers, body: init.body ? JSON.stringify(init.body) : undefined });
  const set = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of set) {
    const m = /^\s*([^=;]+)=([^;]*)/.exec(sc || "");
    if (m) jar.set(m[1]!, m[2]!);
  }
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}

async function main() {
  const login = await req("/api/auth/login", { method: "POST", body: { password: PW } });
  ck("P1-API0 管理员登录", login.status === 200, String(login.status));
  const switchCity = await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });
  ck("P1-API0 切换深圳", switchCity.status === 200, String(switchCity.status));

  const context = await req(`/api/agent/tasks/${TASK_ID}/reflection/context`);
  ck(
    "P1-API1 context 返回确定性事实快照",
    context.status === 200 &&
      context.json?.data?.inputFingerprint?.length === 64 &&
      context.json?.data?.context?.task?.id === TASK_ID &&
      context.json?.data?.context?.evidence?.length === 20 &&
      context.json?.data?.context?.decisions?.selected?.decisionType === "further_investigation",
    `${context.status} fingerprint=${context.json?.data?.inputFingerprint?.slice(0, 12)}`,
  );
  ck(
    "P1-API2 context 显式保留未知项，不伪造时效/覆盖/可信度",
    context.json?.data?.context?.dataSufficiency?.timeliness?.status === "unknown" &&
      context.json?.data?.context?.dataSufficiency?.spatialCoverage?.status === "unknown" &&
      context.json?.data?.context?.dataSufficiency?.sourceCredibility?.status === "unknown",
  );

  const defaultLatest = await req(`/api/agent/tasks/${TASK_ID}/reflection`);
  ck(
    "P1-API2b GET 默认仍返回确定性复盘",
    defaultLatest.status === 200 && defaultLatest.json?.data?.reflection?.engine === "deterministic" && defaultLatest.json?.data?.reflection?.kind === "task_complete",
    `${defaultLatest.status} engine=${defaultLatest.json?.data?.reflection?.engine}`,
  );

  const latest = await req(`/api/agent/tasks/${TASK_ID}/reflection?engine=ai`);
  const reflection = latest.json?.data?.reflection;
  ck(
    "P1-API3 GET ?engine=ai 返回真实 AI 复盘",
    latest.status === 200 && reflection?.engine === "ai" && reflection?.status === "completed" && reflection?.structuredResult,
    `${latest.status} id=${reflection?.id}`,
  );
  ck(
    "P1-API4 AI 复盘保留模型审计字段",
    reflection?.modelProvider === "api.deepseek.com" &&
      reflection?.modelName === "DeepSeek Chat" &&
      reflection?.promptVersion === "v210-phase1.0-reflection-v1" &&
      reflection?.inputTokens > 0 &&
      reflection?.outputTokens > 0,
  );
  ck("P1-API5 AI 复盘有结构化 findings", reflection?.findings?.length >= 1 && reflection?.findings?.every((f: any) => f.factualBasis), `${reflection?.findings?.length}`);

  const detail = await req(`/api/agent/tasks/${TASK_ID}/reflection/${reflection?.id}`);
  ck(
    "P1-API6 单次复盘详情可读，且不跨任务",
    detail.status === 200 && detail.json?.data?.reflection?.id === reflection?.id && detail.json?.data?.reflection?.rawModelOutput,
    String(detail.status),
  );

  const post = await req(`/api/agent/tasks/${TASK_ID}/reflection`, { method: "POST", body: {} });
  ck(
    "P1-API7 POST 默认 AI，同一事实输入幂等返回 completed",
    post.status === 200 && post.json?.data?.created === false && post.json?.data?.status === "completed" && post.json?.data?.reflection?.id === reflection?.id,
    `${post.status} created=${post.json?.data?.created} status=${post.json?.data?.status}`,
  );

  const badRevision = await req(`/api/agent/tasks/${TASK_ID}/reflection/context?decisionRevisionId=not-a-real-revision`);
  ck("P1-API8 不存在的决策历史版本被拒绝", badRevision.status === 422, String(badRevision.status));

  await req("/api/city/switch", { method: "POST", body: { cityKey: "510100" } });
  const crossContext = await req(`/api/agent/tasks/${TASK_ID}/reflection/context`);
  const crossDetail = await req(`/api/agent/tasks/${TASK_ID}/reflection/${reflection?.id}`);
  ck("P1-API9 跨城市 context 被拒绝", crossContext.status === 403, String(crossContext.status));
  ck("P1-API10 跨城市详情被拒绝", crossDetail.status === 403, String(crossDetail.status));
  await req("/api/city/switch", { method: "POST", body: { cityKey: "440300" } });

  const oldCookie = jar.get("cm_sess");
  jar.delete("cm_sess");
  const unauth = await req(`/api/agent/tasks/${TASK_ID}/reflection/context`);
  ck("P1-API11 未登录读取被拒绝", unauth.status === 401, String(unauth.status));
  if (oldCookie) jar.set("cm_sess", oldCookie);

  await req("/api/auth/logout", { method: "POST" }).catch(() => undefined);
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
