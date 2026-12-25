"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  LoaderCircle,
  LockKeyhole,
  Mail,
  UserRound,
} from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/primitives";
import { safeNextPath } from "@/lib/safe-redirect";
import { CurrentHero } from "@/features/auth/current-hero";
import type { AuthPhase, FocusField } from "@/features/auth/current-field-engine";
import { LoginForm } from "./login-form";

/** 账号入口：邮箱注册/登录为主，旧访客邀请码作为兼容回退保留。 */
export function EmailAuthForm({ next, legacyInviteEnabled }: { next: string; legacyInviteEnabled: boolean }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [adminView, setAdminView] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [focusField, setFocusField] = useState<FocusField>(null);
  const [phase, setPhase] = useState<AuthPhase>("idle");

  const [code, setCode] = useState("");
  const [legacyBusy, setLegacyBusy] = useState(false);
  const [legacyErr, setLegacyErr] = useState<string | null>(null);

  // 桌面端可直接开始输入；移动端不抢焦点，避免页面打开就被滚动到表单。
  useEffect(() => {
    if (window.matchMedia("(min-width: 981px) and (pointer: fine)").matches) {
      emailRef.current?.focus({ preventScroll: true });
    }
  }, []);

  // The admin entry switches in the same React tree (and updates the real URL)
  // so no route-loading skeleton is shown between the user login and admin login.
  useEffect(() => {
    const syncPath = () => setAdminView(window.location.pathname === "/admin/login");
    window.addEventListener("popstate", syncPath);
    return () => window.removeEventListener("popstate", syncPath);
  }, []);

  useEffect(() => {
    if (!adminView) return;
    const previousTitle = document.title;
    document.title = "管理员登录 · 电策";
    return () => {
      document.title = previousTitle;
    };
  }, [adminView]);

  async function finishEntry() {
    setPhase("success");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    await new Promise((resolve) => setTimeout(resolve, reduced ? 320 : 1050));
    window.location.assign(safeNextPath(next));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password || busy) return;
    if (mode === "register" && password !== confirm) {
      setErr("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    setErr(null);
    setPhase("busy");
    try {
      if (mode === "login") {
        await api.post("/api/auth/email/login", { email: email.trim(), password });
      } else {
        await api.post("/api/auth/register", { email: email.trim(), password, name: name.trim() || undefined });
      }
      await finishEntry();
    } catch (e) {
      setPhase("idle");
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
    setPhase("busy");
    try {
      await api.post("/api/auth/visitor", { code: code.trim() });
      await finishEntry();
    } catch (e) {
      setPhase("idle");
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

  function switchMode(nextMode: "login" | "register") {
    setMode(nextMode);
    setErr(null);
    setFocusField(null);
    setPhase("idle");
  }

  const blurField = (field: Exclude<FocusField, null>) => {
    setFocusField((current) => (current === field ? null : current));
  };

  const passwordType = showPassword ? "text" : "password";
  const canSubmit = !busy && Boolean(email.trim()) && Boolean(password);

  function openAdminLogin(e: React.MouseEvent<HTMLAnchorElement>) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    window.history.pushState(null, "", "/admin/login");
    setAdminView(true);
  }

  if (adminView) return <LoginForm next={next} />;

  return (
    <div className="cm-auth-shell">
      <CurrentHero variant={mode} focusField={focusField} phase={phase} />

      <section className="cm-auth-side" aria-label="账号登录">
        <div className="cm-auth-side-brand">
          <Link href="/login" className="cm-brand-link" aria-label="电策登录页">
            <span className="cm-brand-mark">
              <img src="/mascot.svg" alt="" width={38} height={38} />
            </span>
            <span className="cm-brand-copy">
              <span className="cm-brand-name">电策</span>
              <span className="cm-brand-latin">CHARGE MIND</span>
            </span>
          </Link>
          <span className="cm-brand-context">城市充电投资决策平台</span>
        </div>

        <div className="cm-auth-card">
          <div className="cm-auth-tabs" role="group" aria-label="登录或注册">
            <button
              type="button"
              aria-pressed={mode === "login"}
              onClick={() => switchMode("login")}
              className="cm-auth-tab"
            >
              登录
            </button>
            <button
              type="button"
              aria-pressed={mode === "register"}
              onClick={() => switchMode("register")}
              className="cm-auth-tab"
            >
              注册
            </button>
          </div>

          <div className="cm-auth-heading">
            <h2 className="cm-auth-card-title">{mode === "login" ? "欢迎回来" : "创建你的工作区"}</h2>
            <p className="cm-auth-card-desc">
              {mode === "login" ? "登录后，继续你的城市研判与投资决策。" : "模型配置、调查、报告与投资案例，跟随账号保存。"}
            </p>
          </div>

          <form onSubmit={submit} className="cm-auth-form" noValidate>
            {mode === "register" && (
              <div className="cm-auth-field">
                <Label htmlFor="account-name">显示名称（可选）</Label>
                <div className="cm-auth-control">
                  <UserRound size={17} aria-hidden="true" />
                  <Input
                    id="account-name"
                    className="cm-auth-input"
                    autoComplete="name"
                    placeholder="如：张工"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onFocus={() => setFocusField("name")}
                    onBlur={() => blurField("name")}
                    disabled={busy}
                  />
                </div>
              </div>
            )}
            <div className="cm-auth-field">
              <Label htmlFor="account-email">邮箱</Label>
              <div className="cm-auth-control">
                <Mail size={17} aria-hidden="true" />
                <Input
                  id="account-email"
                  ref={emailRef}
                  className="cm-auth-input"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  placeholder="name@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onFocus={() => setFocusField("email")}
                  onBlur={() => blurField("email")}
                  disabled={busy}
                  aria-invalid={Boolean(err)}
                />
              </div>
            </div>
            <div className="cm-auth-field">
              <Label htmlFor="account-password">密码</Label>
              <div className="cm-auth-control">
                <LockKeyhole size={17} aria-hidden="true" />
                <Input
                  id="account-password"
                  className="cm-auth-input cm-auth-input-with-action"
                  type={passwordType}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  placeholder={mode === "login" ? "请输入密码" : "至少 8 位"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onFocus={() => setFocusField("password")}
                  onBlur={() => blurField("password")}
                  disabled={busy}
                  aria-invalid={Boolean(err)}
                  aria-describedby={err ? "account-error" : undefined}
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
            {mode === "register" && (
              <div className="cm-auth-field">
                <Label htmlFor="account-confirm">确认密码</Label>
                <div className="cm-auth-control">
                  <LockKeyhole size={17} aria-hidden="true" />
                  <Input
                    id="account-confirm"
                    className="cm-auth-input"
                    type={passwordType}
                    autoComplete="new-password"
                    placeholder="再次输入密码"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    onFocus={() => setFocusField("confirm")}
                    onBlur={() => blurField("confirm")}
                    disabled={busy}
                  />
                </div>
              </div>
            )}

            {err && (
              <div id="account-error" className="cm-auth-error" role="alert">
                <AlertCircle size={16} aria-hidden="true" />
                <span>{err}</span>
              </div>
            )}
            <Button type="submit" className="cm-auth-submit" disabled={!canSubmit}>
              {busy && <LoaderCircle size={17} className="cm-spin" aria-hidden="true" />}
              <span>{busy ? (phase === "success" ? "正在进入…" : "正在验证…") : mode === "login" ? "登录并继续" : "注册并登录"}</span>
              {!busy && <ArrowRight size={17} strokeWidth={2} aria-hidden="true" />}
            </Button>
          </form>

          <p className="cm-auth-fineprint">
            如果你之前在同一浏览器使用过旧访客邀请码，注册或登录邮箱账号后会自动接管该浏览器下的历史工作区数据。
          </p>

          {legacyInviteEnabled && (
            <details className="cm-auth-legacy">
              <summary>已有旧访客邀请码？使用旧入口</summary>
              <form onSubmit={legacySubmit} className="cm-auth-form cm-auth-legacy-form">
                <div className="cm-auth-field">
                  <Label htmlFor="legacy-visitor-code">访客邀请码</Label>
                  <div className="cm-auth-control">
                    <LockKeyhole size={17} aria-hidden="true" />
                    <Input
                      id="legacy-visitor-code"
                      className="cm-auth-input"
                      type="password"
                      autoComplete="off"
                      placeholder="请输入旧邀请码"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      disabled={legacyBusy}
                    />
                  </div>
                </div>
                {legacyErr && (
                  <div className="cm-auth-error" role="alert">
                    <AlertCircle size={16} aria-hidden="true" />
                    <span>{legacyErr}</span>
                  </div>
                )}
                <Button type="submit" variant="outline" className="w-full" disabled={legacyBusy || !code.trim()}>
                  {legacyBusy ? (phase === "success" ? "正在进入…" : "验证中…") : "使用旧入口进入"}
                </Button>
              </form>
            </details>
          )}

          <div className="cm-auth-card-foot">
            <span>真实数据 · 受控分析 · 可追溯 AI</span>
            <Link href="/admin/login" className="cm-auth-admin-link" onClick={openAdminLogin}>
              管理员入口 <ArrowRight size={13} aria-hidden="true" />
            </Link>
          </div>
        </div>
        <p className="cm-auth-side-note">电策 · 城市充电投资决策平台</p>
      </section>
      {phase === "success" && (
        <div className="cm-auth-transition" role="status" aria-live="assertive">
          <div className="cm-auth-transition-inner">
            <span className="cm-auth-transition-mark">
              <img src="/mascot.svg" alt="" width={46} height={46} />
            </span>
            <div className="cm-auth-transition-copy">
              <span className="cm-auth-transition-brand">
                电策 <small>CHARGE MIND</small>
              </span>
              <p>正在进入你的决策工作台</p>
            </div>
          </div>
          <span className="cm-auth-transition-line" aria-hidden="true" />
        </div>
      )}
    </div>
  );
}
