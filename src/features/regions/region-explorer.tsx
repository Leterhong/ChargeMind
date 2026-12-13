"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Home, MapPin } from "lucide-react";
import { api, ApiClientError } from "@/lib/api-client";
import { RegionMap, type RegionMarker, type RegionBoundaryView } from "@/components/map/region-map";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 全国行政区划浏览器（V2.3 第 4 步）。
 *
 * 全国 → 省 → 市 → 区县 逐级下钻；点击上级回退。
 * - 全国视图：34 个省级标记（**不画国界**，规避地图合规风险）。
 * - 省/市/区视图：该层级**真实行政边界**（高德 polyline 原样绘制）。
 * - 边界按需加载并缓存；加载失败与"无边界"明确区分。
 */

interface RegionNode {
  adcode: string;
  name: string;
  level: string;
  centerLng: number | null;
  centerLat: number | null;
  parentAdcode?: string | null;
  isMunicipality?: boolean;
}

interface ChainNode {
  adcode: string;
  name: string;
  level: string;
}

interface Props {
  jsapiKey: string;
  securityCode: string;
}

const LEVEL_META: Record<string, { zoom: number; center: [number, number] }> = {
  country: { zoom: 4, center: [104.0, 35.0] },
  province: { zoom: 7, center: [104.0, 35.0] },
  city: { zoom: 10, center: [104.0, 35.0] },
  district: { zoom: 12, center: [104.0, 35.0] },
};

export function RegionExplorer({ jsapiKey, securityCode }: Props) {
  const [level, setLevel] = useState<string>("country");
  const [current, setCurrent] = useState<RegionNode | null>(null);
  const [chain, setChain] = useState<ChainNode[]>([]);
  const [markers, setMarkers] = useState<RegionMarker[]>([]);
  const [list, setList] = useState<RegionNode[]>([]);
  const [boundary, setBoundary] = useState<RegionBoundaryView | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 列表与边界各自独立防竞态：drill() 会并行发两个请求，
  // 共用一个序号会让后发的请求把先发的成功结果判为过期（实测：下钻后列表永远"加载中"）。
  const listSeqRef = useRef(0);
  const boundarySeqRef = useRef(0);

  const fetchList = useCallback(async (params: string) => {
    const seq = ++listSeqRef.current;
    setLoadingList(true);
    setError(null);
    try {
      const r = await api.get<{ items: RegionNode[] }>(params);
      if (seq !== listSeqRef.current) return;
      setList(r.items);
      setMarkers(
        r.items
          .filter((x) => x.centerLng !== null && x.centerLat !== null)
          .map((x) => ({ adcode: x.adcode, name: x.name, lng: x.centerLng as number, lat: x.centerLat as number, level: x.level, isMunicipality: x.isMunicipality })),
      );
    } catch (e) {
      if (seq !== listSeqRef.current) return;
      setError(e instanceof ApiClientError ? e.message : "加载失败");
      setList([]);
      setMarkers([]);
    } finally {
      if (seq === listSeqRef.current) setLoadingList(false);
    }
  }, []);

  const fetchBoundary = useCallback(async (adcode: string) => {
    const seq = ++boundarySeqRef.current;
    setBoundary({ polyline: "", available: false, loading: true, error: null, reason: null });
    try {
      const b = await api.get<{
        adcode: string;
        polyline: string | null;
        available: boolean;
        error: string | null;
        reason: string | null;
      }>(`/api/regions/boundary?adcode=${adcode}`);
      if (seq !== boundarySeqRef.current) return;
      setBoundary({ polyline: b.polyline ?? "", available: b.available, loading: false, error: b.error, reason: b.reason });
    } catch (e) {
      if (seq !== boundarySeqRef.current) return;
      setBoundary({ polyline: "", available: false, loading: false, error: e instanceof ApiClientError ? e.message : "边界加载失败", reason: null });
    }
  }, []);

  // 初始：全国 → 省级
  useEffect(() => {
    void fetchList("/api/regions?level=province");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goCountry = () => {
    setLevel("country");
    setCurrent(null);
    setChain([]);
    setBoundary(null);
    void fetchList("/api/regions?level=province");
  };

  const drill = async (node: RegionNode) => {
    setCurrent(node);
    const newChain = [...chain.filter((c) => c.adcode !== node.adcode), { adcode: node.adcode, name: node.name, level: node.level }];
    setChain(newChain);

    if (node.level === "province") {
      setLevel("province");
      await Promise.all([fetchList(`/api/regions?parent=${node.adcode}&cities=1`), fetchBoundary(node.adcode)]);
    } else if (node.level === "city") {
      setLevel("city");
      await Promise.all([fetchList(`/api/regions?parent=${node.adcode}&level=district`), fetchBoundary(node.adcode)]);
    } else {
      // 区县：只取边界，不再下钻
      setLevel("district");
      setList([]);
      setMarkers([]);
      await fetchBoundary(node.adcode);
    }
  };

  const onMarkerClick = (adcode: string, nodeLevel: string) => {
    const node = list.find((x) => x.adcode === adcode);
    if (!node) return;
    if (nodeLevel === "district") {
      void drill(node);
    } else {
      void drill(node);
    }
  };

  // 从面包屑回到某一级
  const backTo = async (idx: number) => {
    if (idx < 0) {
      goCountry();
      return;
    }
    const target = chain[idx];
    if (!target) return;
    const node: RegionNode = { adcode: target.adcode, name: target.name, level: target.level, centerLng: null, centerLat: null };
    setChain(chain.slice(0, idx + 1));
    await drill(node);
  };

  const meta = LEVEL_META[level] ?? { zoom: 4, center: [104.0, 35.0] as [number, number] };
  const center: [number, number] = current?.centerLng != null && current?.centerLat != null ? [current.centerLng, current.centerLat] : meta.center;
  const zoom = meta.zoom;

  return (
    <div className="flex flex-col gap-3 lg:flex-row">
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink">
          <button type="button" onClick={goCountry} className={cn("flex items-center gap-0.5 text-primary-deep hover:underline", !current && "font-semibold")}>
            <Home size={12} /> 全国
          </button>
          {chain.map((c, i) => (
            <span key={c.adcode} className="flex items-center gap-0.5">
              <ChevronRight size={12} className="text-ink-muted" />
              <button
                type="button"
                onClick={() => void backTo(i)}
                className={cn("hover:underline", i === chain.length - 1 ? "font-semibold text-primary-deep" : "text-ink")}
              >
                {c.name}
              </button>
            </span>
          ))}
        </div>
        <RegionMap
          center={center}
          zoom={zoom}
          markers={markers}
          boundary={boundary}
          onMarkerClick={onMarkerClick}
          jsapiKey={jsapiKey}
          securityCode={securityCode}
          className="h-[420px] lg:h-[520px]"
        />
        {error && <div className="mt-2 rounded border border-red-100 bg-red-50 px-2.5 py-1.5 text-[12px] text-danger">{error}</div>}
      </div>

      <aside className="w-full shrink-0 lg:w-64">
        <div className="rounded-card border border-surface-border bg-surface">
          <div className="flex items-center gap-1.5 border-b border-surface-border px-3 py-2 text-[12.5px] font-semibold text-ink">
            <MapPin size={13} className="text-primary" />
            {current ? current.name : "省级行政区"}
            <span className="ml-auto text-[11px] font-normal text-ink-muted">{list.length} 个</span>
          </div>
          <div className="max-h-[420px] overflow-y-auto lg:max-h-[520px]">
            {loadingList && <div className="px-3 py-4 text-[12px] text-ink-muted">加载中…</div>}
            {!loadingList && list.length === 0 && !error && <div className="px-3 py-4 text-[12px] text-ink-muted">{current ? "该区域无下级（或为直筒子市）" : "暂无数据"}</div>}
            {list.map((n) => (
              <button
                key={n.adcode}
                type="button"
                onClick={() => void drill(n)}
                className="flex w-full items-center gap-1 px-3 py-1.5 text-left text-[13px] text-ink hover:bg-primary-soft/60"
              >
                <span className="min-w-0 flex-1 truncate">{n.name}</span>
                {n.isMunicipality && <span className="rounded bg-primary-soft px-1 text-[10px] text-primary-deep">直辖市</span>}
                <span className="text-[10.5px] text-ink-muted">{n.adcode}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}
