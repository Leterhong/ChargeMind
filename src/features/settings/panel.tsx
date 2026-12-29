"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import type { ModelConfigDto } from "@/types";
import { useModelStore } from "@/stores/model-store";
import { useApi } from "@/hooks/use-api";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, Label, Switch } from "@/components/ui/primitives";
import { EmptyState, ErrorState, Loading } from "@/components/ui/states";
import { formatDate } from "@/lib/utils";
import { AmapJsapiCard } from "@/features/settings/amap-jsapi-card";

interface Health {
  database: { connected: boolean; error?: string | null };
  config: {
    webserviceKey?: boolean;
    jsapi: boolean;
    jsapiSource?: "db" | "env" | "none";
    encryptionKey?: boolean;
    adminPasswordConfigured?: boolean;
    logLevel?: string;
  };
  time: string;
}

const EMPTY_FORM = {
  displayName: "",
  modelName: "",
  modelId: "",
  baseUrl: "",
  protocol: "openai_chat_completions",
  apiKey: "",
  timeoutMs: "30000",
  maxTokens: "4096",
  toolCalling: false,
  temperature: "0.3",
  contextWindow: "",
  notes: "",
};

export function SettingsPanel({ role = "admin" }: { role?: "admin" | "visitor" }) {
  const { configs, loaded, load } = useModelStore();
  // 平台系统状态只给管理员看；普通用户不请求、也不接收运维诊断数据。
  const health = useApi<Health>(role === "admin" ? "/api/health" : null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [testBusy, setTestBusy] = useState<string | null>(null);
  const [testMsg, setTestMsg] = useState<Record<string, { tone: "ok" | "err"; text: string }>>({});

  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);

  const set = useCallback((k: keyof typeof EMPTY_FORM) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  }, []);

  async function create() {
    if (!form.displayName.trim() || !form.modelName.trim() || !form.modelId.trim() || !form.baseUrl.trim() || !form.apiKey.trim()) {
      setMsg({ tone: "err", text: "请填写配置名称、模型名称、模型标识、API Base URL 和 API Key" });
      return;
    }
    if (!/^https:\/\//i.test(form.baseUrl.trim())) {
      setMsg({ tone: "err", text: "API Base URL 必须以 https:// 开头" });
      return;
    }
    if (form.apiKey.trim().length < 8) {
      setMsg({ tone: "err", text: "API Key 格式过短，请检查后重试" });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await api.post<ModelConfigDto>("/api/model-config", {
        ...form,
        timeoutMs: Number(form.timeoutMs) || 30000,
        maxTokens: Number(form.maxTokens) || 4096,
        temperature: Number(form.temperature) || 0.3,
        contextWindow: form.contextWindow ? Number(form.contextWindow) : undefined,
      });
      setForm(EMPTY_FORM);
      await load();
      setMsg({ tone: "ok", text: "模型配置已保存（密钥已加密存储，不会回传前端）" });
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "保存失败" });
    } finally {
      setBusy(false);
    }
  }

  async function test(c: ModelConfigDto, mode: "chat" | "tools") {
    setTestBusy(`${c.id}:${mode}`);
    setTestMsg((m) => ({ ...m, [c.id]: { tone: "ok", text: mode === "chat" ? "测试中…" : "探测中…" } }));
    try {
      const r = await api.post<{ ok: boolean; latencyMs: number; preview?: string; supported?: boolean; note?: string }>("/api/model-config/test", { id: c.id, mode });
      setTestMsg((m) => ({
        ...m,
        [c.id]: {
          tone: mode === "tools" && !r.supported ? "err" : "ok",
          text:
            mode === "chat"
              ? `连接成功 ${r.latencyMs}ms：${r.preview ?? ""}`
              : `${r.supported ? "支持" : "不支持"}原生工具调用（${r.latencyMs}ms）：${r.note ?? ""}`,
        },
      }));
      if (mode === "tools") await load();
    } catch (e) {
      setTestMsg((m) => ({ ...m, [c.id]: { tone: "err", text: e instanceof ApiClientError ? e.message : "测试失败" } }));
    } finally {
      setTestBusy(null);
    }
  }

  async function probe(c: ModelConfigDto) {
    setTestBusy(`${c.id}:probe`);
    setTestMsg((m) => ({ ...m, [c.id]: { tone: "ok", text: "完整能力探测中（会产生模型调用费用）…" } }));
    try {
      const r = await api.post<{
        toolsUsable: boolean;
        chat: { status: string };
        stream: { status: string };
        tools: { status: string };
        toolResult: { status: string };
        multiTurn: { status: string };
        json: { status: string };
      }>("/api/model-config/probe", { id: c.id });
      setTestMsg((m) => ({
        ...m,
        [c.id]: {
          tone: r.toolsUsable ? "ok" : "err",
          text: `对话 ${r.chat.status} · 流式 ${r.stream.status} · 工具 ${r.tools.status} · 工具结果 ${r.toolResult.status} · 多轮 ${r.multiTurn.status} · JSON ${r.json.status}；工具链${r.toolsUsable ? "可用" : "不可用（任务会显式降级）"}`,
        },
      }));
      await load();
    } catch (e) {
      setTestMsg((m) => ({ ...m, [c.id]: { tone: "err", text: e instanceof ApiClientError ? e.message : "能力探测失败" } }));
    } finally {
      setTestBusy(null);
    }
  }

  async function toggle(c: ModelConfigDto) {
    try {
      await api.patch<ModelConfigDto>("/api/model-config", { id: c.id, enabled: !c.enabled });
      await load();
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "更新失败" });
    }
  }

  async function remove(c: ModelConfigDto) {
    try {
      await api.del<{ deleted: string }>(`/api/model-config?id=${encodeURIComponent(c.id)}`);
      await load();
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "删除失败" });
    }
  }

  const savedModelsCard = (
    <Card>
      <CardHeader>
        <CardTitle>我的模型配置（已保存 {configs.length} 个）</CardTitle>
        <CardDescription>
          {configs.length === 0 ? "当前账号还没有模型配置" : `当前账号已保存 ${configs.length} 个配置，其中 ${configs.filter((c) => c.enabled).length} 个启用`}；列表仅显示密钥尾4位提示
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!loaded ? (
          <Loading />
        ) : configs.length === 0 ? (
          <EmptyState title="当前账号还没有模型配置" hint="添加并启用后 AI 助手页才会调用模型" />
        ) : (
          <div className="space-y-2">
            {configs.map((c) => (
              <div key={c.id} className="flex items-center gap-3 rounded-lg border border-surface-border p-3 text-[13px]">
                <KeyRound size={15} className="shrink-0 text-ink-muted" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{c.displayName}</span>
                    <Badge tone={c.enabled ? "teal" : "gray"}>{c.enabled ? "启用" : "停用"}</Badge>
                  </div>
                  <div className="truncate text-xs text-ink-muted">
                    {c.modelName} · {c.modelId} · {c.baseUrl} · 密钥 {c.apiKeyHint}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-ink-muted">
                    <span>更新于 {formatDate(c.updatedAt)}</span>
                    <Badge tone={c.toolCallingSupported === "supported" ? "teal" : c.toolCallingSupported === "unsupported" ? "amber" : "gray"}>
                      工具调用：{c.toolCallingSupported === "supported" ? "实测支持" : c.toolCallingSupported === "unsupported" ? "实测不支持" : "未探测"}
                    </Badge>
                    <span>超时 {c.timeoutMs}ms · {c.maxTokens} tokens</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <Button variant="ghost" size="sm" disabled={testBusy === `${c.id}:chat` || !c.enabled} onClick={() => void test(c, "chat")}>测试连接</Button>
                    <Button variant="ghost" size="sm" disabled={testBusy === `${c.id}:tools` || !c.enabled} onClick={() => void test(c, "tools")}>探测工具调用</Button>
                    <Button variant="ghost" size="sm" disabled={testBusy === `${c.id}:probe` || !c.enabled} onClick={() => void probe(c)}>完整能力探测</Button>
                  </div>
                  {testMsg[c.id] && (
                    <div className={`mt-1 text-[11px] ${testMsg[c.id]!.tone === "ok" ? "text-accent" : "text-danger"}`}>{testMsg[c.id]!.text}</div>
                  )}
                </div>
                <Switch checked={c.enabled} onCheckedChange={() => toggle(c)} aria-label={`切换 ${c.displayName}`} />
                <Button variant="ghost" size="icon" onClick={() => remove(c)} aria-label={`删除 ${c.displayName}`}>
                  <Trash2 size={15} className="text-danger" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );

  const dataComplianceCard = (
    <Card>
      <CardHeader>
        <CardTitle>数据源与合规说明</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-[13px] leading-relaxed text-ink">
        <p>· 业务数据仅通过高德开放平台 Web 服务 API（服务端）与 JSAPI（前端展示）获取，遵守开放平台服务条款。</p>
        <p>· 千舆平台内分析数据不外带；库内阶段0样本为平台内验证结果的演示引用，正式取数走开放平台通路。</p>
        <p>· JSAPI Key 与 Web 服务 Key 是不同类型，需在控制台分别申请；服务端 Key 不出现在任何前端响应中。</p>
        <p>· 坐标系 GCJ02；评分口径 demo_v0 为演示公式，正式权重需业务验证后替换。</p>
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-4 p-5">
      <div className="grid gap-4 xl:grid-cols-2">
      {/* 模型配置 */}
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>我的 AI 模型配置（仅当前账号可见）</CardTitle>
            <CardDescription>
              这里只显示当前账号自己的模型配置，其他访问者看不到、也不能使用。系统没有平台共享模型 Key；未保存配置时不会发起模型调用。密钥经 AES-256-GCM 加密存储，任何接口不回传。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[12px] leading-relaxed text-amber-800">
              公共部署提示：请使用你自己的模型 API Key。本站不提供平台共享 Key；你的模型配置只对当前浏览器生效，更换浏览器或清除 Cookie 后需要重新配置。
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <Label htmlFor="mc-name">配置名称</Label>
                <Input id="mc-name" placeholder="如：我的分析模型" value={form.displayName} onChange={set("displayName")} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mc-model">模型名称（展示用）</Label>
                <Input id="mc-model" placeholder="自定义展示名" value={form.modelName} onChange={set("modelName")} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="mc-id">模型标识（请求体 model 字段）</Label>
              <Input id="mc-id" placeholder="由您的服务商提供" value={form.modelId} onChange={set("modelId")} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mc-url">API Base URL（https）</Label>
              <Input id="mc-url" placeholder="https://your-provider.example/v1" value={form.baseUrl} onChange={set("baseUrl")} />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <span className="block text-[12.5px] font-medium text-ink">API 兼容协议</span>
                {/* 后端目前只支持 openai_chat_completions 一种协议，没有可选项就不放原生下拉框
                    （浏览器系统菜单的样式无法与平台统一）。以后支持多协议时再换成自绘下拉。 */}
                <div
                  id="mc-proto"
                  role="text"
                  aria-label="API 兼容协议：OpenAI Chat Completions 兼容，当前唯一支持"
                  className="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-[#d9e3ef] bg-[#f8fafd] px-3.5 text-[13.5px] text-ink"
                >
                  <span className="truncate">OpenAI Chat Completions 兼容</span>
                  <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium text-accent">当前唯一支持</span>
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="mc-key">API Key（仅提交，不回显）</Label>
                <Input id="mc-key" type="password" autoComplete="new-password" placeholder="输入后加密存储" value={form.apiKey} onChange={set("apiKey")} />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <Label htmlFor="mc-timeout">超时（ms）</Label>
                <Input id="mc-timeout" type="number" min={3000} max={120000} value={form.timeoutMs} onChange={set("timeoutMs")} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mc-tokens">最大输出 Token（默认 4096）</Label>
                <Input id="mc-tokens" type="number" min={128} max={32000} value={form.maxTokens} onChange={set("maxTokens")} />
                <p className="text-[10px] leading-snug text-ink-muted">DeepSeek V3（deepseek-chat）最高 8192；其他模型按供应商上限填写（本站最高 32000）。</p>
              </div>
              <div className="flex items-end gap-2 pb-2">
                <Switch checked={form.toolCalling} onCheckedChange={(v) => setForm((f) => ({ ...f, toolCalling: v }))} aria-label="声明支持工具调用" />
                <span className="text-xs text-ink-muted">声明支持工具调用（仍需实测）</span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <Label htmlFor="mc-temp">温度（0~2）</Label>
                <Input id="mc-temp" type="number" step="0.1" min={0} max={2} value={form.temperature} onChange={set("temperature")} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mc-ctx">上下文长度备注（tokens）</Label>
                <Input id="mc-ctx" type="number" min={1000} placeholder="由供应商提供，可留空" value={form.contextWindow} onChange={set("contextWindow")} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="mc-notes">能力备注</Label>
              <Input id="mc-notes" placeholder="如：仅支持文本、上下文长度等" value={form.notes} onChange={set("notes")} />
            </div>
            <Button onClick={create} disabled={busy}>
              <Plus size={14} /> 保存配置
            </Button>
            {msg && (
              <div className={`rounded-lg p-2 text-xs ${msg.tone === "ok" ? "bg-accent-soft text-accent" : "bg-red-50 text-danger"}`} role="status">
                {msg.text}
              </div>
            )}
          </CardContent>
        </Card>

{role === "admin" && savedModelsCard}
      </div>

      {/* 平台系统状态仅管理员可见；个人 BYOK 配置在下方卡片 */}
      <div className="space-y-4">
        {role === "admin" && <Card>
          <CardHeader>
            <CardTitle>平台系统状态（仅管理员可见）</CardTitle>
            <CardDescription>以下为服务器环境与平台默认配置，不代表你的个人 BYOK 状态；个人 Key 状态见下方「我的高德配置」</CardDescription>
          </CardHeader>
          <CardContent>
            {health.loading ? (
              <Loading />
            ) : health.error ? (
              <ErrorState error={health.error} onRetry={health.reload} />
            ) : health.data ? (
              <div className="space-y-2 text-sm">
                <Row label="PostgreSQL" ok={health.data.database.connected} hint={health.data.database.error ?? "连接正常"} />
                <Row label="密钥加密配置" ok={health.data.config.encryptionKey === true} hint="CONFIG_ENCRYPTION_KEY 格式合法" />
                <Row label="管理员密码" ok={health.data.config.adminPasswordConfigured !== false} hint={health.data.config.adminPasswordConfigured === false ? "未配置：需设置 ADMIN_PASSWORD，否则无法登录" : "已配置（服务端环境变量）"} />
                <Row label="平台默认 Web 服务 Key" ok={health.data.config.webserviceKey === true} hint={health.data.config.webserviceKey ? "平台默认已配置（AMAP_WEBSERVICE_KEY，仅管理员/历史任务回退用）" : "平台默认未配置；管理员或用户需填写自己的 Web 服务 Key"} />
                <Row label="平台默认 JSAPI 地图" ok={health.data.config.jsapi} hint={health.data.config.jsapi ? `平台默认已配置（来源：${health.data.config.jsapiSource === "db" ? "全站旧设置" : "环境变量"}）；个人 JSAPI 在下方单独配置` : "平台默认未配置；可在下方填写个人 JSAPI"} />
                <div className="flex items-center justify-between border-t border-surface-border pt-2 text-xs text-ink-muted">
                  <span>{health.data.config.logLevel ? `日志级别：${health.data.config.logLevel} · ` : ""}检查时间 {formatDate(health.data.time)}</span>
                  <Button variant="ghost" size="sm" onClick={health.reload}>
                    <RefreshCw size={13} /> 刷新
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>}

        <AmapJsapiCard />

        {role !== "admin" && savedModelsCard}

        {role === "admin" && dataComplianceCard}
      </div>
      </div>
      {role !== "admin" && dataComplianceCard}
    </div>
  );
}

function Row({ label, ok, hint }: { label: string; ok: boolean; hint: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="font-medium">{label}</span>
      <Badge tone={ok ? "teal" : "amber"} className="ml-auto">{ok ? "正常" : "待配置"}</Badge>
      <span className="hidden max-w-[45%] truncate text-xs text-ink-muted lg:inline" title={hint}>{hint}</span>
    </div>
  );
}
