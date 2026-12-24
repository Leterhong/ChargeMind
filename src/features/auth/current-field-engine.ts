import { SPOTS, startCity } from "./city-demo-engine";

export type HeroMode = "demand" | "coverage" | "evidence";
export type AuthVariant = "login" | "register";
export type FocusField = "name" | "email" | "password" | "confirm" | null;
export type AuthPhase = "idle" | "busy" | "success";

export interface SixDimScores {
  demand: number;
  coverage: number;
  competition: number;
  accessibility: number;
  commercial: number;
  feasibility: number;
}

export interface CurrentFieldOptions {
  mode?: HeroMode;
  variant?: AuthVariant;
  focusField?: FocusField;
  phase?: AuthPhase;
  reducedMotion: boolean;
  onReady?: () => void;
  onSignal?: (count: number) => void;
  onMarker?: (count: number) => void;
  onScores?: (scores: SixDimScores) => void;
  onZoom?: (percent: number) => void;
}

export interface CurrentFieldController {
  setMode: (mode: HeroMode) => void;
  setVariant: (variant: AuthVariant) => void;
  focusField: (field: FocusField) => void;
  setPhase: (phase: AuthPhase) => void;
  resetView: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  dispose: () => void;
}

interface CameraState {
  x: number;
  z: number;
  dist: number;
  yaw: number;
  pitch: number;
}

interface ProbeState {
  x: number;
  z: number;
  r: number;
  on: number;
  fill: number;
}

interface CityApi {
  set: (state: {
    cam?: Partial<CameraState>;
    probe?: Partial<ProbeState>;
    tone?: number[];
    arc?: number;
    plan?: number;
  }) => void;
  setClaim: (x: number, z: number) => void;
  look: (x: number, y: number) => void;
  turn: (delta: number) => void;
  ripple: (x: number, z: number) => void;
  pick: (px: number, py: number) => [number, number] | null;
  inside: () => number;
  zoomBy: (factor: number) => void;
  zoomTo: (distance: number) => void;
  getDist: () => number;
  stop: () => void;
}

type StartCity = (canvas: HTMLCanvasElement, options?: { still?: boolean; onFrame?: (api: CityApi) => void }) => CityApi;

interface ModePreset {
  cam: CameraState;
  probeR: number;
  arc: number;
  plan: number;
  tone: [number, number, number];
}

const STORE: [number, number] = [Number(SPOTS.store[0]), Number(SPOTS.store[1])];
const CLAIM: [number, number] = [Number(SPOTS.claim[0]), Number(SPOTS.claim[1])];
const EMPTY: [number, number] = [Number(SPOTS.empty[0]), Number(SPOTS.empty[1])];
const ZOOM_MIN = 38;
const ZOOM_MAX = 380;

// A smaller, calmer aerial framing than the supplied demo: the city is a full brand scene,
// not a block-level close-up. The blue scan, orange candidate, mint parks and people remain.
const MODE_PRESETS: Record<HeroMode, ModePreset> = {
  demand: {
    cam: { x: STORE[0], z: STORE[1] - 1, dist: 108, yaw: 0.46, pitch: 0.68 },
    probeR: 10.5,
    arc: 0,
    plan: 0,
    tone: [0.06, 0.27, 0.98],
  },
  coverage: {
    cam: { x: 8, z: -2, dist: 238, yaw: 0.55, pitch: 0.78 },
    probeR: 22,
    arc: 0,
    plan: 0,
    tone: [0.0, 0.45, 0.63],
  },
  evidence: {
    cam: { x: 36, z: -24, dist: 238, yaw: -0.64, pitch: 0.72 },
    probeR: 10,
    arc: 1,
    plan: 1,
    tone: [0.04, 0.28, 0.95],
  },
};
const REGISTER_CAMERA: CameraState = { x: EMPTY[0], z: EMPTY[1] - 1, dist: 158, yaw: 0.35, pitch: 0.68 };
const REGISTER_PROBE_R = 13;

// Field focus gives the scan a small pulse around its anchor, never a jump to the edge.
const FIELD_OFFSETS: Record<Exclude<FocusField, null>, [number, number, number]> = {
  name: [-2.2, 1.8, 0.97],
  email: [0, 0, 1],
  password: [3, -2.2, 1.07],
  confirm: [-2.6, 2, 1.04],
};

function illustrativeScores(x: number, z: number): SixDimScores {
  const clamp = (value: number) => Math.max(28, Math.min(94, Math.round(value)));
  return {
    demand: clamp(70 + 15 * Math.sin(x * 0.052 + z * 0.037 + 0.5) + 4 * Math.sin(z * 0.11)),
    coverage: clamp(62 + 18 * Math.sin(x * 0.043 - z * 0.058 + 1.7)),
    competition: clamp(58 + 16 * Math.sin(x * 0.036 + z * 0.049 + 2.5)),
    accessibility: clamp(66 + 14 * Math.sin(x * 0.05 - z * 0.027 + 4.0)),
    commercial: clamp(67 + 15 * Math.sin(x * 0.031 + z * 0.054 + 5.1)),
    feasibility: clamp(55 + 13 * Math.sin(x * 0.061 + z * 0.042 + 0.8)),
  };
}

/**
 * ChargeMind hero controller around the user-supplied WebGL city model.
 * Visible console modes are primary; the account sheet still drives quiet focus pulses
 * and a cinematic dive into the workspace on success.
 */
export function createCurrentField(canvas: HTMLCanvasElement, opts: CurrentFieldOptions): CurrentFieldController {
  let mode: HeroMode = opts.mode ?? "demand";
  let variant: AuthVariant = opts.variant ?? "login";
  let focus: FocusField = opts.focusField ?? null;
  let phase: AuthPhase = opts.phase ?? "idle";
  let successLocked = false;
  let disposed = false;
  let readySent = false;
  let markerCount = 0;
  let candidate = { x: CLAIM[0], z: CLAIM[1] };
  let probeTarget = { x: STORE[0], z: STORE[1] };
  let lastSignalAt = 0;
  let dragId = -1;
  let dragging = false;
  let dragMoved = false;
  let dragX = 0;
  let dragY = 0;
  let pinching = false;
  let lastPinchDistance = 0;
  const pointers = new Map<number, { x: number; y: number }>();

  const start = startCity as unknown as StartCity;
  let engine: CityApi;
  const onFrame = (frameApi: CityApi) => {
    if (disposed) return;
    if (!readySent) {
      readySent = true;
      queueMicrotask(() => {
        if (!disposed) opts.onReady?.();
      });
    }
    const now = performance.now();
    if (now - lastSignalAt > 230) {
      lastSignalAt = now;
      opts.onSignal?.(frameApi.inside());
    }
  };
  try {
    engine = start(canvas, { still: opts.reducedMotion, onFrame });
  } catch (error) {
    console.warn("ChargeMind city model could not start", error);
    throw error;
  }

  function evidenceCamera() {
    const span = Math.hypot(candidate.x - STORE[0], candidate.z - STORE[1]);
    return {
      ...MODE_PRESETS.evidence.cam,
      // Bias the frame slightly upward so the candidate, arc and demand anchor
      // sit above the legend and console instead of sliding behind them.
      x: (candidate.x + STORE[0]) / 2 + 4.5,
      z: (candidate.z + STORE[1]) / 2 - 6,
      dist: Math.max(185, Math.min(380, 132 + span * 0.95)),
    };
  }

  function sceneAnchor(): [number, number] {
    if (mode === "evidence") return [candidate.x, candidate.z];
    if (mode === "demand" && variant === "register") return EMPTY;
    return STORE;
  }

  function sceneCamera(): CameraState {
    if (mode === "evidence") return evidenceCamera();
    if (mode === "demand" && variant === "register") return { ...REGISTER_CAMERA };
    return { ...MODE_PRESETS[mode].cam };
  }

  function sceneProbeR() {
    if (mode === "demand" && variant === "register") return REGISTER_PROBE_R;
    return MODE_PRESETS[mode].probeR;
  }

  function scenePlan() {
    if (mode === "evidence") return 1;
    return mode === "demand" && variant === "register" ? 1 : 0;
  }

  function syncZoom() {
    canvas.dataset.zoomDistance = engine.getDist().toFixed(1);
    opts.onZoom?.(Math.round((sceneCamera().dist / Math.max(1, engine.getDist())) * 100));
  }

  function applyFocus() {
    if (!focus) return;
    const anchor = sceneAnchor();
    const offset = FIELD_OFFSETS[focus];
    const point = { x: anchor[0] + offset[0], z: anchor[1] + offset[1] };
    probeTarget = point;
    engine.set({ probe: { x: point.x, z: point.z, r: sceneProbeR() * offset[2], on: 1, fill: 1 } });
  }

  function applyScene() {
    const anchor = sceneAnchor();
    probeTarget = { x: anchor[0], z: anchor[1] };
    const preset = MODE_PRESETS[mode];
    engine.set({
      cam: sceneCamera(),
      probe: { x: anchor[0], z: anchor[1], r: sceneProbeR(), on: 1, fill: 1 },
      tone: [...preset.tone],
      arc: preset.arc,
      plan: scenePlan(),
    });
    syncZoom();
    if (focus) applyFocus();
  }

  engine.setClaim(candidate.x, candidate.z);
  applyScene();
  opts.onMarker?.(0);
  opts.onScores?.(illustrativeScores(candidate.x, candidate.z));

  function zoomBy(factor: number) {
    if (disposed || successLocked) return;
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, engine.getDist() * factor));
    engine.zoomTo(next);
    syncZoom();
  }

  function placeAt(point: { x: number; z: number }) {
    if (disposed || successLocked || phase === "success") return;
    const { x, z } = point;
    candidate = { x, z };
    probeTarget = { x, z };
    markerCount += 1;
    engine.setClaim(x, z);
    engine.ripple(x, z);
    engine.set({
      cam:
        mode === "evidence"
          ? evidenceCamera()
          : { ...sceneCamera(), x, z: z - 0.9, dist: engine.getDist() },
      probe: { x, z, r: sceneProbeR(), on: 1, fill: 1 },
      ...(mode === "evidence" ? { arc: 1, plan: 1 } : {}),
    });
    syncZoom();
    opts.onMarker?.(markerCount);
    opts.onScores?.(illustrativeScores(x, z));
    opts.onSignal?.(engine.inside());
  }

  function localCoordinates(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    return {
      px: e.clientX - rect.left,
      py: e.clientY - rect.top,
      nx: ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      ny: ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1,
    };
  }

  function groundAt(e: PointerEvent) {
    const { px, py } = localCoordinates(e);
    const point = engine.pick(px, py);
    if (!point) return null;
    const [x, z] = point;
    return Number.isFinite(x) && Number.isFinite(z) ? { x, z } : null;
  }

  function pointerDistance() {
    const items = [...pointers.values()];
    if (items.length < 2) return 0;
    return Math.hypot(items[0]!.x - items[1]!.x, items[0]!.y - items[1]!.y);
  }

  const onPointerDown = (e: PointerEvent) => {
    if (successLocked || (e.pointerType === "mouse" && e.button !== 0)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      pinching = true;
      lastPinchDistance = pointerDistance();
      dragging = false;
      dragId = -1;
      dragMoved = false;
    } else if (pointers.size === 1) {
      dragging = true;
      dragMoved = false;
      dragId = e.pointerId;
      dragX = e.clientX;
      dragY = e.clientY;
    }
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // best effort
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (successLocked) return;
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinching || pointers.size >= 2) {
      const distance = pointerDistance();
      if (lastPinchDistance > 0 && distance > 0) zoomBy(lastPinchDistance / distance);
      lastPinchDistance = distance;
      return;
    }
    const { nx, ny } = localCoordinates(e);
    engine.look(nx, ny);
    if (dragging && e.pointerId === dragId) {
      const dx = e.clientX - dragX;
      const dy = e.clientY - dragY;
      if (Math.abs(dx) + Math.abs(dy) > 0.7) dragMoved = true;
      dragX = e.clientX;
      dragY = e.clientY;
      if (dragMoved) engine.turn(dx * 0.005);
      return;
    }
    const point = groundAt(e);
    if (!point) return;
    probeTarget = point;
    engine.set({ probe: { x: point.x, z: point.z, r: sceneProbeR(), on: 1, fill: 1 } });
  };

  function endPointer(e: PointerEvent, canceled = false) {
    pointers.delete(e.pointerId);
    if (e.pointerId === dragId) {
      const wasDrag = dragMoved;
      dragging = false;
      dragId = -1;
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (!canceled && !wasDrag) {
        const point = groundAt(e);
        if (point) placeAt(point);
      }
    }
    if (pointers.size < 2) {
      pinching = false;
      lastPinchDistance = 0;
    }
  }

  const onPointerUp = (e: PointerEvent) => endPointer(e, false);
  const onPointerCancel = (e: PointerEvent) => endPointer(e, true);
  const onPointerLeave = () => {
    if (!dragging && !pinching) engine.look(0, 0);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const delta = Math.max(-120, Math.min(120, e.deltaY));
    zoomBy(Math.exp(delta * 0.0016));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (successLocked) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      engine.turn(e.key === "ArrowLeft" ? -0.16 : 0.16);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      placeAt(probeTarget);
    } else if (e.key === "+" || e.key === "=" || e.key === "ArrowUp") {
      e.preventDefault();
      zoomBy(0.84);
    } else if (e.key === "-" || e.key === "_" || e.key === "ArrowDown") {
      e.preventDefault();
      zoomBy(1.19);
    } else if (e.key === "Home" || e.key === "0") {
      e.preventDefault();
      api.resetView();
    }
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("keydown", onKeyDown);

  const api: CurrentFieldController = {
    setMode(next) {
      if (disposed || successLocked) return;
      mode = next;
      focus = null;
      applyScene();
    },
    setVariant(next) {
      if (disposed || successLocked || next === variant) return;
      variant = next;
      focus = null;
      applyScene();
    },
    focusField(next) {
      if (disposed || successLocked) return;
      if (next === focus) return;
      focus = next;
      if (!focus) {
        const anchor = sceneAnchor();
        probeTarget = { x: anchor[0], z: anchor[1] };
        engine.set({ probe: { x: anchor[0], z: anchor[1], r: sceneProbeR(), on: 1, fill: 1 } });
        return;
      }
      applyFocus();
      engine.ripple(probeTarget.x, probeTarget.z);
    },
    setPhase(next) {
      if (disposed) return;
      const previous = phase;
      phase = next;
      if (next === "success") {
        successLocked = true;
        const target: [number, number] =
          mode === "evidence" ? [candidate.x, candidate.z] : variant === "register" ? EMPTY : STORE;
        engine.set({
          cam: { x: target[0], z: target[1], dist: 16, yaw: 0.3, pitch: 0.32 },
          probe: { x: target[0], z: target[1], r: 58, on: 1, fill: 1 },
          tone: [0.06, 0.27, 0.98],
          arc: 0,
          plan: target === EMPTY ? 1 : 0,
        });
        syncZoom();
      } else if (next === "busy") {
        if (!successLocked) {
          engine.zoomBy(0.95);
          syncZoom();
        }
      } else if (previous === "busy" && !successLocked) {
        applyScene();
      }
    },
    resetView() {
      if (disposed || successLocked) return;
      applyScene();
    },
    zoomIn() {
      zoomBy(0.84);
    },
    zoomOut() {
      zoomBy(1.19);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("keydown", onKeyDown);
      engine.stop();
    },
  };

  return api;
}
