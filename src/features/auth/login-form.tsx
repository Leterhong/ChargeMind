"use client";

import { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
} from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/primitives";
import { safeNextPath } from "@/lib/safe-redirect";
import { CurrentHero } from "./current-hero";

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
  const [showPassword, setShowPassword] = useState(false);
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
      window.location.assign(safeNextPath(next));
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
    <div className="cm-auth-shell cm-admin-shell">
      <CurrentHero />
      <section className="cm-auth-side" aria-label="管理员登录">
        <div className="cm-auth-card">
          <div className="cm-auth-heading" style={{ marginTop: 0 }}>
            <h1 className="cm-auth-card-title">管理员登录</h1>
            <p className="cm-auth-card-desc">
              单管理员访问控制。登录凭据仅存于服务端环境变量，前端不保存任何密码。
            </p>
          </div>

          {me && !me.passwordConfigured && (
            <div className="cm-auth-error mb-4" role="alert">
              <AlertCircle size={16} aria-hidden="true" />
              <span>
                服务端尚未配置 <code className="font-mono">ADMIN_PASSWORD</code>，当前无法登录。请在服务器{" "}
                <code className="font-mono">.env</code> 中设置后重启容器。
              </span>
            </div>
          )}

          <form onSubmit={submit} className="cm-auth-form">
            <div className="cm-auth-field">
              <Label htmlFor="admin-password">管理员密码</Label>
              <div className="cm-auth-control">
                <LockKeyhole size={17} aria-hidden="true" />
                <Input
                  id="admin-password"
                  className="cm-auth-input cm-auth-input-with-action"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  autoFocus
                  placeholder="请输入管理员密码"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                  aria-invalid={Boolean(err)}
                  aria-describedby={err ? "admin-login-error" : undefined}
                />
                <button
                  type="button"
                  className="cm-auth-reveal"
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  title={showPassword ? "隐藏密码" : "显示密码"}
                  onClick={() => setShowPassword((value) => !value)}
                >
                  {showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                </button>
              </div>
            </div>

            {err && (
              <div id="admin-login-error" className="cm-auth-error" role="alert">
                <AlertCircle size={16} aria-hidden="true" />
                <span>{err}</span>
              </div>
            )}

            <Button type="submit" className="cm-auth-submit" disabled={busy || !password}>
              {busy && <LoaderCircle size={17} className="cm-spin" aria-hidden="true" />}
              <span>{busy ? "正在验证…" : "进入管理控制台"}</span>
              {!busy && <ArrowRight size={17} aria-hidden="true" />}
            </Button>
          </form>

          <div className="cm-admin-auth-note">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>
              会话为 HttpOnly 签名 Cookie，8 小时过期；同 IP 连续 5 次失败将临时限流。所有敏感操作均写入审计日志。
            </span>
          </div>
        </div>
        <p className="cm-auth-side-note">电策 · 管理员控制台</p>
      </section>
    </div>
  );
}
