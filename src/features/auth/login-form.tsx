"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, Zap } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/primitives";

interface Me {
  authenticated: boolean;
  passwordConfigured: boolean;
}

/**
 * 管理员登录表单。
 * 认证由服务端环境变量驱动（无默认密码）；未配置时明确提示，不提供任何绕过入口。
 */
export function LoginForm({ next }: { next: string }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    api.get<Me>("/api/auth/me").then(setMe).catch(() => setMe(null));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.post<{ expiresAt: string }>("/api/auth/login", { password });
      // 全页跳转：确保 middleware 与 Server Component 都拿到新会话
      window.location.assign(next || "/dashboard");
    } catch (e) {
      if (e instanceof ApiClientError) {
        if (e.code === "RATE_LIMITED") setErr("登录尝试过于频繁，请稍后再试");
        else if (e.code === "NOT_CONFIGURED") setErr("服务端未配置管理员密码（ADMIN_PASSWORD），请先在 .env 中设置后重启服务");
        else if (e.status === 401) setErr("密码错误");
        else setErr(e.message);
      } else {
        setErr("登录失败，请稍后重试");
      }
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-surface-muted p-6">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-white">
            <Zap size={20} />
          </span>
          <div className="leading-tight">
            <div className="text-[17px] font-bold text-primary-deep">ChargeMind</div>
            <div className="text-[11.5px] text-ink-muted">充电设施智能选址决策平台</div>
          </div>
        </div>

        <div className="rounded-card border border-surface-border bg-surface p-5 shadow-sm">
          <h1 className="text-[15px] font-semibold text-ink">管理员登录</h1>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
            本系统为单管理员访问控制。登录凭据仅存于服务端环境变量，前端不保存任何密码。
          </p>

          {me && !me.passwordConfigured && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[12px] leading-relaxed text-warning" role="alert">
              服务端尚未配置 <code className="font-mono">ADMIN_PASSWORD</code>，当前无法登录。请在服务器 <code className="font-mono">.env</code> 中设置后重启容器。
            </div>
          )}

          <form onSubmit={submit} className="mt-4 space-y-3">
            <div className="space-y-1">
              <Label htmlFor="admin-password">管理员密码</Label>
              <Input
                id="admin-password"
                type="password"
                autoComplete="current-password"
                autoFocus
                placeholder="请输入管理员密码"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
            </div>

            {err && (
              <div className="rounded-lg border border-red-100 bg-red-50 p-2.5 text-[12px] text-danger" role="alert">
                {err}
              </div>
            )}

            <Button type="submit" className="w-full" disabled={busy || !password}>
              {busy ? "验证中…" : "登录"}
            </Button>
          </form>

          <div className="mt-4 flex items-start gap-1.5 border-t border-surface-border pt-3 text-[11px] leading-relaxed text-ink-muted">
            <ShieldCheck size={13} className="mt-0.5 shrink-0 text-accent" />
            <span>
              会话为 HttpOnly 签名 Cookie，8 小时过期；同 IP 连续 5 次失败将临时限流。所有敏感操作均写入审计日志。
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
