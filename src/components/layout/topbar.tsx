"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { LogOut, PanelLeft, AlertTriangle } from "lucide-react";
import { NAV_ITEMS } from "@/config/navigation";
import { useUiStore } from "@/stores/ui-store";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { CitySelector } from "@/components/layout/city-selector";
import type { ShellCity } from "@/app/layout";

export function Topbar({ city }: { city: ShellCity }) {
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
    <header className="cm-app-topbar relative z-30 flex h-16 shrink-0 items-center gap-3 border-b border-[#dfe7f1] px-4 sm:px-5">
      <Button variant="ghost" size="icon" onClick={toggle} aria-label="切换侧边栏" className="cm-app-icon-button rounded-xl">
        <PanelLeft size={17} />
      </Button>
      <div className="leading-tight">
        <div className="text-[15px] font-bold tracking-[-0.015em] text-primary-deep">{current?.label ?? "电策"}</div>
        <div className="hidden text-[11px] text-ink-muted sm:block">{current?.desc ?? ""}</div>
      </div>
      <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
        {/* 全局城市选择器：全站唯一入口，切换后服务端按新城市重新取数 */}
        <CitySelector
          compact
          currentAdcode={city.adcode}
          currentName={city.name}
          provinceName={city.provinceName}
          dataConfidence={city.dataConfidence}
        />
        {city.fallbackReason && (
          <span className="flex items-center gap-1 text-[11px] text-warning" title={city.fallbackReason}>
            <AlertTriangle size={12} /> 城市已回退
          </span>
        )}
        <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-[#e1e8f1] sm:block" />
        <Button variant="ghost" size="sm" onClick={logout} disabled={busy} aria-label="退出登录" className="cm-app-icon-button rounded-lg">
          <LogOut size={14} />
          <span className="hidden sm:inline">退出</span>
        </Button>
      </div>
    </header>
  );
}
