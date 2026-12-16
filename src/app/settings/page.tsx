import { requireAdminPage } from "@/lib/page-guard";
import { SettingsPanel } from "@/features/settings/panel";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  // 禁止未登录/已撤销会话渲染业务页面（与 API 共用同一校验）
  const session = await requireAdminPage();
  return <SettingsPanel role={session.role ?? "admin"} />;
}
