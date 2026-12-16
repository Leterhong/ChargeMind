"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Zap } from "lucide-react";
import { NAV_ITEMS } from "@/config/navigation";
import { useUiStore } from "@/stores/ui-store";
import { cn } from "@/lib/utils";
import { APP_VERSION } from "@/lib/version";

export function Sidebar() {
  const pathname = usePathname();
  const open = useUiStore((s) => s.sidebarOpen);
  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col border-r border-surface-border bg-surface transition-[width] duration-200",
        open ? "w-56 max-md:w-14" : "w-14",
      )}
    >
      <Link href="/dashboard" className="flex h-14 items-center gap-2 border-b border-surface-border px-4">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-white">
          <Zap size={17} />
        </span>
        {open && (
          <span className="leading-tight">
            <span className="block text-[15px] font-bold text-primary-deep">ChargeMind</span>
            <span className="block text-[10.5px] text-ink-muted">城市空间智能与投资决策</span>
          </span>
        )}
      </Link>
      <nav className="flex-1 overflow-y-auto p-2" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const active = pathname.startsWith(item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              title={item.label}
              className={cn(
                "mb-0.5 flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] transition-colors",
                active ? "bg-primary-soft font-semibold text-primary-deep" : "text-ink hover:bg-surface-muted",
              )}
            >
              <Icon size={17} className={cn("shrink-0", active ? "text-primary" : "text-ink-muted")} />
              {open && <span className="hidden truncate md:inline">{item.label}</span>}
            </Link>
          );
        })}
      </nav>
      {open && (
        <div className="hidden border-t border-surface-border p-3 text-[11px] leading-relaxed text-ink-muted md:block">
          <div className="mb-1 font-medium text-ink">ChargeMind {APP_VERSION}</div>
          数据来源：高德开放平台
          <br />
          坐标系统一 GCJ02
        </div>
      )}
    </aside>
  );
}
