"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { LogOut, PanelLeft } from "lucide-react";
import { NAV_ITEMS } from "@/config/navigation";
import { useUiStore } from "@/stores/ui-store";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/primitives";
import { api } from "@/lib/api-client";

export function Topbar() {
  const pathname = usePathname();
  const toggle = useUiStore((s) => s.toggleSidebar);
  const current = NAV_ITEMS.find((i) => pathname.startsWith(i.href));
  const [busy, setBusy] = useState(false);

  async function logout() {
    if (busy) return;
    setBusy(true);
    try {
      await api.post("/api/auth/logout");
    } catch {
      // 即使接口失败也跳转登录页，Cookie 会在下一次请求被判定失效
    } finally {
      window.location.assign("/login");
    }
  }

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-surface-border bg-surface px-4">
      <Button variant="ghost" size="icon" onClick={toggle} aria-label="切换侧边栏">
        <PanelLeft size={17} />
      </Button>
      <div className="leading-tight">
        <div className="text-[14.5px] font-semibold text-ink">{current?.label ?? "ChargeMind"}</div>
        <div className="text-[11px] text-ink-muted">{current?.desc ?? ""}</div>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Badge tone="teal">V2.1 · 安全管理版</Badge>
        <Badge tone="gray">深圳 · 科技园片区（阶段0样本）</Badge>
        <Button variant="ghost" size="sm" onClick={logout} disabled={busy} aria-label="退出登录">
          <LogOut size={14} />
          <span className="hidden sm:inline">退出</span>
        </Button>
      </div>
    </header>
  );
}
