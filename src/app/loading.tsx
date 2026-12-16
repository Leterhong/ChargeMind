export default function AppLoading() {
  return (
    <div className="space-y-4 p-5" role="status" aria-live="polite" aria-label="页面加载中">
      <div className="space-y-2">
        <div className="h-6 w-52 animate-pulse rounded-md bg-ink-muted/15" />
        <div className="h-3 w-80 animate-pulse rounded bg-ink-muted/10" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-card border border-surface-border bg-surface" />
        ))}
      </div>
      <div className="h-72 animate-pulse rounded-card border border-surface-border bg-surface" />
      <span className="sr-only">正在加载页面内容…</span>
    </div>
  );
}
