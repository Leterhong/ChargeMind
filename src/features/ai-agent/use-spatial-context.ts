"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiClientError } from "@/lib/api-client";
import type { SpatialContextDto } from "@/lib/ai-agent/spatial-context";
import type { StrategyDetailDto } from "@/services/strategy-read";

/**
 * 空间上下文只按 taskId 读取；切换任务时立即清空旧数据并中止旧请求，
 * 防止慢请求覆盖新任务的地图与证据。
 */
export function useSpatialContext(taskId: string | null) {
  const [data, setData] = useState<SpatialContextDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    if (!taskId) {
      seqRef.current += 1;
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    const seq = ++seqRef.current;
    setData(null);
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<SpatialContextDto>(`/api/map/context?taskId=${encodeURIComponent(taskId)}`);
      if (seq !== seqRef.current) return;
      setData(res);
    } catch (e) {
      if (seq !== seqRef.current) return;
      setError(e instanceof ApiClientError ? e.message : e instanceof Error ? e.message : "空间上下文加载失败");
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    void load();
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  return { data, loading, error, retry: load };
}

/**
 * 策略读取层快照：用于右侧详情把证据 / 假设 / 调整 ID 翻译成可读内容。
 * 时间线与策略面板仍各自复用阶段一数据源，不在这里重写。
 */
export function useStrategySnapshot(taskId: string | null, taskStatus: string | null) {
  const [data, setData] = useState<StrategyDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const seqRef = useRef(0);

  const load = useCallback(async (showLoading = true) => {
    if (!taskId) {
      seqRef.current += 1;
      setData(null);
      setLoading(false);
      setError(null);
      setMissing(false);
      return;
    }
    const seq = ++seqRef.current;
    if (showLoading) setLoading(true);
    setError(null);
    try {
      const res = await api.get<StrategyDetailDto>(`/api/agent/tasks/${encodeURIComponent(taskId)}/strategy`);
      if (seq !== seqRef.current) return;
      setData(res);
      setMissing(false);
    } catch (e) {
      if (seq !== seqRef.current) return;
      if (e instanceof ApiClientError && e.code === "NOT_FOUND") {
        setData(null);
        setMissing(true);
      } else {
        setError(e instanceof ApiClientError ? e.message : e instanceof Error ? e.message : "策略快照加载失败");
      }
    } finally {
      if (seq === seqRef.current && showLoading) setLoading(false);
    }
  }, [taskId]);

  // 切换任务先清空旧快照，防止右侧详情短暂显示上一任务的假设/调整。
  useEffect(() => {
    setData(null);
    setError(null);
    setMissing(false);
    setLoading(Boolean(taskId));
  }, [taskId]);

  useEffect(() => {
    void load(true);
    if (!taskId || !taskStatus || !["running", "queued", "pending"].includes(taskStatus)) return;
    const timer = setInterval(() => { void load(false); }, 3000);
    return () => {
      clearInterval(timer);
      seqRef.current += 1;
    };
  }, [load, taskStatus, taskId]);

  return { data, loading, error, missing, retry: () => load(true) };
}
