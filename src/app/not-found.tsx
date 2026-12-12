import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-10">
      <div className="text-3xl font-bold text-primary-deep">404</div>
      <p className="text-sm text-ink-muted">页面不存在或已被移除</p>
      <Button asChild variant="outline">
        <Link href="/dashboard">返回总览</Link>
      </Button>
    </div>
  );
}