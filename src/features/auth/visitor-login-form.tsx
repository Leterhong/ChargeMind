"use client";

import { useState } from "react";
import { api, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/primitives";
import { safeNextPath } from "@/lib/safe-redirect";

/** 公开访客入口：邀请码登录；管理员密码入口独立在 /admin/login。 */
export function VisitorLoginForm({ next }: { next: string }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.post("/api/auth/visitor", { code: code.trim() });
      window.location.assign(safeNextPath(next));
    } catch (e) {
      if (e instanceof ApiClientError) {
        if (e.code === "RATE_LIMITED") setErr("尝试过于频繁，请稍后再试");
        else if (e.code === "NOT_CONFIGURED") setErr("访客邀请码尚未配置，请联系管理员");
        else if (e.status === 401) setErr("邀请码错误");
        else setErr(e.message);
      } else setErr("登录失败，请稍后重试");
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-surface-muted p-6">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <img src="/mascot.svg" alt="电策吉祥物" className="h-12 w-12 shrink-0" />
          <div className="leading-tight">
            <div className="text-[17px] font-bold text-primary-deep">电策</div>
            <div className="text-[11.5px] text-ink-muted">城市充电投资决策平台</div>
          </div>
        </div>

        <div className="rounded-card border border-surface-border bg-surface p-5 shadow-sm">
          <h1 className="text-[15px] font-semibold text-ink">访客体验</h1>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
            输入管理员提供的邀请码进入体验。AI 模型 Key 需在当前浏览器自行配置，本站不共享平台模型 Key。
          </p>

          <form onSubmit={submit} className="mt-4 space-y-3">
            <div className="space-y-1">
              <Label htmlFor="visitor-code">访客邀请码</Label>
              <Input
                id="visitor-code"
                type="password"
                autoComplete="off"
                autoFocus
                placeholder="请输入邀请码"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={busy}
              />
            </div>
            {err && (
              <div className="rounded-lg border border-red-100 bg-red-50 p-2.5 text-[12px] text-danger" role="alert">
                {err}
              </div>
            )}
            <Button type="submit" className="w-full" disabled={busy || !code.trim()}>
              {busy ? "验证中…" : "进入体验"}
            </Button>
          </form>
        </div>

        <p className="mt-4 text-center text-[11px] text-ink-muted">真实数据 · 空间智能 · 自己的模型 Key</p>
      </div>
    </div>
  );
}
