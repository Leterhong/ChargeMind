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
        "cm-app-rail relative flex shrink-0 flex-col overflow-hidden border-r border-white/10 text-white transition-[width] duration-200",
        open ? "w-[236px] max-md:w-[68px]" : "w-[68px]",
      )}
    >
      <Link
        href="/dashboard"
        title="返回总览"
        className={cn(
          "relative z-10 flex h-[68px] shrink-0 items-center gap-3 border-b border-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-signal/70",
          open ? "px-4 max-md:justify-center max-md:px-0" : "justify-center px-0",
        )}
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[13px] bg-white shadow-[0_12px_24px_-14px_rgba(0,0,0,.8)]">
          <img src="/mascot.svg" alt="电策吉祥物" className="h-8 w-8" />
        </span>
        {open && (
          <span className="hidden min-w-0 leading-none md:block">
            <span className="block text-[18px] font-extrabold tracking-[0.02em] text-white">电策</span>
            <span className="mt-1.5 block font-[family-name:var(--cm-font-data)] text-[11px] font-semibold tracking-[0.19em] text-[#88a0c0]">
              CHARGE MIND
            </span>
          </span>
        )}
      </Link>

      <nav className="relative z-10 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2.5 py-3" aria-label="主导航">
        {NAV_GROUPS.map((group, groupIndex) => {
          const headingId = `nav-group-${groupIndex}`;
          return (
            <div key={group.label} className={cn(groupIndex > 0 && (open ? "mt-4 max-md:mt-2.5" : "mt-2"))}>
              {groupIndex > 0 && (
                <div
                  aria-hidden="true"
                  className={cn("mx-auto mb-2.5 h-px w-6 bg-white/10", open ? "md:hidden" : "block")}
                />
              )}
              <div
                id={headingId}
                className={cn(
                  "px-2.5 pb-1.5 pt-0.5 text-[10px] font-semibold tracking-[0.16em] text-[#6f88aa]",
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
                          "group flex h-10 items-center gap-2.5 rounded-xl px-2.5 text-[13.5px] transition-[color,background-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/70 focus-visible:ring-offset-2 focus-visible:ring-offset-rail",
                          open ? "max-md:justify-center max-md:px-0" : "justify-center px-0",
                          active
                            ? "bg-white/[0.095] font-semibold text-white shadow-[inset_0_0_0_1px_rgba(159,188,238,0.16)]"
                            : "font-normal text-[#b8c8dd] hover:bg-white/[0.06] hover:text-white",
                        )}
                      >
                        <Icon
                          size={18}
                          strokeWidth={1.8}
                          aria-hidden="true"
                          className={cn(
                            "shrink-0 transition-colors",
                            active ? "text-signal" : "text-[#8199b9] group-hover:text-[#d5e4f8]",
                          )}
                        />
                        {open && <span className="hidden truncate md:inline">{item.label}</span>}
                        {active && open && (
                          <span aria-hidden="true" className="ml-auto hidden h-1.5 w-1.5 rounded-full bg-signal md:block" />
                        )}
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
        <div className="relative z-10 hidden shrink-0 border-t border-white/10 px-4 py-4 text-[10.5px] leading-relaxed text-[#8195b1] md:block">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-semibold text-[#dce8f8]">电策 {APP_VERSION}</span>
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-signal" />
          </div>
          <div>数据来源 · 高德开放平台</div>
          <div>坐标系统一 · GCJ-02</div>
        </div>
      )}
    </aside>
  );
}
