"use client";

import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import type { ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";

export function Loading({ label = "加载中" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-8 text-sm text-ink-muted" role="status">
      <Loader2 size={16} className="animate-spin" />
      {label}…
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: ApiClientError; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-card border border-red-100 bg-red-50 p-4 text-sm" role="alert">
      <div className="flex items-center gap-2 font-medium text-danger">
        <AlertTriangle size={16} />
        {error.message}
      </div>
      <div className="text-xs text-ink-muted">错误码：{error.code}</div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw size={13} /> 重试
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="rounded-card border border-dashed border-surface-border bg-surface p-6 text-center">
      <div className="text-sm font-medium text-ink">{title}</div>
      {hint && <div className="mt-1 text-xs text-ink-muted">{hint}</div>}
    </div>
  );
}