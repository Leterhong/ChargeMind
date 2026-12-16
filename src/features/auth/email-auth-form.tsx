"use client";

import { useState } from "react";
import Link from "next/link";
import { api, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/primitives";
import { safeNextPath } from "@/lib/safe-redirect";

/** 账号入口：邮箱注册/登录为主，旧访客邀请码作为兼容回退保留。 */
export function EmailAuthForm({ next, legacyInviteEnabled }: { next: string; legacyInviteEnabled: boolean }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [code, setCode] = useState("");
  const [legacyBusy, setLegacyBusy] = useState(false);
  const [legacyErr, setLegacyErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password || busy) return;
    if (mode === "register" && password !== confirm) {
      setErr("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      if (mode === "login") {
        await api.post("/api/auth/email/login", { email: email.trim(), password });
      } else {
        await api.post("/api/auth/register", { email: email.trim(), password, name: name.trim() || undefined });
      }
      window.location.assign(safeNextPath(next));
    } catch (e) {
      if (e instanceof ApiClientError) {
        if (e.code === "RATE_LIMITED") setErr("尝试过于频繁，请稍后再试");
        else if (e.code === "EMAIL_TAKEN") setErr("该邮箱已注册，请切换到登录");
        else if (e.status === 401) setErr("邮箱或密码错误");
        else if (e.status === 403) setErr(e.message);
        else setErr(e.message || "操作失败，请稍后重试");
      } else {
        setErr("操作失败，请稍后重试");
      }
      setBusy(false);
    }
  }

  async function legacySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim() || legacyBusy) return;
    setLegacyBusy(true);
    setLegacyErr(null);
    try {
      await api.post("/api/auth/visitor", { code: code.trim() });
      window.location.assign(safeNextPath(next));
    } catch (e) {
      if (e instanceof ApiClientError) {
        if (e.code === "RATE_LIMITED") setLegacyErr("尝试过于频繁，请稍后再试");
        else if (e.code === "NOT_CONFIGURED") setLegacyErr("旧访客邀请码入口未启用，请使用邮箱登录或联系管理员");
        else if (e.status === 401) setLegacyErr("邀请码错误");
        else setLegacyErr(e.message);
      } else {
        setLegacyErr("登录失败，请稍后重试");
      }
      setLegacyBusy(false);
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
          <div className="mb-4 grid grid-cols-2 rounded-lg bg-surface-muted p-1 text-[13px]">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setErr(null);
              }}
              className={`rounded-md px-3 py-1.5 font-medium transition-colors ${mode === "login" ? "bg-surface text-primary-deep shadow-card" : "text-ink-muted hover:text-ink"}`}
            >
              登录
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setErr(null);
              }}
              className={`rounded-md px-3 py-1.5 font-medium transition-colors ${mode === "register" ? "bg-surface text-primary-deep shadow-card" : "text-ink-muted hover:text-ink"}`}
            >
              注册
            </button>
          </div>

          <h1 className="text-[15px] font-semibold text-ink">{mode === "login" ? "邮箱登录" : "创建账号"}</h1>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
            使用邮箱注册账号；模型配置、调查、报告和投资案例跟随账号保存，更换设备登录也能继续使用。
          </p>

          <form onSubmit={submit} className="mt-4 space-y-3">
            {mode === "register" && (
              <div className="space-y-1">
                <Label htmlFor="account-name">显示名称（可选）</Label>
                <Input
                  id="account-name"
                  autoComplete="name"
                  placeholder="如：张工"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={busy}
                />
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="account-email">邮箱</Label>
              <Input
                id="account-email"
                type="email"
                autoComplete="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy}
                autoFocus
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="account-password">密码</Label>
              <Input
                id="account-password"
                type="password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                placeholder={mode === "login" ? "请输入密码" : "至少 8 位"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
            </div>
            {mode === "register" && (
              <div className="space-y-1">
                <Label htmlFor="account-confirm">确认密码</Label>
                <Input
                  id="account-confirm"
                  type="password"
                  autoComplete="new-password"
                  placeholder="再次输入密码"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  disabled={busy}
                />
              </div>
            )}

            {err && (
              <div className="rounded-lg border border-red-100 bg-red-50 p-2.5 text-[12px] text-danger" role="alert">
                {err}
              </div>
            )}
            <Button type="submit" className="w-full" disabled={busy || !email.trim() || !password}>
              {busy ? "处理中…" : mode === "login" ? "登录" : "注册并登录"}
            </Button>
          </form>

          <p className="mt-3 text-[11px] leading-relaxed text-ink-muted">
            如果你之前在同一浏览器使用过旧访客邀请码，注册或登录邮箱账号后会自动接管该浏览器下的历史工作区数据。
          </p>

          {legacyInviteEnabled && (
            <details className="mt-4 border-t border-surface-border pt-3">
              <summary className="cursor-pointer text-[12px] text-ink-muted hover:text-ink">已有旧访客邀请码？使用旧入口</summary>
              <form onSubmit={legacySubmit} className="mt-3 space-y-2">
                <div className="space-y-1">
                  <Label htmlFor="legacy-visitor-code">访客邀请码</Label>
                  <Input
                    id="legacy-visitor-code"
                    type="password"
                    autoComplete="off"
                    placeholder="请输入旧邀请码"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    disabled={legacyBusy}
                  />
                </div>
                {legacyErr && <div className="rounded-lg bg-red-50 p-2 text-[12px] text-danger">{legacyErr}</div>}
                <Button type="submit" variant="outline" className="w-full" disabled={legacyBusy || !code.trim()}>
                  {legacyBusy ? "验证中…" : "使用旧入口进入"}
                </Button>
              </form>
            </details>
          )}
        </div>

        <p className="mt-4 text-center text-[11px] text-ink-muted">
          管理员请走 <Link href="/admin/login" className="text-primary hover:underline">管理员入口</Link>
        </p>
        <p className="mt-2 text-center text-[11px] text-ink-muted">真实数据 · 空间智能 · 自己的模型 Key</p>
      </div>
    </div>
  );
}
