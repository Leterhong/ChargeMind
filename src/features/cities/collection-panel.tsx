"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Play, RefreshCw, Square, AlertTriangle, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { api, ApiClientError } from "@/lib/api-client";
import { Badge } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { cn, formatDate, formatTime } from "@/lib/utils";

/**
 * 城市数据采集管理（V2.3 第 7/8 步的管理界面）。
 *
 * - 选定区县（可选）与 POI 类别 → 创建任务；
 * - 任务列表轮询（运行中/排队中每 5 s），展示进度、成功/失败、缓存命中、入库数与失败原因；
 * - 失败/中断/部分完成可重试，排队/运行中可取消；
 * - 所有计数来自服务端任务记录，不做前端推测。
 */

export interface CollectionTaskView {
  id: string;
  districtAdcode: string | null;
  categories: string[];
  status: string;
  totalUnits: number;
  doneUnits: number;
  failedUnits: number;
  poiUpserted: number;
  cacheHits: number;
  requestCount: number;
  attempts: number;
  ownerKey?: string | null;
  errorSummary: Array<{ unit?: number; category?: string; reason?: string; note?: string }> | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CollectionDistrict {
  adcode: string;
  name: string;
}

export interface CollectionCategory {
  key: string;
  label: string;
}

const STATUS_META: Record<string, { label: string; tone: "blue" | "teal" | "gray" | "red" | "amber" }> = {
  queued: { label: "排队中", tone: "blue" },
  running: { label: "采集中", tone: "blue" },
  succeeded: { label: "已完成", tone: "teal" },
  partial: { label: "部分完成", tone: "amber" },
  failed: { label: "失败", tone: "red" },
  interrupted: { label: "已中断", tone: "amber" },
  cancelled: { label: "已取消", tone: "gray" },
  paused: { label: "已暂停", tone: "amber" },
  waiting_quota: { label: "等待配额", tone: "amber" },
};
const LIVE_STATUSES = new Set(["running", "queued", "waiting_quota", "paused"]);

function fmtTime(v: string | null): string {
  if (!v) return "—";
  return formatDate(v);
}

function failureInfo(task: CollectionTaskView): { reason: string | null; count: number; notes: string[] } {
  const list = Array.isArray(task.errorSummary) ? task.errorSummary : [];
  const errors = list.filter((e) => typeof e?.reason === "string");
  const notes = list.filter((e) => typeof e?.note === "string").map((e) => String(e.note));
  return { reason: errors[0]?.reason ?? null, count: errors.length, notes };
}

function TaskTable({
  rows,
  busy,
  ownerKey,
  canManageAll,
  onRetry,
  onPause,
  onResume,
  onCancel,
}: {
  rows: CollectionTaskView[];
  busy: boolean;
  ownerKey: string | null;
  canManageAll: boolean;
  onRetry: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[860px] text-[12.5px]">
        <thead>
          <tr className="border-b border-surface-border text-left text-[11px] text-ink-muted">
            <th className="py-1.5 pr-2">状态</th>
            <th className="py-1.5 pr-2">范围 / 类别</th>
            <th className="py-1.5 pr-2">进度</th>
            <th className="py-1.5 pr-2 text-right">成功 / 失败</th>
            <th className="py-1.5 pr-2 text-right">缓存命中</th>
            <th className="py-1.5 pr-2 text-right">入库</th>
            <th className="py-1.5 pr-2">开始 / 结束</th>
            <th className="py-1.5 pr-2">失败原因</th>
            <th className="py-1.5">操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const meta = STATUS_META[t.status] ?? { label: t.status, tone: "gray" as const };
            const fail = failureInfo(t);
            const canManage = canManageAll || Boolean(ownerKey && t.ownerKey && t.ownerKey === ownerKey);
            const canRetry = canManage && ["failed", "partial", "interrupted", "cancelled"].includes(t.status);
            const canCancel = canManage && ["queued", "running", "waiting_quota", "paused"].includes(t.status);
            const canPause = canManage && ["queued", "running", "waiting_quota"].includes(t.status);
            const canResume = canManage && t.status === "paused";
            const progress = t.totalUnits ? Math.round((t.doneUnits / t.totalUnits) * 100) : 0;
            return (
              <tr key={t.id} className="border-b border-surface-border align-top last:border-0">
                <td className="py-1.5 pr-2">
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                  {t.attempts > 1 && <div className="mt-0.5 text-[10.5px] text-ink-muted">第 {t.attempts} 次</div>}
                </td>
                <td className="py-1.5 pr-2">
                  <div>{t.districtAdcode ? `${t.districtAdcode}` : "全城"}</div>
                  <div className="text-[10.5px] text-ink-muted">{t.categories.join("、")}</div>
                </td>
                <td className="py-1.5 pr-2">
                  <div className="flex items-center gap-1.5">
                    <div className="h-1.5 w-24 overflow-hidden rounded-full bg-ink-muted/15">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${progress}%` }} />
                    </div>
                    <span className="text-[11px] text-ink-muted">
                      {t.doneUnits}/{t.totalUnits}
                    </span>
                  </div>
                  {t.doneUnits + t.failedUnits >= t.totalUnits && t.failedUnits > 0 && (
                    <div className="text-[10.5px] text-warning">失败分片不再重试需手动重跑</div>
                  )}
                </td>
                <td className="py-1.5 pr-2 text-right">
                  <div>{t.doneUnits}</div>
                  <div className={t.failedUnits ? "text-danger" : "text-ink-muted"}>{t.failedUnits}</div>
                </td>
                <td className="py-1.5 pr-2 text-right">{t.cacheHits}</td>
                <td className="py-1.5 pr-2 text-right">{t.poiUpserted}</td>
                <td className="py-1.5 pr-2 text-[11px] text-ink-muted">
                  <div>{fmtTime(t.startedAt ?? t.createdAt)}</div>
                  <div>{fmtTime(t.finishedAt)}</div>
                </td>
                <td className="max-w-[220px] py-1.5 pr-2 text-[11px]">
                  {fail.reason ? (
                    <div>
                      <div className="truncate text-danger" title={fail.reason}>
                        {fail.reason}
                      </div>
                      {fail.count > 1 && <div className="text-ink-muted">共 {fail.count} 条失败明细</div>}
                      {fail.notes.length > 0 && <div className="truncate text-ink-muted" title={fail.notes.join("；")}>{fail.notes[0]}</div>}
                    </div>
                  ) : (
                    <span className="text-ink-muted">{fail.notes[0] ?? "—"}</span>
                  )}
                </td>
                <td className="py-1.5">
                  <div className="flex items-center gap-1.5">
                    {canRetry && (
                      <Button size="sm" variant="outline" onClick={() => onRetry(t.id)} disabled={busy}>
                        重试
                      </Button>
                    )}
                    {canPause && (
                      <Button size="sm" variant="ghost" onClick={() => onPause(t.id)} disabled={busy}>暂停</Button>
                    )}
                    {canResume && (
                      <Button size="sm" variant="outline" onClick={() => onResume(t.id)} disabled={busy}>恢复</Button>
                    )}
                    {canCancel && (
                      <Button size="sm" variant="ghost" onClick={() => onCancel(t.id)} disabled={busy}>
                        <Square size={11} /> 取消
                      </Button>
                    )}
                    {!canRetry && !canCancel && <span className="text-[11px] text-ink-muted">—</span>}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function CollectionPanel({
  cityAdcode,
  cityName,
  districts,
  categories,
  initialTasks,
  datasetCompleteness,
  presentCategoryCount,
  totalCategoryCount,
  ownerKey,
  canManageAll,
  hasOwnWebServiceKey,
}: {
  cityAdcode: string;
  cityName: string;
  districts: CollectionDistrict[];
  categories: CollectionCategory[];
  initialTasks: CollectionTaskView[];
  datasetCompleteness: number;
  presentCategoryCount: number;
  totalCategoryCount: number;
  ownerKey: string | null;
  canManageAll: boolean;
  hasOwnWebServiceKey: boolean;
}) {
  const [tasks, setTasks] = useState<CollectionTaskView[]>(initialTasks);
  const [worker, setWorker] = useState<{ healthy: boolean; workers: Array<{ status: string; heartbeatAt: string; processed: number }>; quota: { minuteUsed: number; minuteLimit: number; dayUsed: number; dayLimit: number; disabledUntil: string | null } | null } | null>(null);
  const [district, setDistrict] = useState<string>("");
  const [selected, setSelected] = useState<string[]>(["charging_station"]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const liveTasks = useMemo(() => tasks.filter((t) => LIVE_STATUSES.has(t.status)), [tasks]);
  const historyTasks = useMemo(() => tasks.filter((t) => !LIVE_STATUSES.has(t.status)), [tasks]);
  const active = liveTasks.length > 0;
  const historySummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of historyTasks) {
      const label = STATUS_META[t.status]?.label ?? t.status;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()].map(([label, n]) => `${label} ${n}`).join(" · ");
  }, [historyTasks]);

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ items: CollectionTaskView[] }>(`/api/collect/tasks?cityAdcode=${cityAdcode}`);
      setTasks(r.items ?? []);
    } catch {
      // 轮询失败不打扰用户，下一次继续
    }
  }, [cityAdcode]);

  useEffect(() => {
    let stop = false;
    const loadStatus = () => api.get<typeof worker>("/api/collect/status").then((r) => { if (!stop) setWorker(r); }).catch(() => undefined);
    void loadStatus();
    const timer = setInterval(() => void loadStatus(), 10000);
    return () => { stop = true; clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [active, refresh]);

  function toggleCategory(key: string) {
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  async function createTask() {
    if (selected.length === 0) {
      setMsg({ tone: "err", text: "请至少选择一个 POI 类别" });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.post<{ task: CollectionTaskView }>("/api/collect/tasks", {
        cityAdcode,
        districtAdcode: district || undefined,
        categories: selected,
      });
      setMsg({ tone: "ok", text: `任务已创建（${r.task.totalUnits} 个分片），后台执行中` });
      await refresh();
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "创建任务失败" });
    } finally {
      setBusy(false);
    }
  }

  async function retry(id: string) {
    setBusy(true);
    setMsg(null);
    try {
      await api.post(`/api/collect/tasks/${id}`);
      setMsg({ tone: "ok", text: "已提交重试（失败任务从头幂等重跑，中断任务从断点续跑）" });
      await refresh();
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "重试失败" });
    } finally {
      setBusy(false);
    }
  }

  async function action(id: string, act: "pause" | "resume") {
    setBusy(true);
    try { await api.post(`/api/collect/tasks/${id}`, { action: act }); await refresh(); }
    catch (e) { setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "操作失败" }); }
    finally { setBusy(false); }
  }

  async function cancel(id: string) {
    setBusy(true);
    setMsg(null);
    try {
      await api.del(`/api/collect/tasks/${id}`);
      setMsg({ tone: "ok", text: "已取消，runner 会在当前分片结束后停止" });
      await refresh();
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof ApiClientError ? e.message : "取消失败" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-card border border-surface-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-ink">
        <Play size={14} className="text-primary" /> 城市数据采集
        {worker && (
          <span className="ml-auto flex flex-wrap items-center gap-2 text-[11px] font-normal text-ink-muted">
            <Badge tone={worker.healthy ? "teal" : "amber"}>{worker.healthy ? (active ? "Worker 在线 · 有任务" : "Worker 在线 · 空闲") : "Worker 离线"}</Badge>
            {canManageAll && worker.quota && <span>平台 Key 配额 {worker.quota.minuteUsed}/{worker.quota.minuteLimit} 每分钟 · {worker.quota.dayUsed}/{worker.quota.dayLimit} 每日</span>}
            {canManageAll && worker.quota?.disabledUntil && <span className="text-amber-700">平台限流暂停至 {formatTime(worker.quota.disabledUntil)}</span>}
          </span>
        )}
        <span className="text-[11px] font-normal text-ink-muted">针对 {cityName} 发起 POI 采集（结果进入全城共享数据集，其他访问者同步可见；消耗你配置的高德配额）</span>
        {active && <Loader2 size={13} className="animate-spin text-primary" />}
      </div>
      <p className="mt-1 text-[10.5px] leading-relaxed text-ink-muted">
        采集结果写入服务器 PostgreSQL 的共享 Poi 表（不是个人浏览器存储）。退出登录、清除 Key 或取消任务都不会删除已入库的数据；应用内没有删除 POI 的入口，只有平台数据库管理员可以清理。
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[11px] text-ink-muted">
          采集范围
          <select
            value={district}
            onChange={(e) => setDistrict(e.target.value)}
            className="h-8 min-w-[170px] rounded-lg border border-surface-border bg-white px-2 text-[12.5px] text-ink"
          >
            <option value="">全城（按市界网格）</option>
            {districts.map((d) => (
              <option key={d.adcode} value={d.adcode}>
                {d.name}
              </option>
            ))}
          </select>
        </label>

        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {categories.map((c) => {
            const on = selected.includes(c.key);
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => toggleCategory(c.key)}
                aria-pressed={on}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[11.5px] transition",
                  on ? "border-primary bg-primary-soft text-primary-deep" : "border-surface-border text-ink-muted hover:border-primary/40",
                )}
              >
                {c.label}
              </button>
            );
          })}
        </div>

        <Button size="sm" onClick={() => void createTask()} disabled={busy || selected.length === 0 || (!canManageAll && !hasOwnWebServiceKey)}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} 创建采集任务
        </Button>
        <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={busy} aria-label="刷新任务列表">
          <RefreshCw size={13} /> 刷新
        </Button>
      </div>

      {msg && (
        <div className={cn("mt-2 flex items-center gap-1.5 text-[12px]", msg.tone === "ok" ? "text-accent" : "text-danger")}>
          {msg.tone === "ok" ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />} {msg.text}
        </div>
      )}

      {!canManageAll && !hasOwnWebServiceKey && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11.5px] leading-relaxed text-warning">
          你还没有配置自己的高德 Web 服务 Key。
          <Link href="/settings" className="mx-1 font-medium underline">前往设置页填写</Link>
          后就可以用自己的配额发起采集；POI 与类别完整度会写入全城共享数据集，其他人也能立即看到。
        </div>
      )}

      {datasetCompleteness >= 1 && (
        <div className="mt-3 rounded-lg border border-teal-100 bg-accent-soft/40 px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-muted">
          数据集已覆盖 {presentCategoryCount}/{totalCategoryCount} 个预置 POI 类别，类别完整度 100%。完整度衡量「各类是否已有数据」，不是采集任务成功率；下方历史里已取消 / 中断的尝试不会回滚已入库的数据。
        </div>
      )}

      {liveTasks.length > 0 ? (
        <TaskTable
          rows={liveTasks}
          busy={busy}
          ownerKey={ownerKey}
          canManageAll={canManageAll}
          onRetry={(id) => void retry(id)}
          onPause={(id) => void action(id, "pause")}
          onResume={(id) => void action(id, "resume")}
          onCancel={(id) => void cancel(id)}
        />
      ) : (
        <div className="mt-3 text-[12px] text-ink-muted">当前没有进行中的采集任务。</div>
      )}

      {historyTasks.length > 0 && (
        <details className="mt-3 rounded-lg border border-surface-border bg-surface-muted/30">
          <summary className="cursor-pointer px-3 py-2 text-[12px] font-medium text-ink-muted">
            历史任务（{historyTasks.length} 条{historySummary ? `：${historySummary}` : ""}）· 点击展开查看 / 重试
          </summary>
          <div className="px-3 pb-3">
            <p className="pt-2 text-[10.5px] leading-relaxed text-ink-muted">
              这些是过去的采集尝试记录，仅用于审计和重试；已取消、中断或失败的任务不会改变上方已入库的 POI 统计。
            </p>
            <TaskTable
              rows={historyTasks}
              busy={busy}
              ownerKey={ownerKey}
              canManageAll={canManageAll}
              onRetry={(id) => void retry(id)}
              onPause={(id) => void action(id, "pause")}
              onResume={(id) => void action(id, "resume")}
              onCancel={(id) => void cancel(id)}
            />
          </div>
        </details>
      )}
    </div>
  );
}
