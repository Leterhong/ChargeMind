"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Gauge,
  MapPinned,
  MousePointer2,
  Radar,
  RotateCcw,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import type {
  AuthPhase,
  AuthVariant,
  CurrentFieldController,
  FocusField,
  HeroMode,
  SixDimScores,
} from "./current-field-engine";

interface CurrentHeroProps {
  variant?: AuthVariant;
  focusField?: FocusField;
  phase?: AuthPhase;
}

const MODES: ReadonlyArray<{
  id: HeroMode;
  label: string;
  description: string;
  icon: LucideIcon;
}> = [
  {
    id: "demand",
    label: "供需底图",
    description: "移动指针扫描柱群，高亮柱随需求热度亮起；点击落点后镜头自动对焦。",
    icon: MapPinned,
  },
  {
    id: "coverage",
    label: "覆盖半径",
    description: "拉远看整座电场：服务半径随指针移动，圈内点亮、圈外降温；滚轮或按钮继续缩放。",
    icon: Radar,
  },
  {
    id: "evidence",
    label: "六维评审",
    description: "从需求、覆盖、竞争、可达、商业、可行六项给候选点打分。点击任意柱群，候选点、证据弧线与示意分数一起重算。",
    icon: Gauge,
  },
];

const SCORE_DIMS: ReadonlyArray<{ key: keyof SixDimScores; label: string }> = [
  { key: "demand", label: "需求" },
  { key: "coverage", label: "覆盖" },
  { key: "competition", label: "竞争" },
  { key: "accessibility", label: "可达" },
  { key: "commercial", label: "商业" },
  { key: "feasibility", label: "可行" },
];

const LEGEND: ReadonlyArray<{ tone: string; label: string }> = [
  { tone: "demand", label: "需求柱群" },
  { tone: "station", label: "生态绿柱" },
  { tone: "candidate", label: "候选落点" },
  { tone: "gap", label: "能量微尘" },
];

type SceneStatus = "loading" | "ready" | "fallback";

export function CurrentHero({ variant = "login", focusField = null, phase = "idle" }: CurrentHeroProps = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef<CurrentFieldController | null>(null);
  const modeRef = useRef<HeroMode>("demand");
  const variantRef = useRef<AuthVariant>(variant);
  const focusRef = useRef<FocusField>(focusField);
  const phaseRef = useRef<AuthPhase>(phase);
  const [mode, setMode] = useState<HeroMode>("demand");
  const [status, setStatus] = useState<SceneStatus>("loading");
  const [siteCount, setSiteCount] = useState(1);
  const [signalCount, setSignalCount] = useState(0);
  const [scores, setScores] = useState<SixDimScores | null>(null);
  const [zoomPercent, setZoomPercent] = useState(100);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let instance: CurrentFieldController | null = null;
    (async () => {
      try {
        const { createCurrentField } = await import("./current-field-engine");
        if (cancelled) return;
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        instance = createCurrentField(canvas, {
          mode: modeRef.current,
          variant: variantRef.current,
          focusField: focusRef.current,
          phase: phaseRef.current,
          reducedMotion,
          onReady: () => {
            if (!cancelled) setStatus("ready");
          },
          onMarker: (count) => {
            if (!cancelled) setSiteCount(count + 1);
          },
          onSignal: (count) => {
            if (!cancelled) setSignalCount(count);
          },
          onScores: (next) => {
            if (!cancelled) setScores(next);
          },
          onZoom: (percent) => {
            if (!cancelled) setZoomPercent(percent);
          },
        });
        if (cancelled) {
          instance.dispose();
          return;
        }
        controllerRef.current = instance;
      } catch (error) {
        if (!cancelled) {
          console.warn("ChargeMind reef scene could not start", error);
          setStatus("fallback");
        }
      }
    })();
    return () => {
      cancelled = true;
      controllerRef.current = null;
      instance?.dispose();
    };
  }, []);

  useEffect(() => {
    variantRef.current = variant;
    controllerRef.current?.setVariant(variant);
  }, [variant]);

  useEffect(() => {
    focusRef.current = focusField;
    controllerRef.current?.focusField(focusField);
  }, [focusField]);

  useEffect(() => {
    phaseRef.current = phase;
    controllerRef.current?.setPhase(phase);
  }, [phase]);

  const current = MODES.find((item) => item.id === mode) ?? MODES[0]!;
  const fallback = status === "fallback";

  function chooseMode(next: HeroMode) {
    modeRef.current = next;
    setMode(next);
    controllerRef.current?.setMode(next);
  }

  return (
    <div
      className="cm-auth-hero"
      data-scene-mode={mode}
      data-scene-status={status}
      data-auth-variant={variant}
      data-auth-phase={phase}
    >
      <div className="cm-auth-scene">
        <canvas
          ref={canvasRef}
          className="cm-auth-canvas"
          role="application"
          tabIndex={fallback ? -1 : 0}
          aria-label={`ChargeMind 能量电场互动模型，当前为「${current.label}」。移动指针扫描柱群，左右拖动旋转电场，点击柱群更新候选落点与示意评分；滚轮、加减键或控制台按钮缩放，Home 重置视角。演示数据为示意。`}
        />
      </div>
      <div className="cm-auth-wash" aria-hidden="true" />

      <div className="cm-auth-hero-content">
        <header className="cm-auth-brand">
          <Link href="/login" className="cm-brand-link" aria-label="电策登录页">
            <span className="cm-brand-mark">
              <img src="/mascot.svg" alt="" width={38} height={38} />
            </span>
            <span className="cm-brand-copy">
              <span className="cm-brand-name">电策</span>
              <span className="cm-brand-latin">CHARGE MIND</span>
            </span>
          </Link>
          <span className="cm-brand-context">城市充电投资决策平台</span>
        </header>

        <div className="cm-hero-copy">
          <h1 className="cm-auth-title">
            <span>每一个落点，</span>
            <span>
              都有<span className="cm-title-accent">依据</span>。
            </span>
          </h1>
          <p className="cm-auth-lede">一片会回应你的能量电场——登录，继续你的充电投资研判。</p>
        </div>

        <div className="cm-hero-controls">
          <div className="cm-field-legend" aria-hidden="true">
            <span className="cm-legend-place">能量电场 · 示意</span>
            {LEGEND.map((item) => (
              <span key={item.tone} className="cm-legend-item">
                <i data-tone={item.tone} />
                {item.label}
              </span>
            ))}
          </div>

          <section className="cm-hero-console" aria-label="ChargeMind 能量电场互动演示">
            <div className="cm-console-top">
              <div className="cm-console-modes" role="group" aria-label="切换演示场景">
                {MODES.map((item) => {
                  const Icon = item.icon;
                  const active = mode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="cm-console-mode"
                      aria-pressed={active}
                      disabled={fallback}
                      onClick={() => chooseMode(item.id)}
                    >
                      <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
              <div className="cm-console-tools" role="group" aria-label="缩放和视角">
                <button
                  type="button"
                  className="cm-console-reset"
                  aria-label="缩小能量电场"
                  title="缩小（-）"
                  disabled={fallback}
                  onClick={() => controllerRef.current?.zoomOut()}
                >
                  <ZoomOut size={16} strokeWidth={1.8} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="cm-console-reset"
                  aria-label="重置 3D 视角"
                  title="重置视角（Home）"
                  disabled={fallback}
                  onClick={() => controllerRef.current?.resetView()}
                >
                  <RotateCcw size={16} strokeWidth={1.8} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="cm-console-reset"
                  aria-label="放大能量电场"
                  title="放大（+）"
                  disabled={fallback}
                  onClick={() => controllerRef.current?.zoomIn()}
                >
                  <ZoomIn size={16} strokeWidth={1.8} aria-hidden="true" />
                </button>
              </div>
            </div>
            <p className="cm-console-desc" aria-live="polite">
              {fallback ? "当前设备未启用 WebGL，账号登录不受影响。" : current.description}
            </p>

            {mode === "evidence" && !fallback && (
              <div className="cm-score-row" aria-label="六维评分示意">
                <span className="cm-score-note">六维评分 · 示意</span>
                {SCORE_DIMS.map((dim) => (
                  <span key={dim.key} className="cm-score-chip" data-dim={dim.key}>
                    <span>{dim.label}</span>
                    <strong key={scores ? scores[dim.key] : "empty"}>{scores ? scores[dim.key] : "—"}</strong>
                  </span>
                ))}
              </div>
            )}

            <div className="cm-console-meta">
              <span className="cm-console-live">
                <span className="cm-live-dot" aria-hidden="true" />
                能量电场 · 示意数据
                <em className="cm-zoom-readout" aria-label={`当前缩放 ${zoomPercent}%`}>
                  缩放 {zoomPercent}%
                </em>
              </span>
              <span
                className="cm-console-marker"
                aria-label={`探测到 ${signalCount} 个信号点，当前候选点 ${siteCount} 个`}
              >
                <span>
                  探测 <strong>{signalCount > 0 ? String(signalCount).padStart(2, "0") : "—"}</strong>
                </span>
                <span className="cm-meta-slash" aria-hidden="true">
                  /
                </span>
                <span>
                  候选 <strong>{String(siteCount).padStart(2, "0")}</strong>
                </span>
              </span>
            </div>
          </section>

          <p className="cm-hero-hint">
            <MousePointer2 size={14} strokeWidth={1.8} aria-hidden="true" />
            {fallback
              ? "无需 3D 也可登录并继续使用全部功能"
              : status === "ready"
                ? "移动指针 · 拖动旋转 · 点击落点 · 滚轮/按钮缩放"
                : "正在载入能量电场…"}
          </p>
        </div>
      </div>
    </div>
  );
}
