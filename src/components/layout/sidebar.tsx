"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_GROUPS } from "@/config/navigation";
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
      <Link
        href="/dashboard"
        title="返回总览"
        className="flex h-14 shrink-0 items-center gap-2 border-b border-surface-border px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
      >
        <img src="/mascot.svg" alt="电策吉祥物" className="h-8 w-8 shrink-0" />
        {open && (
          <span className="hidden leading-tight md:block">
            <span className="block text-[15px] font-bold text-primary-deep">电策</span>
            <span className="block text-[10.5px] text-ink-muted">城市空间智能与投资决策</span>
          </span>
        )}
      </Link>
      <nav className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 py-2" aria-label="主导航">
        {NAV_GROUPS.map((group, groupIndex) => {
          const headingId = `nav-group-${groupIndex}`;
          return (
            <div key={group.label} className={cn(groupIndex > 0 && (open ? "mt-3 max-md:mt-2" : "mt-1"))}>
              {groupIndex > 0 && (
                <div
                  aria-hidden="true"
                  className={cn("mx-auto mb-2 h-px w-5 bg-surface-border", open ? "md:hidden" : "block")}
                />
              )}
              <div
                id={headingId}
                className={cn(
                  "px-2.5 pb-1.5 pt-0.5 text-[11px] font-semibold tracking-[0.08em] text-ink-muted",
                  open ? "hidden md:block" : "hidden",
                )}
              >
                {group.label}
              </div>
              <ul aria-labelledby={headingId} className="space-y-0.5">
                {group.items.map((item) => {
                  const active = pathname.startsWith(item.href);
                  const Icon = item.icon;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        title={item.label}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "group flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[14px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface",
                          open ? "max-md:justify-center max-md:px-0" : "justify-center px-0",
                          active
                            ? "bg-primary-soft font-semibold text-primary-deep"
                            : "text-ink hover:bg-surface-muted",
                        )}
                      >
                        <Icon
                          size={18}
                          strokeWidth={1.9}
                          aria-hidden="true"
                          className={cn(
                            "shrink-0 transition-colors",
                            active ? "text-primary" : "text-ink-muted group-hover:text-ink",
                          )}
                        />
                        {open && <span className="hidden truncate md:inline">{item.label}</span>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
      {open && (
        <div className="hidden shrink-0 border-t border-surface-border px-4 py-3 text-[11px] leading-relaxed text-ink-muted md:block">
          <div className="mb-1 font-semibold text-ink">电策 {APP_VERSION}</div>
          数据来源：高德开放平台
          <br />
          坐标系统一 GCJ02
        </div>
      )}
    </aside>
  );
}
