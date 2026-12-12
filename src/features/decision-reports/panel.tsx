"use client";

import { useState } from "react";
import { FilePlus2, FileText } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import type { ReportDto } from "@/types";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Badge, Label } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { formatDate, cn } from "@/lib/utils";

interface Section {
  heading: string;
  body: string;
}

export function ReportsPanel({
  candidates,
  initialReports,
}: {
  candidates: Array<{ id: string; name: string }>;
  initialReports: ReportDto[];
}) {
  const [reports, setReports] = useState(initialReports);
  const [activeId, setActiveId] = useState<string | null>(initialReports[0]?.id ?? null);
  const [title, setTitle] = useState("");
  const [candidateId, setCandidateId] = useState(candidates[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const active = reports.find((r) => r.id === activeId) ?? null;
  const sections = (active?.content?.sections ?? []) as Section[];

  async function generate() {
    if (!title.trim()) {
      setErr("请填写报告标题");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<ReportDto>("/api/reports", { title: title.trim(), candidateId: candidateId || undefined });
      setReports((rs) => [r, ...rs]);
      setActiveId(r.id);
      setTitle("");
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "生成失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 p-5 lg:grid-cols-[320px_1fr]">
      <div className="space-y-3">
        <Card>
          <CardHeader>
            <CardTitle>生成评审报告</CardTitle>
            <CardDescription>内容来自库内真实数据与评分记录</CardDescription>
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

      <Card>
        <CardHeader>
          <CardTitle>{active?.title ?? "报告内容"}</CardTitle>
          {active && (
            <CardDescription>
              <Badge tone="gray">{active.status}</Badge> · {formatDate(active.createdAt)} · 数据来源：{((active.content?.dataSources ?? []) as string[]).join("、")}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {!active ? (
            <EmptyState title="选择或生成一份报告" />
          ) : (
            <div className="space-y-4">
              {sections.map((s) => (
                <section key={s.heading}>
                  <h4 className="mb-1 border-l-2 border-primary pl-2 text-sm font-semibold text-primary-deep">{s.heading}</h4>
                  <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-ink">{s.body}</p>
                </section>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}