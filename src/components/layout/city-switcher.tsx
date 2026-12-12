"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MapPin, Loader2 } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { CITIES } from "@/config/cities";
import { cn } from "@/lib/utils";

interface CityStatus {
  cityKey: string;
  cityName: string;
  hasData: boolean;
  poiCount: number;
  candidateCount: number;
  missing: string[];
}

/**
 * 城市切换器（V2.2）。
 * 切换后写服务端 Cookie 并 `router.refresh()`，由服务端按新城市重新取数 ——
 * 这是"切换后不残留上一城市数据"的关键：数据不来自前端缓存。
 */
export function CitySwitcher({ currentKey, cityName, className }: { currentKey: string; cityName: string; className?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function switchTo(key: string) {
    if (key === currentKey) return;
    setBusy(true);
    setMsg(null);
    try {
      const s = await api.post<CityStatus>("/api/city/switch", { cityKey: key });
      setMsg(
        s.hasData
          ? `已切换到${s.cityName}（POI ${s.poiCount} 条，候选 ${s.candidateCount} 个）`
          : `已切换到${s.cityName}：该城市尚未建立数据`,
      );
      startTransition(() => router.refresh());
    } catch (e) {
      setMsg(e instanceof ApiClientError ? e.message : "切换失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <MapPin size={13} className="text-primary" />
      <select
        value={currentKey}
        onChange={(e) => void switchTo(e.target.value)}
        disabled={busy}
        aria-label="切换城市"
        className="h-8 rounded-lg border border-surface-border bg-surface px-2 text-[13px] text-ink"
      >
        {CITIES.map((c) => (
          <option key={c.key} value={c.key}>
            {c.name}
            {c.centerVerified ? "" : "（示意中心）"}
          </option>
        ))}
      </select>
      {(busy || pending) && <Loader2 size={13} className="animate-spin text-primary" />}
      <span className="text-xs text-ink-muted">{cityName}</span>
      {msg && <span className="text-[11px] text-primary-deep">{msg}</span>}
    </div>
  );
}
