"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bot, FileText, History, MapPin, Send, Trash2, Wrench } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { useModelStore } from "@/stores/model-store";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea, Select } from "@/components/ui/input";
import { Badge, Label, Switch } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { cn } from "@/lib/utils";

interface SessionInfo { id: string; title: string; messageCount: number; toolCallCount: number; updatedAt: string }
interface CandidateInfo { id: string; name: string; lng: number; lat: number }

interface StepState { index: number; total: number; name: string; status: "running" | "done" | "failed" | "skipped" }
interface ToolEvent { name: string; label: string; args: unknown; summary?: string; evidence?: string[]; sources?: string[]; isSimulated?: boolean; error?: string | null; durationMs?: number; status: "running" | "ok" | "error" }
interface CardEvent { kind: string; title: string; data: unknown }
interface Conclusion { text: string; confidence: "high" | "medium" | "low"; confidenceReason: string; evidence: string[]; recommended: Array<{ name: string; candidateId: string; total: number; reason: string }> }

interface LiveState {
  steps: StepState[];
  tools: ToolEvent[];
  cards: CardEvent[];
  messages: string[];
  conclusion: Conclusion | null;
  running: boolean;
  error: string | null;
}

const EMPTY_LIVE: LiveState = { steps: [], tools: [], cards: [], messages: [], conclusion: null, running: false, error: null };
const EXAMPLE = "帮我分析深圳南山科技园片区是否适合建设新能源汽车充电站，并推荐三个值得进一步考察的位置";

export function AgentWorkspace({ initialSessions, candidates }: { initialSessions: SessionInfo[]; candidates: CandidateInfo[] }) {
  const { configs, activeConfigId, loaded, load, setActive } = useModelStore();
  const [sessions, setSessions] = useState(initialSessions);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [input, setInput] = useState(EXAMPLE);
  const [withAi, setWithAi] = useState(false);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const [history, setHistory] = useState<{ messages: Array<{ role: string; content: string; payload: unknown }>; toolCalls: Array<{ tool: string; status: string; resultSummary: string; evidence: unknown; sources: unknown; isSimulated: boolean; durationMs: number }> } | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportMsg, setReportMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => { void load().catch(() => undefined); }, [load]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [live]);

  const enabledConfigs = configs.filter((c) => c.enabled);

  const runTask = useCallback(async () => {
    if (!input.trim() || live.running) return;
    setLive({ ...EMPTY_LIVE, running: true });
    setHistory(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: input.trim(), sessionId: sessionId ?? undefined, withAiInterpretation: withAi, modelConfigId: withAi ? (activeConfigId ?? undefined) : undefined }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => null) as { error?: { message?: string } } | null;
        setLive((s) => ({ ...s, running: false, error: err?.error?.message ?? `请求失败（HTTP ${res.status}）` }));
        return;
      }
      const sid = res.headers.get("X-Session-Id");
      if (sid) setSessionId(sid);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.trim();
          if (!line.startsWith("data: ")) continue;
          const ev = JSON.parse(line.slice(6)) as {
            type: string;
            step?: StepState;
            tool?: { name: string; label: string; args: unknown };
            result?: { callId: string; summary: string; evidence: string[]; sources: string[]; isSimulated: boolean; error: string | null; durationMs: number };
            text?: string;
            card?: CardEvent;
            conclusion?: Conclusion;
          };
          setLive((s) => {
            const n = { ...s, steps: [...s.steps], tools: [...s.tools], cards: [...s.cards], messages: [...s.messages] };
            if (ev.type === "step" && ev.step) {
              const i = n.steps.findIndex((x) => x.index === ev.step!.index);
              if (i >= 0) n.steps[i] = ev.step; else n.steps.push(ev.step);
            } else if (ev.type === "tool_call" && ev.tool) {
              n.tools.push({ ...ev.tool, status: "running" });
            } else if (ev.type === "tool_result" && ev.result) {
              const t = n.tools[n.tools.length - 1];
              if (t && t.status === "running") {
                n.tools[n.tools.length - 1] = { ...t, status: ev.result.error ? "error" : "ok", summary: ev.result.summary, evidence: ev.result.evidence, sources: ev.result.sources, isSimulated: ev.result.isSimulated, error: ev.result.error, durationMs: ev.result.durationMs };
              }
            } else if (ev.type === "message" && ev.text) {
              n.messages.push(ev.text);
            } else if (ev.type === "card" && ev.card) {
              n.cards.push(ev.card);
            } else if (ev.type === "conclusion" && ev.conclusion) {
              n.conclusion = ev.conclusion;
            } else if (ev.type === "error" && ev.text) {
              n.error = ev.text;
            } else if (ev.type === "done") {
              n.running = false;
            }
            return n;
          });
        }
      }
      setLive((s) => ({ ...s, running: false }));
      // 刷新会话列表
      const list = await api.get<SessionInfo[]>("/api/agent/sessions").catch(() => null);
      if (list) setSessions(list);
    } catch (e) {
      setLive((s) => ({ ...s, running: false, error: e instanceof Error && e.name === "AbortError" ? "已取消" : "流式连接中断" }));
    }
  }, [input, live.running, sessionId, withAi, activeConfigId]);

  async function openHistory(id: string) {
    setSessionId(id);
    setLive(EMPTY_LIVE);
    try {
      const h = await api.get<typeof history>(`/api/agent/history?id=${encodeURIComponent(id)}`);
      setHistory(h);
    } catch (e) {
      setLive((s) => ({ ...s, error: e instanceof ApiClientError ? e.message : "历史读取失败" }));
    }
  }

  async function removeSession(id: string) {
    try {
      await api.del(`/api/agent/sessions?id=${encodeURIComponent(id)}`);
      setSessions((ss) => ss.filter((s) => s.id !== id));
      if (sessionId === id) { setSessionId(null); setHistory(null); setLive(EMPTY_LIVE); }
    } catch { /* 删除失败保留列表 */ }
  }

  async function generateReport() {
    if (!live.conclusion) return;
    setReportBusy(true);
    setReportMsg(null);
    try {
      const top = live.conclusion.recommended[0];
      const r = await api.post<{ id: string; title: string }>("/api/reports", {
        title: `Agent 分析评审 · ${input.slice(0, 30)}`,
        candidateId: top?.candidateId,
      });
      setReportMsg(`报告已生成：${r.title}（决策报告页可查）`);
    } catch (e) {
      setReportMsg(e instanceof ApiClientError ? e.message : "报告生成失败");
    } finally {
      setReportBusy(false);
    }
  }

  const confidenceTone = (c: string) => (c === "high" ? "teal" : c === "medium" ? "amber" : "red") as "teal" | "amber" | "red";

  return (
    <div className="grid h-full min-h-0 grid-cols-[240px_1fr_320px] gap-0">
      {/* 左：会话历史 */}
      <div className="flex min-h-0 flex-col border-r border-surface-border bg-surface">
        <div className="flex items-center gap-2 border-b border-surface-border p-3">
          <History size={15} className="text-primary" />
          <span className="text-[13px] font-semibold text-primary-deep">对话历史</span>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => { setSessionId(null); setHistory(null); setLive(EMPTY_LIVE); }}>新会话</Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {sessions.length === 0 ? (
            <div className="p-3 text-xs text-ink-muted">暂无会话</div>
          ) : sessions.map((s) => (
            <div key={s.id} className={cn("group mb-1 flex items-start gap-1 rounded-lg border p-2 text-xs", sessionId === s.id ? "border-primary bg-primary-soft" : "border-transparent hover:bg-surface-muted")}>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => void openHistory(s.id)}>
                <div className="truncate font-medium">{s.title}</div>
                <div className="mt-0.5 text-[10.5px] text-ink-muted">{s.messageCount} 消息 · {s.toolCallCount} 工具调用</div>
              </button>
              <button type="button" aria-label="删除会话" className="opacity-0 transition-opacity group-hover:opacity-100" onClick={() => void removeSession(s.id)}>
                <Trash2 size={13} className="text-ink-muted hover:text-danger" />
              </button>
            </div>
          ))}
        </div>
        <div className="border-t border-surface-border p-3">
          <div className="flex items-center gap-2">
            <Switch id="ai-interpret" checked={withAi} onCheckedChange={setWithAi} aria-label="启用 AI 解读" />
            <Label htmlFor="ai-interpret" className="text-xs">AI 解读（用户配置模型）</Label>
          </div>
          {loaded && enabledConfigs.length === 0 ? (
            <p className="mt-2 text-[11px] leading-relaxed text-ink-muted">
              未配置模型：不会发起模型调用。<Link href="/settings" className="text-primary underline">前往设置配置</Link>（地址/名称/Key 由您填写）。
            </p>
          ) : enabledConfigs.length > 0 ? (
            <Select className="mt-2 h-8 text-xs" value={activeConfigId ?? ""} onChange={(e) => setActive(e.target.value || null)} aria-label="选择模型配置">
              {enabledConfigs.map((c) => <option key={c.id} value={c.id}>{c.displayName}（{c.apiKeyHint}）</option>)}
            </Select>
          ) : null}
        </div>
      </div>

      {/* 中：流式对话 */}
      <div className="flex min-h-0 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {/* 历史回放 */}
          {history && (
            <div className="space-y-3">
              {history.messages.map((m, i) => (
                <div key={i} className={cn("rounded-card border p-3 text-[13px] leading-relaxed", m.role === "user" ? "border-primary-soft bg-primary-soft" : "border-surface-border bg-surface")}>
                  <div className="mb-1 text-[11px] font-semibold text-ink-muted">{m.role === "user" ? "用户" : "Agent"}</div>
                  <div className="whitespace-pre-wrap">{m.content}</div>
                </div>
              ))}
              <Card>
                <CardHeader><CardTitle className="text-[13px]">工具调用记录（{history.toolCalls.length}）</CardTitle></CardHeader>
                <CardContent className="space-y-1.5">
                  {history.toolCalls.map((t, i) => (
                    <div key={i} className="rounded-lg border border-surface-border p-2 text-xs">
                      <div className="flex items-center gap-2">
                        <Badge tone={t.status === "ok" ? "teal" : "red"}>{t.status}</Badge>
                        <span className="font-medium">{t.tool}</span>
                        {t.isSimulated && <Badge tone="amber">模拟</Badge>}
                        <span className="ml-auto text-ink-muted">{t.durationMs}ms</span>
                      </div>
                      <div className="mt-1 text-ink-muted">{t.resultSummary}</div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>
          )}

          {/* 实时执行 */}
          {!history && (
            <div className="space-y-3">
              {live.steps.length === 0 && !live.running && !live.error && (
                <EmptyState title="输入自然语言选址需求，Agent 将自动执行完整分析" hint="示例已预填。全流程确定性执行；未配置模型也可运行，AI 解读为可选项。" />
              )}
              {live.steps.length > 0 && (
                <Card>
                  <CardHeader><CardTitle className="text-[13px]">分析步骤</CardTitle></CardHeader>
                  <CardContent className="space-y-1">
                    {live.steps.map((s) => (
                      <div key={s.index} className="flex items-center gap-2 text-[12.5px]">
                        <Badge tone={s.status === "done" ? "teal" : s.status === "failed" ? "red" : s.status === "skipped" ? "gray" : "blue"}>
                          {s.status === "done" ? "完成" : s.status === "failed" ? "失败" : s.status === "skipped" ? "跳过" : "执行中"}
                        </Badge>
                        <span>{s.index}. {s.name}</span>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}
              {live.messages.map((m, i) => (
                <div key={i} className="rounded-card border border-surface-border bg-surface p-3 text-[13px] leading-relaxed whitespace-pre-wrap">{m}</div>
              ))}
              {live.tools.length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-1.5 text-[13px]"><Wrench size={13} /> 工具调用记录（真实执行）</CardTitle>
                    <CardDescription>成功与失败均如实记录并落库，可回放复核</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-1.5">
                    {live.tools.map((t, i) => (
                      <div key={i} className="rounded-lg border border-surface-border p-2 text-xs">
                        <div className="flex items-center gap-2">
                          <Badge tone={t.status === "ok" ? "teal" : t.status === "error" ? "red" : "blue"}>{t.status === "running" ? "执行中" : t.status}</Badge>
                          <span className="font-medium">{t.label}</span>
                          {t.isSimulated && <Badge tone="amber">模拟数据</Badge>}
                          {t.durationMs !== undefined && <span className="ml-auto text-ink-muted">{t.durationMs}ms</span>}
                        </div>
                        {t.summary && <div className="mt-1">{t.summary}</div>}
                        {t.error && <div className="mt-1 text-danger">失败原因：{t.error}</div>}
                        {t.sources && t.sources.length > 0 && <div className="mt-1 text-[10.5px] text-ink-muted">来源：{t.sources.join(" · ")}</div>}
                        {t.evidence && t.evidence.length > 0 && (
                          <ul className="mt-1 space-y-0.5 text-[11px] text-ink-muted">
                            {t.evidence.slice(0, 3).map((e, j) => <li key={j}>· {e}</li>)}
                          </ul>
                        )}
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}
              {live.conclusion && (
                <Card className="border-primary">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-[14px]">
                      <Bot size={15} className="text-primary" /> 推荐结论
                      <Badge tone={confidenceTone(live.conclusion.confidence)}>置信度 {live.conclusion.confidence}</Badge>
                    </CardTitle>
                    <CardDescription>分级依据：{live.conclusion.confidenceReason}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <p className="text-[13px] leading-relaxed whitespace-pre-wrap">{live.conclusion.text}</p>
                    {live.conclusion.recommended.length > 0 && (
                      <div className="space-y-1">
                        {live.conclusion.recommended.map((r, i) => (
                          <div key={r.candidateId} className="rounded-lg bg-primary-soft p-2 text-xs">
                            <span className="font-semibold">{i + 1}. {r.name}</span> — {r.reason}
                          </div>
                        ))}
                      </div>
                    )}
                    {live.conclusion.evidence.length > 0 && (
                      <div className="rounded-lg bg-surface-muted p-2">
                        <div className="mb-1 text-[11px] font-semibold text-primary-deep">数据依据</div>
                        <ul className="space-y-0.5 text-[11px] text-ink-muted">
                          {live.conclusion.evidence.map((e, i) => <li key={i}>· {e}</li>)}
                        </ul>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void generateReport()} disabled={reportBusy}>
                        <FileText size={13} /> 一键生成报告
                      </Button>
                      <Button size="sm" variant="outline" asChild>
                        <Link href="/site-selection"><MapPin size={13} /> 地图查看候选</Link>
                      </Button>
                    </div>
                    {reportMsg && <div className="text-xs text-accent">{reportMsg}</div>}
                  </CardContent>
                </Card>
              )}
              {live.error && <div className="rounded-lg bg-red-50 p-3 text-xs text-danger" role="alert">{live.error}</div>}
              <div ref={bottomRef} />
            </div>
          )}
        </div>
        {/* 输入区 */}
        <div className="border-t border-surface-border bg-surface p-3">
          <div className="flex gap-2">
            <Textarea
              className="min-h-[56px] text-[13px]"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="如：帮我分析深圳南山科技园片区是否适合建设新能源汽车充电站，并推荐三个值得进一步考察的位置"
              aria-label="选址需求输入"
            />
            <Button className="self-end" onClick={() => void runTask()} disabled={live.running || !input.trim()}>
              <Send size={14} /> {live.running ? "执行中" : "发送"}
            </Button>
          </div>
        </div>
      </div>

      {/* 右：结果卡片与地图联动 */}
      <div className="min-h-0 space-y-3 overflow-y-auto border-l border-surface-border bg-surface-muted p-3">
        <div className="text-[12px] font-semibold text-primary-deep">结果卡片</div>
        {live.cards.length === 0 && <div className="text-xs text-ink-muted">执行后此处展示锚点/统计/评分/对比卡片</div>}
        {live.cards.map((c, i) => (
          <Card key={i}>
            <CardHeader><CardTitle className="text-[12.5px]">{c.title}</CardTitle></CardHeader>
            <CardContent>
              {c.kind === "scores" ? (
                <div className="space-y-1 text-xs">
                  {((c.data as { ranking?: Array<{ name: string; total: number; evaluableWeight: number }> }).ranking ?? []).map((r) => (
                    <div key={r.name} className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{r.name}</span>
                      <span className="ml-auto font-bold text-primary">{r.total}</span>
                      <span className="text-ink-muted">{Math.round(r.evaluableWeight * 100)}%</span>
                    </div>
                  ))}
                </div>
              ) : c.kind === "candidates" ? (
                <div className="space-y-1 text-xs">
                  {(c.data as Array<{ name: string }>).map((p) => <div key={p.name}>· {p.name}</div>)}
                  <Link href="/site-selection" className="mt-1 inline-flex items-center gap-1 text-primary underline"><MapPin size={11} /> 地图联动查看</Link>
                </div>
              ) : (
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-[10.5px] leading-relaxed text-ink-muted">{JSON.stringify(c.data, null, 1).slice(0, 800)}</pre>
              )}
            </CardContent>
          </Card>
        ))}
        {candidates.length > 0 && (
          <Card>
            <CardHeader><CardTitle className="text-[13px]">库内候选（地图联动）</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-xs">
              {candidates.slice(0, 6).map((c) => <div key={c.id} className="truncate">· {c.name}</div>)}
              <Link href="/site-selection" className="mt-1 inline-flex items-center gap-1 text-primary underline"><MapPin size={11} /> 打开选址地图</Link>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}