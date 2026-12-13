"use client";

/**
 * 高德 JSAPI 2.0 加载器（环境变量驱动，无内置 Key）。
 * 未配置时返回明确错误，由页面显示配置指引；加载失败/超时可重试。
 * 插件（PlaceSearch/Driving）按需加载，作为 Web 服务 Key 缺失时的前端取数通路。
 */
export interface AMapOverlay {
  on(event: string, fn: (e?: unknown) => void): void;
  show(): void;
  hide(): void;
  getMap(): unknown;
  setPosition?(pos: [number, number]): void;
  setCenter?(center: [number, number]): void;
  setRadius?(r: number): void;
  setExtData?(data: unknown): void;
  getExtData?(): unknown;
}

export interface AMapGroup {
  addOverlay(o: AMapOverlay): void;
  removeOverlay(o: AMapOverlay): void;
  getOverlays(): AMapOverlay[];
}

export interface AMapMassMarks {
  setData(data: unknown[]): void;
  show(): void;
  hide(): void;
  on(event: string, fn: (e?: unknown) => void): void;
}

export interface AMapMap {
  add(o: AMapGroup | AMapOverlay | AMapMassMarks | AMapOverlay[]): void;
  remove(o: AMapGroup | AMapOverlay | AMapMassMarks | AMapOverlay[]): void;
  setFitView(overlays?: unknown, immediately?: boolean, avoid?: number[]): void;
  setCenter(center: [number, number]): void;
  setZoom(z: number): void;
  setZoomAndCenter(z: number, center: [number, number]): void;
  getCenter(): { getLng(): number; getLat(): number };
  getZoom?(): number;
  setMapStyle?(style: string): void;
  containerToLngLat?(pixel: [number, number]): { getLng(): number; getLat(): number };
  on(event: string, fn: (e?: unknown) => void): void;
  destroy(): void;
  resize?(): void;
}

export interface PlaceSearchPoi {
  id: string;
  name: string;
  type?: string;
  location: { getLng(): number; getLat(): number };
  address?: string;
  distance?: number;
}

export interface PlaceSearchResult {
  info: string;
  poiList?: { pois?: PlaceSearchPoi[]; count?: number };
}

export interface PlaceSearchLike {
  search(keyword: string, cb: (status: string, result: PlaceSearchResult) => void): void;
  searchNearBy(keyword: string, center: [number, number], radius: number, cb: (status: string, result: PlaceSearchResult) => void): void;
  setPageSize(n: number): void;
  setPageIndex(n: number): void;
}

/** 高德 Driving 返回的路径点（坐标由 SDK 提供，禁止自行插值） */
export interface DrivingStep {
  path?: Array<{ getLng(): number; getLat(): number }>;
  distance?: number;
  time?: number;
  instruction?: string;
}

export interface DrivingRouteResult {
  info: string;
  routes?: Array<{ distance: number; time: number; steps?: DrivingStep[] }>;
}

export interface DrivingLike {
  search(origin: [number, number], destination: [number, number], cb: (status: string, result: DrivingRouteResult) => void): void;
}

export interface AMapInfoWindow {
  open(map: AMapMap, pos: [number, number]): void;
  close(): void;
  setContent(html: string): void;
}

export interface AMapNS {
  Map: new (el: string | HTMLElement, opts: Record<string, unknown>) => AMapMap;
  Marker: new (opts: Record<string, unknown>) => AMapOverlay;
  CircleMarker: new (opts: Record<string, unknown>) => AMapOverlay;
  Circle: new (opts: Record<string, unknown>) => AMapOverlay;
  Polyline: new (opts: Record<string, unknown>) => AMapOverlay;
  Polygon: new (opts: Record<string, unknown>) => AMapOverlay;
  Rectangle: new (opts: Record<string, unknown>) => AMapOverlay;
  InfoWindow: new (opts: Record<string, unknown>) => AMapInfoWindow;
  OverlayGroup: new (overlays?: AMapOverlay[]) => AMapGroup;
  MassMarks: new (opts: Record<string, unknown>) => AMapMassMarks;
  LngLat: new (lng: number, lat: number) => unknown;
  plugin(names: string[], cb: () => void): void;
  PlaceSearch?: new (opts: Record<string, unknown>) => PlaceSearchLike;
  Driving?: new (opts: Record<string, unknown>) => DrivingLike;
}

declare global {
  interface Window {
    AMap?: AMapNS;
    _AMapSecurityConfig?: { securityJsCode: string };
    __chargemindAmapPromise?: Promise<AMapNS>;
  }
}

export function loadAmap(key: string, securityCode: string): Promise<AMapNS> {
  if (!key || !securityCode) {
    return Promise.reject(new Error("AMAP_NOT_CONFIGURED"));
  }
  if (window.AMap) return Promise.resolve(window.AMap);
  if (window.__chargemindAmapPromise) return window.__chargemindAmapPromise;

  window._AMapSecurityConfig = { securityJsCode: securityCode };
  window.__chargemindAmapPromise = new Promise<AMapNS>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(key)}`;
    script.async = true;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("AMAP_LOAD_TIMEOUT"));
    }, 20000);
    function cleanup() {
      clearTimeout(timer);
      window.__chargemindAmapPromise = undefined;
    }
    script.onload = () => {
      clearTimeout(timer);
      if (window.AMap) resolve(window.AMap);
      else {
        cleanup();
        reject(new Error("AMAP_LOAD_FAILED"));
      }
    };
    script.onerror = () => {
      cleanup();
      script.remove();
      reject(new Error("AMAP_LOAD_FAILED"));
    };
    document.head.appendChild(script);
  });
  return window.__chargemindAmapPromise;
}

/** 按需加载 JSAPI 服务插件（PlaceSearch/Driving 等）。 */
export function loadPlugins(AMap: AMapNS, names: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("PLUGIN_LOAD_TIMEOUT")), 15000);
    AMap.plugin(names, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}