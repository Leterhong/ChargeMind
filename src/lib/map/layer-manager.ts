import type { AMapGroup, AMapMap, AMapMassMarks, AMapOverlay } from "@/lib/amap-loader";

/**
 * 地图图层管理器（V2.7 Map）。
 * 每类图层独立持有 overlay/group，只替换变化的那一层，避免版本切换/开关时全图重建。
 */
type ManagedObject = AMapGroup | AMapOverlay | AMapMassMarks;

interface Entry {
  object: ManagedObject;
  count: number;
  visible: boolean;
}

function isGroup(o: ManagedObject): o is AMapGroup {
  return typeof (o as AMapGroup).getOverlays === "function";
}

function isMass(o: ManagedObject): o is AMapMassMarks {
  return typeof (o as AMapMassMarks).setData === "function";
}

function hideObject(o: ManagedObject) {
  if (isGroup(o)) {
    for (const ov of o.getOverlays()) ov.hide();
  } else {
    o.hide();
  }
}

function showObject(o: ManagedObject) {
  if (isGroup(o)) {
    for (const ov of o.getOverlays()) ov.show();
  } else {
    o.show();
  }
}

export class MapLayerManager {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly map: AMapMap) {}

  /** 替换一层；count 为真实要素数，visible 控制显隐。 */
  set(id: string, object: ManagedObject, count: number, visible: boolean) {
    this.clear(id);
    this.entries.set(id, { object, count, visible });
    this.map.add(object);
    if (!visible) hideObject(object);
  }

  setVisible(id: string, visible: boolean) {
    const e = this.entries.get(id);
    if (!e) return;
    e.visible = visible;
    if (visible) showObject(e.object);
    else hideObject(e.object);
  }

  getCount(id: string): number {
    return this.entries.get(id)?.count ?? 0;
  }

  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, e] of this.entries) out[id] = e.count;
    return out;
  }

  clear(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    if (isGroup(e.object)) {
      for (const o of e.object.getOverlays()) e.object.removeOverlay(o);
    }
    this.map.remove(e.object);
    this.entries.delete(id);
  }

  clearAll() {
    for (const id of [...this.entries.keys()]) this.clear(id);
  }

  destroy() {
    this.clearAll();
  }
}
