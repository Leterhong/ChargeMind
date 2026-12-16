import type { Metadata } from "next";
import { VisitorLoginForm } from "@/features/auth/visitor-login-form";
import { safeNextPath } from "@/lib/safe-redirect";

export const metadata: Metadata = {
  title: "访客体验 · 电策",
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
  return <VisitorLoginForm next={next} />;
}
