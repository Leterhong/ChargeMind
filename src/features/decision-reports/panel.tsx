"use client";

import { useEffect, useState } from "react";
import { FilePlus2, FileText, Printer, Download } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Badge, Label } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { formatDate, cn } from "@/lib/utils";

interface Section {
  heading: string;
  body: string;
  table?: { headers: string[]; rows: string[][] };
  note?: string;
}

interface ReportContent {
  sections?: Section[];
  dataSources?: string[];
  disclaimer?: string;
  [key: string]: unknown;
}

interface ReportItem {
  id: string;
  title: string;
  candidateId?: string | null;
  content?: ReportContent | null;
  status: string;
  createdAt: string;
}

export function ReportsPanel({
  candidates,
  initialReports,
}: {
  candidates: Array<{ id: string; name: string }>;
  initialReports: ReportItem[];
}) {
  const [reports, setReports] = useState<ReportItem[]>(initialReports);
  const [activeId, setActiveId] = useState<string | null>(initialReports[0]?.id ?? null);
  const [title, setTitle] = useState("");
  const [candidateId, setCandidateId] = useState(candidates[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [contentBusy, setContentBusy] = useState(false);
  const [contentErr, setContentErr] = useState<string | null>(null);

  const active = reports.find((r) => r.id === activeId) ?? null;
  const sections = active?.content?.sections ?? [];
  const activeNeedsContent = Boolean(active && !active.content);

  // The list ships metadata only (except the first active report); load a report's
  // full body when it is selected instead of serializing all 50 bodies up front.
  useEffect(() => {
    if (!activeId || !activeNeedsContent) return;
    let alive = true;
    setContentBusy(true);
    setContentErr(null);
    api.get<ReportItem>(`/api/reports/${activeId}`)
      .then((r) => {
        if (!alive) return;
        setReports((rs) => rs.map((x) => (x.id === activeId ? { ...x, ...r, content: r.content ?? null } : x)));
      })
      .catch((e) => {
        if (alive) setContentErr(e instanceof ApiClientError ? e.message : "报告正文加载失败，请选择其他报告重试");
      })
      .finally(() => {
        if (alive) setContentBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [activeId, activeNeedsContent]);

  async function generate() {
    if (!title.trim()) {
      setErr("请填写报告标题");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<ReportItem>("/api/reports", { title: title.trim(), candidateId: candidateId || undefined });
      setReports((rs) => [r, ...rs]);
      setActiveId(r.id);
      setTitle("");
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "生成失败");
    } finally {
      setBusy(false);
    }
  }

  function openExport(mode: "view" | "download") {
    if (!active) return;
    const url = `/api/reports/${active.id}/export${mode === "download" ? "?download=1" : ""}`;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  return (
    <div className="grid min-w-0 gap-4 p-5 lg:grid-cols-[320px_minmax(0,1fr)]">
      <div className="space-y-3">
        <Card>
          <CardHeader>
            <CardTitle>生成决策报告</CardTitle>
            <CardDescription>正文与证据链全部取自库内真实记录，不含 AI 生成段落</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor="rp-title">标题</Label>
              <Input id="rp-title" placeholder="如：C2 候选投前评审" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rp-cand">关联候选（可选）</Label>
              <Select id="rp-cand" value={candidateId} onChange={(e) => setCandidateId(e.target.value)}>
                <option value="">不关联（区域评审）</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            </div>
            <Button size="sm" onClick={generate} disabled={busy}>
              <FilePlus2 size={14} /> 生成
            </Button>
            {err && <div className="rounded-lg bg-red-50 p-2 text-xs text-danger">{err}</div>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>报告列表（{reports.length}）</CardTitle>
          </CardHeader>
          <CardContent>
            {reports.length === 0 ? (
              <EmptyState title="暂无报告" hint="生成第一份评审报告" />
            ) : (
              <div className="max-h-80 space-y-1 overflow-y-auto">
                {reports.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setActiveId(r.id)}
                    className={cn(
                      "w-full rounded-lg border p-2 text-left text-[13px] transition-colors",
                      r.id === activeId ? "border-primary bg-primary-soft" : "border-surface-border hover:bg-surface-muted",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <FileText size={13} className="shrink-0 text-primary" />
                      <span className="truncate font-medium">{r.title}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-muted">{formatDate(r.createdAt)}</div>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="min-w-0">
        <CardHeader className="min-w-0">
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <CardTitle>{active?.title ?? "报告内容"}</CardTitle>
              {active && (
                <CardDescription>
                  <Badge tone="gray">{active.status}</Badge> · {formatDate(active.createdAt)} · 数据来源：
                  {((active.content?.dataSources ?? []) as string[]).join("、")}
                </CardDescription>
              )}
            </div>
            {active && (
              <div className="flex shrink-0 gap-1.5">
                <Button size="sm" variant="outline" onClick={() => openExport("view")}>
                  <Printer size={13} /> 打印 / PDF
                </Button>
                <Button size="sm" variant="ghost" onClick={() => openExport("download")}>
                  <Download size={13} /> 导出 HTML
                </Button>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className="min-w-0">
          {!active ? (
            <EmptyState title="选择或生成一份报告" />
          ) : !active.content ? (
            <div className="rounded-card border border-dashed border-surface-border p-6 text-center text-[12px] text-ink-muted" role="status">
              {contentBusy ? "正在加载报告正文…" : contentErr ?? "报告正文尚未加载"}
            </div>
          ) : (
            <div className="space-y-5">
              {sections.map((s) => (
                <section key={s.heading}>
                  <h4 className="mb-1 border-l-2 border-primary pl-2 text-sm font-semibold text-primary-deep">{s.heading}</h4>
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">{s.body}</p>
                  {s.table && (
                    <div className="mt-1.5 overflow-x-auto">
                      <table className="data-table text-[12px]">
                        <thead>
                          <tr>{s.table.headers.map((h, i) => <th key={i}>{h}</th>)}</tr>
                        </thead>
                        <tbody>
                          {s.table.rows.map((row, ri) => (
                            <tr key={ri}>
                              {row.map((cell, ci) => <td key={ci} className="align-top">{cell}</td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {s.note && <p className="mt-1.5 rounded bg-surface-muted p-1.5 text-[11px] leading-relaxed text-ink-muted">口径提示：{s.note}</p>}
                </section>
              ))}
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] leading-relaxed text-warning">
                {(active.content?.disclaimer as string | undefined) ?? "本报告由系统自动生成，评分口径未经业务验证。"}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
