"use client";

import { useApi } from "@/hooks/use-api";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/primitives";
import { EmptyState, ErrorState, Loading } from "@/components/ui/states";
import { formatDate } from "@/lib/utils";

interface CallLogs {
  stats: Record<string, number>;
  logs: Array<{
    id: string; endpoint: string; params: Record<string, string>;
    status: string; infocode: string | null; resultCount: number | null;
    durationMs: number | null; createdAt: string;
  }>;
}

/** 真实接口调用记录（验收追溯）：params 不含任何密钥。 */
export function CallLogPanel() {
  const { data, error, loading, reload } = useApi<CallLogs>("/api/call-logs");
  return (
    <Card>
      <CardHeader>
        <CardTitle>高德接口调用记录</CardTitle>
        <CardDescription>
          每次真实上游调用与缓存命中均落库；失败含 infocode（如 10009 Key 类型不匹配），不伪造成功。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading && <Loading label="读取调用记录" />}
        {error && <ErrorState error={error} onRetry={() => void reload()} />}
        {data && (
          <>
            <div className="mb-2 flex gap-2 text-xs">
              <Badge tone="teal">成功 {data.stats["ok"] ?? 0}</Badge>
              <Badge tone="gray">缓存命中 {data.stats["cache_hit"] ?? 0}</Badge>
              <Badge tone="red">失败 {data.stats["error"] ?? 0}</Badge>
            </div>
            {data.logs.length === 0 ? (
              <EmptyState title="暂无调用记录" hint="在选址工作台执行搜索或周边分析后此处出现真实记录" />
            ) : (
              <div className="max-h-72 overflow-y-auto">
                <table className="data-table">
                  <thead>
                    <tr><th>时间</th><th>接口</th><th>状态</th><th>infocode</th><th>耗时</th></tr>
                  </thead>
                  <tbody>
                    {data.logs.map((l) => (
                      <tr key={l.id}>
                        <td className="whitespace-nowrap text-xs">{formatDate(l.createdAt)}</td>
                        <td className="text-xs">{l.endpoint}</td>
                        <td>
                          <Badge tone={l.status === "ok" ? "teal" : l.status === "cache_hit" ? "gray" : "red"}>{l.status}</Badge>
                        </td>
                        <td className="text-xs">{l.infocode ?? "—"}</td>
                        <td className="text-xs">{l.durationMs !== null ? `${l.durationMs}ms` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}