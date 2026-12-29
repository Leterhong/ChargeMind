"use client";

import { useCallback, useEffect, useState } from "react";
import { Trash2, Map as MapIcon, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, Label } from "@/components/ui/primitives";
import { Loading } from "@/components/ui/states";
import { formatDate } from "@/lib/utils";

interface AmapCfg {
  configured: boolean;
  ownJsapi: boolean;
  ownWebService: boolean;
  jsapiKeyHint: string | null;
  securityHint: string | null;
  webServiceHint: string | null;
  updatedAt: string | null;
  platformJsapiConfigured: boolean;
  platformWebServiceConfigured: boolean;
}

/**
 * 我的高德配置（BYOK）：
 * - Web端 JS API Key + 安全密钥：只影响当前账号看到的地图底图；
 * - Web 服务 Key：用于当前账号创建的采集任务，结果写入全城共享城市数据集。
 * 两项都按登录账号隔离、加密保存，只显示脱敏 hint；未配置个人 Key 时回退平台默认（若有）。
 */
export function AmapJsapiCard() {
  const [cfg, setCfg] = useState<AmapCfg | null>(null);
  const [key, setKey] = useState("");
  const [code, setCode] = useState("");
  const [webKey, setWebKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.get<AmapCfg>("/api/settings/amap");
      setCfg(data);
      setKey("");
      setCode("");
      setWebKey("");
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "读取失败" });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const payload: Record<string, string> = {};
    if (key.trim() || code.trim()) {
      if (!key.trim() || !code.trim()) {
        setMsg({ tone: "err", text: "JSAPI Key 与安全密钥必须成对输入" });
        return;
      }
      payload.key = key.trim();
      payload.securityCode = code.trim();
    }
    if (webKey.trim()) payload.webServiceKey = webKey.trim();
    if (Object.keys(payload).length === 0) {
      setMsg({ tone: "err", text: "请填写自己的 JSAPI Key（成对）或 Web 服务 Key；留空表示保持不变" });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const data = await api.put<AmapCfg>("/api/settings/amap", payload);
      setCfg(data);
      setKey("");
      setCode("");
      setWebKey("");
      setMsg({ tone: "ok", text: "已保存到当前账号（密钥不回显）。刷新地图页面后使用你的 JSAPI；新建的采集任务使用你的 Web 服务 Key。" });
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
      setWebKey("");
      setMsg({ tone: "ok", text: "已清除我的高德配置；之后使用平台默认配置（若有）。" });
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "清除失败" });
    } finally {
      setBusy(false);
    }
  }

  const bothFilled = Boolean(key.trim() && code.trim());
  const oneFilled = Boolean(key.trim()) !== Boolean(code.trim());

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MapIcon size={15} className="text-primary" />
          我的高德配置（BYOK）
        </CardTitle>
        <CardDescription>
          跟模型配置一样按访问者隔离：填你自己的高德 Key，用自己的配额看图与采集。采集结果写入全城共享数据集，其他人也能同步看到新增的 POI 和类别完整度。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {!cfg ? (
          <Loading />
        ) : (
          <form onSubmit={save} className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="text-ink-muted">我的个人 Key</span>
              <Badge tone={cfg.configured ? "teal" : "amber"}>{cfg.configured ? "已配置我的 Key" : "未配置我的 Key"}</Badge>
              {cfg.updatedAt && <span className="text-ink-muted">更新于 {formatDate(cfg.updatedAt)}</span>}
              <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={load} disabled={busy}>
                <RefreshCw size={13} /> 刷新状态
              </Button>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-lg border border-surface-border bg-surface-muted/30 px-2.5 py-2 text-[11.5px]">
                <div className="flex items-center gap-1.5 font-medium text-ink">地图底图（JSAPI）</div>
                <div className="mt-1 text-ink-muted">
                  {cfg.ownJsapi ? `个人 Key 已配置：使用我的 Key ${cfg.jsapiKeyHint ?? "••••"} · 安全密钥 ${cfg.securityHint ?? "••••"}` : cfg.platformJsapiConfigured ? "个人 Key 未配置 · 当前生效：平台默认底图（管理员管理）" : "个人 Key 未配置 · 平台也无默认 Key（地图区会显示配置指引）"}
                </div>
              </div>
              <div className="rounded-lg border border-surface-border bg-surface-muted/30 px-2.5 py-2 text-[11.5px]">
                <div className="flex items-center gap-1.5 font-medium text-ink">数据采集（Web 服务 Key）</div>
                <div className="mt-1 text-ink-muted">
                  {cfg.ownWebService ? `个人 Key 已配置：使用我的 Key ${cfg.webServiceHint ?? "••••"}` : "个人 Key 未配置 · 普通账号采集前需填写自己的 Web 服务 Key"}
                </div>
              </div>
            </div>

            {cfg.configured && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-100 bg-emerald-50 px-2.5 py-1.5 text-[11.5px] text-accent">
                <ShieldCheck size={13} />
                <span>个人密钥仅加密保存在当前账号下，不回显明文，也不与其他人共享。</span>
              </div>
            )}

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="amap-jsapi-key">我的 JSAPI Key（Web端 JS API 类型）</Label>
                <Input
                  id="amap-jsapi-key"
                  placeholder={cfg.ownJsapi ? `已配置（${cfg.jsapiKeyHint ?? "••••"}），留空保持不变` : "用于你自己的地图底图"}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="amap-jsapi-code">我的 JSAPI 安全密钥 securityJsCode</Label>
                <Input
                  id="amap-jsapi-code"
                  placeholder={cfg.ownJsapi ? `已配置（${cfg.securityHint ?? "••••"}），留空保持不变` : "与 JSAPI Key 配套的安全密钥"}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="amap-webservice-key">我的 Web 服务 Key（采集数据用）</Label>
              <Input
                id="amap-webservice-key"
                type="password"
                placeholder={cfg.ownWebService ? `已配置（${cfg.webServiceHint ?? "••••"}），留空保持不变` : "高德控制台申请「Web服务」类型 Key，不是上面的 JSAPI Key"}
                value={webKey}
                onChange={(e) => setWebKey(e.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                disabled={busy}
              />
              <p className="text-[10.5px] leading-relaxed text-ink-muted">
                JSAPI Key 和 Web 服务 Key 是两种类型：前者只负责地图显示，后者用于服务端采集充电站 / POI。只填 JSAPI Key 不能采集；只填你自己的 Web 服务 Key 即可发起采集，数据进入全城共享数据集，所有人的类别完整度和 POI 统计会同步更新。
              </p>
            </div>

            {oneFilled && (
              <p className="text-[11px] text-warning" role="alert">
                必须成对输入 JSAPI Key 与安全密钥；只换其中一个会导致地图空白。
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={busy || (!bothFilled && !webKey.trim())}>
                <Users size={13} /> 保存我的配置
              </Button>
              <Button type="button" variant="outline" onClick={clear} disabled={busy || !cfg.configured}>
                <Trash2 size={13} /> 清除我的配置
              </Button>
              <span className="text-[11px] text-ink-muted">留空保持不变</span>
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
              生产环境建议在高德控制台为你的 JSAPI Key 配置域名白名单；Web 服务 Key 只在服务端调用，不会下发到浏览器。
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
