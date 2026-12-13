"use client";

import { useCallback, useEffect, useState } from "react";
import { Trash2, Map as MapIcon, RefreshCw, ShieldCheck } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, Label } from "@/components/ui/primitives";
import { Loading } from "@/components/ui/states";
import { formatDate } from "@/lib/utils";

/**
 * 接口返回的**脱敏**配置（V2.4）：
 * 只告诉页面"是否已配置 / 来自哪里 / 首尾 4 位 hint"，绝不回传 Key 与安全密钥明文。
 */
interface AmapCfg {
  configured: boolean;
  source: "db" | "env" | "none";
  updatedAt: string | null;
  keyHint: string | null;
  securityHint: string | null;
}

/**
 * 高德「Web端 JS API」配置卡片。
 * - 已配置时只显示"已配置 + 脱敏 hint"，输入框保持空白（留空 = 保持不变）；
 * - 需要更换时成对输入新的 Key 与安全密钥，保存后立即生效（无需重启）；
 * - 清除配置走独立的 clear 动作，避免"空值即清除"的误操作。
 */
export function AmapJsapiCard() {
  const [cfg, setCfg] = useState<AmapCfg | null>(null);
  const [key, setKey] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.get<AmapCfg>("/api/settings/amap");
      setCfg(data);
      // 注意：不回填任何密钥值，输入框只用于"输入新值"
      setKey("");
      setCode("");
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "读取失败" });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!key.trim() || !code.trim()) {
      setMsg({ tone: "err", text: "请成对输入新的 JSAPI Key 与安全密钥（留空表示保持不变）" });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const data = await api.put<AmapCfg>("/api/settings/amap", { key: key.trim(), securityCode: code.trim() });
      setCfg(data);
      setKey("");
      setCode("");
      setMsg({ tone: "ok", text: "已保存并生效。刷新地图页面即可加载底图（密钥不再回显）。" });
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "保存失败" });
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    setBusy(true);
    setMsg(null);
    try {
      const data = await api.put<AmapCfg>("/api/settings/amap", { clear: true });
      setCfg(data);
      setKey("");
      setCode("");
      setMsg({ tone: "ok", text: "已清除运行时配置，回落为环境变量（若有）。" });
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "清除失败" });
    } finally {
      setBusy(false);
    }
  }

  const sourceLabel =
    cfg?.source === "db" ? "设置页（数据库）" : cfg?.source === "env" ? "环境变量" : "未配置";
  const bothFilled = Boolean(key.trim() && code.trim());
  const oneFilled = Boolean(key.trim()) !== Boolean(code.trim());

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MapIcon size={15} className="text-primary" />
          高德「Web端 JS API」配置
        </CardTitle>
        <CardDescription>
          用于前端地图底图渲染。注意：与 Web 服务 Key 是不同类型，需在高德控制台分别申请「Web端(JS API)」。
          保存后立即生效，无需重启容器。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {!cfg ? (
          <Loading />
        ) : (
          <form onSubmit={save} className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="text-ink-muted">当前状态</span>
              <Badge tone={cfg.configured ? "teal" : "amber"}>{cfg.configured ? "已配置" : "未配置"}</Badge>
              <span className="text-ink-muted">来源</span>
              <Badge tone={cfg.source === "none" ? "amber" : "gray"}>{sourceLabel}</Badge>
              {cfg.updatedAt && <span className="text-ink-muted">更新于 {formatDate(cfg.updatedAt)}</span>}
              <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={load} disabled={busy}>
                <RefreshCw size={13} /> 刷新状态
              </Button>
            </div>

            {cfg.configured && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-100 bg-emerald-50 px-2.5 py-1.5 text-[11.5px] text-accent">
                <ShieldCheck size={13} />
                <span>已配置（Key {cfg.keyHint ?? "••••"} · 安全密钥 {cfg.securityHint ?? "••••"}），出于安全考虑不再显示明文。</span>
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="amap-jsapi-key">JSAPI Key（Web端 JS API 类型）</Label>
              <Input
                id="amap-jsapi-key"
                placeholder={cfg.configured ? `已配置（${cfg.keyHint ?? "••••"}），如需更换请输入新 Key` : "例如 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d"}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="amap-jsapi-code">安全密钥 securityJsCode（配套）</Label>
              <Input
                id="amap-jsapi-code"
                placeholder={cfg.configured ? `已配置（${cfg.securityHint ?? "••••"}），如需更换请输入新安全密钥` : "与上述 Key 配套的安全密钥"}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            </div>
            {oneFilled && (
              <p className="text-[11px] text-warning" role="alert">
                必须成对输入：只换其中一个会导致地图空白。
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={busy || !bothFilled}>
                保存并生效
              </Button>
              <Button type="button" variant="outline" onClick={clear} disabled={busy || cfg.source === "none"}>
                <Trash2 size={13} /> 清除配置
              </Button>
              {cfg.configured && <span className="text-[11px] text-ink-muted">留空保持不变</span>}
            </div>
            {msg && (
              <div
                className={`rounded-lg p-2 text-xs ${msg.tone === "ok" ? "bg-accent-soft text-accent" : "bg-red-50 text-danger"}`}
                role="status"
              >
                {msg.text}
              </div>
            )}
            <p className="text-[11px] leading-relaxed text-ink-muted">
              Key 与安全密钥必须成对配套，否则地图空白并提示错误；生产环境建议在高德控制台为该 Key 配置域名白名单。
              未配置时地图区显示配置指引，其余空间分析功能不受影响。接口只返回脱敏信息，密钥不会出现在设置页与接口响应中。
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
