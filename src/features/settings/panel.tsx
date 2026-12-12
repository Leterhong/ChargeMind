"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import type { ModelConfigDto } from "@/types";
import { useModelStore } from "@/stores/model-store";
import { useApi } from "@/hooks/use-api";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Badge, Label, Switch } from "@/components/ui/primitives";
import { EmptyState, ErrorState, Loading } from "@/components/ui/states";
import { formatDate } from "@/lib/utils";
import { AmapJsapiCard } from "@/features/settings/amap-jsapi-card";

interface Health {
  database: { connected: boolean; error: string | null };
  config: {
    webserviceKey: boolean;
    jsapi: boolean;
    jsapiSource?: "db" | "env" | "none";
    encryptionKey: boolean;
    adminPasswordConfigured?: boolean;
    logLevel: string;
  };
  time: string;
}

const EMPTY_FORM = { displayName: "", modelName: "", modelId: "", baseUrl: "", protocol: "openai_chat_completions", apiKey: "" };

export function SettingsPanel() {
  const { configs, loaded, load } = useModelStore();
  const health = useApi<Health>("/api/health");
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);

  const set = useCallback((k: keyof typeof EMPTY_FORM) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  }, []);

  async function create() {
    setBusy(true);
    setMsg(null);
    try {
      await api.post<ModelConfigDto>("/api/model-config", form);
      setForm(EMPTY_FORM);
      await load();
      setMsg({ tone: "ok", text: "模型配置已保存（密钥已加密存储，不会回传前端）" });
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "保存失败" });
    } finally {
      setBusy(false);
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

  return (
    <div className="grid gap-4 p-5 xl:grid-cols-2">
      {/* 模型配置 */}
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>AI 模型配置（用户自行配置）</CardTitle>
            <CardDescription>
              无默认供应商、无内置密钥；未配置时系统不会发起任何模型调用。密钥经 AES-256-GCM 加密存储，任何接口不回传。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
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
                <Label htmlFor="mc-proto">API 兼容协议</Label>
                <Select id="mc-proto" value={form.protocol} onChange={set("protocol")}>
                  <option value="openai_chat_completions">OpenAI Chat Completions 兼容</option>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="mc-key">API Key（仅提交，不回显）</Label>
                <Input id="mc-key" type="password" autoComplete="new-password" placeholder="输入后加密存储" value={form.apiKey} onChange={set("apiKey")} />
              </div>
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

        <Card>
          <CardHeader>
            <CardTitle>已保存配置（{configs.length}）</CardTitle>
            <CardDescription>列表仅显示密钥尾4位提示</CardDescription>
          </CardHeader>
          <CardContent>
            {!loaded ? (
              <Loading />
            ) : configs.length === 0 ? (
              <EmptyState title="暂无模型配置" hint="添加后 AI 助手页可启用解读功能" />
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
                      <div className="text-[11px] text-ink-muted">更新于 {formatDate(c.updatedAt)}</div>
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
      </div>

      {/* 系统状态与数据源 */}
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>系统状态</CardTitle>
            <CardDescription>来自 /api/health 实时检查</CardDescription>
          </CardHeader>
          <CardContent>
            {health.loading ? (
              <Loading />
            ) : health.error ? (
              <ErrorState error={health.error} onRetry={health.reload} />
            ) : health.data ? (
              <div className="space-y-2 text-sm">
                <Row label="PostgreSQL" ok={health.data.database.connected} hint={health.data.database.error ?? "连接正常"} />
                <Row label="密钥加密配置" ok={health.data.config.encryptionKey} hint="CONFIG_ENCRYPTION_KEY 格式合法" />
                <Row label="管理员密码" ok={health.data.config.adminPasswordConfigured !== false} hint={health.data.config.adminPasswordConfigured === false ? "未配置：需设置 ADMIN_PASSWORD，否则无法登录" : "已配置（服务端环境变量）"} />
                <Row label="Web 服务取数 Key" ok={health.data.config.webserviceKey} hint={health.data.config.webserviceKey ? "AMAP_WEBSERVICE_KEY 已配置" : "未配置：设置 .env 中 AMAP_WEBSERVICE_KEY（Web服务类型）"} />
                <Row label="JSAPI 地图" ok={health.data.config.jsapi} hint={health.data.config.jsapi ? `已配置（来源：${health.data.config.jsapiSource === "db" ? "设置页" : "环境变量"}）` : "未配置：可在下方「高德 Web端 JS API 配置」中填写"} />
                <div className="flex items-center justify-between border-t border-surface-border pt-2 text-xs text-ink-muted">
                  <span>日志级别：{health.data.config.logLevel} · 检查时间 {formatDate(health.data.time)}</span>
                  <Button variant="ghost" size="sm" onClick={health.reload}>
                    <RefreshCw size={13} /> 刷新
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <AmapJsapiCard />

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
      </div>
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