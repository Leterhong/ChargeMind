import type { Metadata } from "next";
import { EmailAuthForm } from "@/features/auth/email-auth-form";
import { safeNextPath } from "@/lib/safe-redirect";

export const metadata: Metadata = {
  title: "登录 · 电策",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" ? safeNextPath(sp.next) : "/dashboard";
  return <EmailAuthForm next={next} legacyInviteEnabled={Boolean(process.env.VISITOR_ACCESS_CODE)} />;
}
