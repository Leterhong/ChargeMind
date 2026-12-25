"use client";

import { usePathname } from "next/navigation";
import { Sidebar } from "@/components/layout/sidebar";
import { Topbar } from "@/components/layout/topbar";
import type { ShellCity } from "@/app/layout";

/**
 * 应用外壳：登录页等全屏独立页面不渲染侧边栏与顶栏，其余页面保持既有布局。
 * 通过 usePathname 判定，避免改动任何业务路由。
 *
 * V2.3：当前城市由根布局（服务端）解析后传入，顶栏据此渲染全局城市选择器 ——
 * 城市上下文只有一个来源，不允许各页面各自持有。
 */
const BARE_ROUTES = ["/login", "/admin/login"];

export function AppShell({ children, city }: { children: React.ReactNode; city: ShellCity }) {
  const pathname = usePathname();
  if (BARE_ROUTES.includes(pathname)) {
    return <>{children}</>;
  }
  return (
    <div className="fixed inset-0 flex overflow-hidden">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar city={city} />
        <main className="cm-app-canvas min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">{children}</main>
      </div>
    </div>
  );
}
