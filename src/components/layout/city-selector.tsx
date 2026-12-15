"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { MapPin, Search, Star, X, ChevronLeft, Loader2, AlertTriangle, Check } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/**
 * 全局城市选择器（V2.3）。
 *
 * 唯一事实来源仍是服务端 Cookie（切城 → POST /api/city/switch → router.refresh()），
 * 组件本身不缓存任何业务数据，避免"界面显示成都、数据还是深圳"。
 *
 * 支持的检索方式与行政区划层级一一对应：
 * 省 → 市 → 区县 级联；名称 / 拼音 / 首字母 / adcode 搜索；最近使用；收藏。
 */

export interface RegionItem {
  adcode: string;
  name: string;
  shortName: string | null;
  level: string;
  parentAdcode: string | null;
  centerLng: number | null;
  centerLat: number | null;
  dataConfidence?: string;
  provinceName?: string | null;
  isMunicipality?: boolean;
}

interface Props {
  currentAdcode: string;
  currentName: string;
  provinceName: string | null;
  dataConfidence?: string;
  className?: string;
  /** 紧凑模式（顶栏用） */
  compact?: boolean;
}

const RECENT_KEY = "cm_recent_cities";
const FAV_KEY = "cm_fav_cities";
const MAX_RECENT = 6;

/** 最近使用/收藏条目：必须同时存名称，否则重开后只能显示 adcode（V2.3 验收发现） */
export interface CityEntry {
  code: string;
  name: string;
}

/** 兼容旧版仅存 code 的数组；无名称时暂以 code 兜底，下一次切换会写入名称 */
function readEntries(key: string): CityEntry[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    const out: CityEntry[] = [];
    for (const x of arr) {
      if (typeof x === "string" && /^\d{6}$/.test(x)) out.push({ code: x, name: x });
      else if (x && typeof x === "object") {
        const code = (x as { code?: unknown }).code;
        const name = (x as { name?: unknown }).name;
        if (typeof code === "string" && /^\d{6}$/.test(code)) out.push({ code, name: typeof name === "string" && name ? name : code });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function writeEntries(key: string, entries: CityEntry[], max = MAX_RECENT) {
  try {
    localStorage.setItem(key, JSON.stringify(entries.slice(0, max)));
  } catch {
    // localStorage 不可用（隐私模式）时静默降级，不影响切城
  }
}

export function CitySelector({ currentAdcode, currentName, provinceName, dataConfidence, className, compact }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const [q, setQ] = useState("");
  const [results, setResults] = useState<RegionItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [provinces, setProvinces] = useState<RegionItem[] | null>(null);
  const [province, setProvince] = useState<RegionItem | null>(null);
  const [cities, setCities] = useState<RegionItem[] | null>(null);
  const [city, setCity] = useState<RegionItem | null>(null);
  const [districts, setDistricts] = useState<RegionItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [recent, setRecent] = useState<CityEntry[]>([]);
  const [favs, setFavs] = useState<CityEntry[]>([]);
  const boxRef = useRef<HTMLDivElement>(null);
  const searchSeq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // 打开时载入省份、最近、收藏（按需，不预加载全量）
  useEffect(() => {
    if (!open) return;
    setMsg(null);
    setRecent(readEntries(RECENT_KEY));
    setFavs(readEntries(FAV_KEY));
    if (provinces) return;
    setLoadError(null);
    api
      .get<{ items: RegionItem[] }>("/api/regions?level=province")
      .then((r) => setProvinces(r.items))
      .catch((e) => setLoadError(e instanceof ApiClientError ? e.message : "省份列表加载失败"));
  }, [open, provinces]);

  // 点外部 / Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
    else {
      setQ("");
      setResults(null);
      setProvince(null);
      setCities(null);
      setCity(null);
      setDistricts(null);
    }
  }, [open]);

  const doSearch = useCallback(async (keyword: string) => {
    const kw = keyword.trim();
    if (!kw) {
      setResults(null);
      setSearching(false);
      return;
    }
    const seq = ++searchSeq.current; // 防竞态：旧响应不得覆盖新结果
    setSearching(true);
    try {
      const r = await api.get<{ items: RegionItem[] }>(`/api/regions?q=${encodeURIComponent(kw)}&limit=20`);
      if (seq !== searchSeq.current) return;
      setResults(r.items);
    } catch (e) {
      if (seq !== searchSeq.current) return;
      setResults([]);
      setLoadError(e instanceof ApiClientError ? e.message : "搜索失败");
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void doSearch(q), 220);
    return () => clearTimeout(t);
  }, [q, doSearch]);

  async function loadCities(prov: RegionItem) {
    setProvince(prov);
    setCities(null);
    setCity(null);
    setDistricts(null);
    setQ("");
    setResults(null);
    try {
      const r = await api.get<{ items: RegionItem[] }>(`/api/regions?parent=${prov.adcode}&cities=1`);
      setCities(r.items);
    } catch (e) {
      setCities([]);
      setLoadError(e instanceof ApiClientError ? e.message : "城市列表加载失败");
    }
  }

  async function loadDistricts(c: RegionItem) {
    setCity(c);
    setDistricts(null);
    try {
      const r = await api.get<{ items: RegionItem[] }>(`/api/regions?parent=${c.adcode}&level=district`);
      setDistricts(r.items);
    } catch {
      setDistricts([]);
    }
  }

  async function switchTo(adcode: string, name: string) {
    if (adcode === currentAdcode) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await api.post<{ cityKey: string; cityName: string; hasData: boolean; poiCount: number }>("/api/city/switch", {
        cityKey: adcode,
      });
      const entry: CityEntry = { code: adcode, name };
      const next = [entry, ...readEntries(RECENT_KEY).filter((x) => x.code !== adcode)];
      writeEntries(RECENT_KEY, next);
      setRecent(next);
      setMsg(`已切换到${name}`);
      setOpen(false);
      // 必须整页重载：Next 客户端路由缓存可能复用同一路径的旧 RSC 数据，
      // 仅 router.refresh() 会导致页面头部城市已变、调查列表仍是旧城市。
      const url = new URL(window.location.href);
      url.searchParams.delete("task");
      window.location.assign(url.toString());
    } catch (e) {
      setMsg(e instanceof ApiClientError ? e.message : "切换失败");
    } finally {
      setBusy(false);
    }
  }

  function toggleFav(entry: CityEntry) {
    const exists = favs.some((x) => x.code === entry.code);
    const next = exists ? favs.filter((x) => x.code !== entry.code) : [entry, ...favs];
    writeEntries(FAV_KEY, next, 12);
    setFavs(next);
  }

  const isFav = (adcode: string) => favs.some((x) => x.code === adcode);

  const currentProvinceLabel = provinceName && provinceName !== currentName ? provinceName : "直辖市";

  return (
    <div ref={boxRef} className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="选择城市"
        aria-expanded={open}
        className={cn(
          "flex items-center gap-1.5 rounded-lg border border-surface-border bg-surface px-2.5 text-left transition hover:border-primary/40",
          compact ? "h-8 text-[13px]" : "h-9 text-sm",
        )}
      >
        <MapPin size={14} className="shrink-0 text-primary" />
        <span className="font-medium text-ink">{currentName}</span>
        {!compact && <span className="text-[11px] text-ink-muted">{currentProvinceLabel}</span>}
        {dataConfidence === "partial" && <AlertTriangle size={12} className="text-warning" aria-label="该地区数据受限" />}
        {busy && <Loader2 size={12} className="animate-spin text-primary" />}
      </button>

      {open && (
        <div className="absolute right-0 top-[calc(100%+6px)] z-50 w-[min(360px,calc(100vw-96px))] max-h-[calc(100vh-80px)] overflow-hidden rounded-card border border-surface-border bg-surface p-3 shadow-lg">
          {/* 搜索 */}
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-muted" />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索城市 / 拼音 / 首字母 / 行政区划码"
              aria-label="搜索行政区划"
              className="h-8 w-full rounded-lg border border-surface-border bg-white pl-8 pr-8 text-[13px] outline-none focus:border-primary"
            />
            {q && (
              <button type="button" onClick={() => setQ("")} aria-label="清空搜索" className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-muted">
                <X size={13} />
              </button>
            )}
          </div>

          {loadError && <div className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-warning">{loadError}</div>}

          {/* 搜索结果 */}
          {q ? (
            <div className="mt-2 max-h-[300px] overflow-y-auto">
              {searching && <div className="px-2 py-3 text-[12px] text-ink-muted">搜索中…</div>}
              {!searching && results && results.length === 0 && (
                <div className="px-2 py-3 text-[12px] text-ink-muted">未找到匹配的行政区划</div>
              )}
              {(results ?? []).map((item) => (
                <Row
                  key={item.adcode}
                  item={item}
                  active={item.adcode === currentAdcode}
                  fav={isFav(item.adcode)}
                  onPick={() => void switchTo(item.adcode, item.name)}
                  onFav={() => toggleFav({ code: item.adcode, name: item.name })}
                />
              ))}
            </div>
          ) : (
            <div className="mt-2 max-h-[320px] overflow-y-auto">
              {/* 面包屑 / 返回 */}
              {(province || city) && (
                <button
                  type="button"
                  onClick={() => {
                    if (city) {
                      setCity(null);
                      setDistricts(null);
                    } else {
                      setProvince(null);
                      setCities(null);
                    }
                  }}
                  className="mb-1 flex items-center gap-1 px-1 py-1 text-[12px] text-primary-deep"
                >
                  <ChevronLeft size={13} /> 返回{province && !city ? "省份列表" : "城市列表"}
                </button>
              )}

              {/* 最近 / 收藏 */}
              {!province && (
                <>
                  {recent.length > 0 && (
                    <Section title="最近使用">
                      {recent.map((entry) => (
                        <Chip
                          key={entry.code}
                          label={entry.name}
                          onClick={() => void switchTo(entry.code, entry.code === currentAdcode ? currentName : entry.name)}
                        />
                      ))}
                    </Section>
                  )}
                  {favs.length > 0 && (
                    <Section title="收藏">
                      {favs.map((entry) => (
                        <Chip key={entry.code} label={entry.name} onClick={() => void switchTo(entry.code, entry.name)} />
                      ))}
                    </Section>
                  )}
                </>
              )}

              {/* 省 → 市 → 区县（省级只做导航，不提供收藏：收藏一个省无法切换成"城市"） */}
              {!province &&
                (provinces ? provinces.map((p) => <Row key={p.adcode} item={p} active={false} fav={false} onPick={() => void loadCities(p)} />) : <div className="px-2 py-3 text-[12px] text-ink-muted">省份列表加载中…</div>)}

              {province && !city && (
                <>
                  <div className="px-1 pb-1 text-[11px] text-ink-muted">{province.name}</div>
                  {cities === null && <div className="px-2 py-3 text-[12px] text-ink-muted">加载中…</div>}
                  {cities?.length === 0 && <div className="px-2 py-3 text-[12px] text-ink-muted">该省下暂无可选城市</div>}
                  {cities?.map((c) => (
                    <Row
                      key={c.adcode}
                      item={c}
                      active={c.adcode === currentAdcode}
                      fav={isFav(c.adcode)}
                      onPick={() => void switchTo(c.adcode, c.name)}
                      onMore={() => void loadDistricts(c)}
                      onFav={() => toggleFav({ code: c.adcode, name: c.name })}
                    />
                  ))}
                </>
              )}

              {city && (
                <>
                  <div className="px-1 pb-1 text-[11px] text-ink-muted">
                    {city.name} · 区县（选择区县将切换到所属城市 {city.name}）
                  </div>
                  {districts === null && <div className="px-2 py-3 text-[12px] text-ink-muted">加载中…</div>}
                  {districts?.length === 0 && <div className="px-2 py-3 text-[12px] text-ink-muted">该市不设区县（直筒子市）</div>}
                  {districts?.map((d) => (
                    <div key={d.adcode} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-primary-soft/60">
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{d.name}</span>
                      <span className="text-[11px] text-ink-muted">{d.adcode}</span>
                      <button
                        type="button"
                        onClick={() => void switchTo(city.adcode, `${city.name}（${d.name}）`)}
                        className="rounded border border-surface-border px-1.5 py-0.5 text-[11px] text-primary-deep"
                      >
                        定位
                      </button>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {msg && <div className="mt-2 text-[11px] text-primary-deep">{msg}</div>}
          <div className="mt-2 border-t border-surface-border pt-2 text-[10.5px] leading-relaxed text-ink-muted">
            分析单位为「地级市」；港澳台数据受限，仅可查看区划，不参与正式分析。
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-2">
      <div className="mb-1 px-1 text-[10.5px] uppercase tracking-wide text-ink-muted">{title}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

function Chip({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-full border border-surface-border px-2 py-0.5 text-[11.5px] text-ink hover:border-primary/50 hover:text-primary-deep"
    >
      {label}
    </button>
  );
}

function Row({
  item,
  active,
  fav,
  onPick,
  onMore,
  onFav,
}: {
  item: RegionItem;
  active: boolean;
  fav: boolean;
  onPick: () => void;
  onMore?: () => void;
  onFav?: () => void;
}) {
  const limited = item.dataConfidence === "partial";
  return (
    <div className={cn("group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-primary-soft/60", active && "bg-primary-soft/70")}>
      <button type="button" onClick={onPick} className="min-w-0 flex-1 text-left">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-ink">{item.name}</span>
          {item.isMunicipality && <span className="rounded bg-primary-soft px-1 text-[10px] text-primary-deep">直辖市</span>}
          {limited && <AlertTriangle size={11} className="text-warning" aria-label="数据受限" />}
          {active && <Check size={12} className="text-primary" aria-label="当前城市" />}
        </div>
        <div className="text-[10.5px] text-ink-muted">
          {item.provinceName && item.provinceName !== item.name ? `${item.provinceName} · ` : ""}
          {item.adcode}
        </div>
      </button>
      {onMore && (
        <button type="button" onClick={onMore} className="text-[11px] text-primary-deep opacity-0 transition group-hover:opacity-100" aria-label={`查看${item.name}下辖区县`}>
          区县
        </button>
      )}
      {onFav && (
        <button type="button" onClick={onFav} aria-label={fav ? "取消收藏" : "收藏"} className={cn("shrink-0", fav ? "text-amber-500" : "text-ink-muted opacity-40 group-hover:opacity-100")}>
          <Star size={13} fill={fav ? "currentColor" : "none"} />
        </button>
      )}
    </div>
  );
}
