import * as THREE from "three";

/**
 * ChargeMind 原创「电场 / CHARGE REEF」交互场景。
 *
 * 它不是城市楼群的复刻：用 1,141 根六边形压电柱组成一座悬浮的能量礁盘，
 * 高度表示需求热度，扫描区内的柱子变成品牌钴蓝，候选落点是琥珀色。
 * 使用 Three.js 程序化建模、真实阴影与光照、实例化渲染，不加载外部模型或贴图。
 */

export interface ChargeReefApi {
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
  stop: () => void;
}

export interface CameraState {
  x: number;
  z: number;
  dist: number;
  yaw: number;
  pitch: number;
}

export interface ProbeState {
  x: number;
  z: number;
  r: number;
  on: number;
  fill: number;
}

interface ReefCell {
  q: number;
  r: number;
  x: number;
  z: number;
  baseHeight: number;
  baseColor: THREE.Color;
  isPark: boolean;
  isStore: boolean;
  isEmpty: boolean;
  isClaimGoal: boolean;
  delay: number;
  currentHeight: number;
}

const HEX_R = 2.04;
const SQRT3 = Math.sqrt(3);
const RING = 19;
const AMBER = new THREE.Color("#ff8a24");
const AMBER_SOFT = new THREE.Color("#ffac4d");
// Material colours are per-instance albedos under a strong studio light; scale them
// so lit tops stay saturated instead of washing out toward pastel.
const AMBER_MAT = AMBER.clone().multiplyScalar(0.45);
const ICE = new THREE.Color("#f7faff");
const ICE_BLUE = new THREE.Color("#d7e5fa");
const ICE_DEEP = new THREE.Color("#b9d0ef");
const PARK_A = new THREE.Color("#71d2b8");
const PARK_B = new THREE.Color("#4ebca4");
const WHITE = new THREE.Color("#ffffff");

// World-space anchors. STORE is the downtown demand anchor; CLAIM a first candidate;
// EMPTY a still-empty lot that rises in the registration scene.
export const SPOTS = {
  store: [0, 0] as [number, number],
  claim: [36.72, -28.27] as [number, number],
  empty: [-42.84, 31.8] as [number, number],
};

const STORE = SPOTS.store;
const CLAIM = SPOTS.claim;
const EMPTY = SPOTS.empty;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}
function smoothstep(a: number, b: number, value: number) {
  const t = clamp((value - a) / Math.max(1e-6, b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
function hash2(a: number, b: number) {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

const HILLS: Array<{ x: number; z: number; sx: number; sz: number; h: number }> = [
  { x: 0, z: 0, sx: 24, sz: 22, h: 12.4 },
  { x: 36.72, z: -28.27, sx: 20, sz: 19, h: 9.6 },
  { x: -42.84, z: 31.8, sx: 21, sz: 19, h: 8.3 },
  { x: -28, z: -31, sx: 17, sz: 21, h: 7.8 },
  { x: 31, z: 29, sx: 18, sz: 17, h: 6.7 },
  { x: 7, z: -45, sx: 16, sz: 15, h: 5.0 },
  { x: -9, z: 44, sx: 18, sz: 15, h: 4.7 },
  { x: 52, z: 8, sx: 14, sz: 18, h: 4.4 },
  { x: -45, z: -10, sx: 18, sz: 15, h: 4.4 },
  { x: 14, z: 36, sx: 15, sz: 14, h: 4.0 },
];

/** Smooth demand surface used for every column and as the contour the scan ring rides on. */
function fieldHeight(x: number, z: number, edge = 0) {
  let h = 0.55;
  for (const hill of HILLS) {
    const dx = (x - hill.x) / hill.sx;
    const dz = (z - hill.z) / hill.sz;
    h += hill.h * Math.exp(-(dx * dx + dz * dz));
  }
  h += Math.sin(x * 0.23 + z * 0.17) * 0.52 + Math.sin(z * 0.27 - x * 0.13) * 0.34 + Math.sin(x * 0.39 - z * 0.11) * 0.18;
  const taper = 1 - smoothstep(0.72, 1.0, edge);
  h = 0.55 + (h - 0.55) * (0.16 + 0.84 * taper);
  return clamp(h, 0.5, 17);
}

function nearestCellIndex(cells: ReefCell[], x: number, z: number) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < cells.length; i += 1) {
    const dx = cells[i]!.x - x;
    const dz = cells[i]!.z - z;
    const d = dx * dx + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function createCells(): ReefCell[] {
  const cells: ReefCell[] = [];
  for (let q = -RING; q <= RING; q += 1) {
    const rMin = Math.max(-RING, -q - RING);
    const rMax = Math.min(RING, -q + RING);
    for (let r = rMin; r <= rMax; r += 1) {
      const x = HEX_R * 1.5 * q;
      const z = SQRT3 * HEX_R * (r + q / 2);
      const edge = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) / RING;
      let h = fieldHeight(x, z, edge);
      const jitter = hash2(q + 3, r - 5);
      const grove =
        Math.sin(x * 0.17 + z * 0.12) * 0.55 +
        Math.cos(z * 0.16 - x * 0.09) * 0.5 +
        Math.sin(x * 0.07 + z * 0.21 + hash2(q - 9, r + 2) * 1.1) * 0.48;
      const isPark = h < 5.6 && edge > 0.28 && grove > 0.38 && hash2(q + 11, r + 4) > 0.09;
      if (isPark) h = 0.42 + jitter * 0.08;

      const baseColor = new THREE.Color();
      if (isPark) {
        baseColor.copy(PARK_A).lerp(PARK_B, jitter * 0.65).multiplyScalar(0.55);
      } else {
        baseColor.copy(ICE).lerp(ICE_BLUE, 0.25 + jitter * 0.4);
        baseColor.lerp(ICE_DEEP, clamp(h / 17, 0, 1) * 0.3);
      }
      cells.push({
        q,
        r,
        x,
        z,
        baseHeight: h,
        baseColor,
        isPark,
        isStore: false,
        isEmpty: false,
        isClaimGoal: false,
        delay: clamp(edge * 0.65 + jitter * 0.35, 0, 1) * 0.55 + (1 - clamp(h / 12, 0, 1)) * 0.1,
        currentHeight: h,
      });
    }
  }

  const storeIndex = nearestCellIndex(cells, STORE[0], STORE[1]);
  const claimIndex = nearestCellIndex(cells, CLAIM[0], CLAIM[1]);
  const emptyIndex = nearestCellIndex(cells, EMPTY[0], EMPTY[1]);

  const store = cells[storeIndex]!;
  store.isStore = true;
  store.isPark = false;
  store.baseHeight = Math.max(store.baseHeight, 5.2);
  store.baseColor.copy(AMBER_SOFT).multiplyScalar(0.55);

  const claim = cells[claimIndex]!;
  claim.isClaimGoal = true;
  claim.isPark = false;
  claim.baseHeight = Math.max(claim.baseHeight, 7.2);

  const empty = cells[emptyIndex]!;
  empty.isEmpty = true;
  empty.isPark = false;
  empty.baseHeight = 0.7;
  empty.baseColor.copy(ICE).lerp(ICE_BLUE, 0.55);

  return cells;
}

export function startCity(canvas: HTMLCanvasElement, options: { still?: boolean; onFrame?: (api: ChargeReefApi) => void } = {}): ChargeReefApi {
  const still = Boolean(options.still);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(2, Math.max(1.35, (window.devicePixelRatio || 1) * 1.25)));

  const scene = new THREE.Scene();
  const paper = new THREE.Color("#edf2f8");
  scene.fog = new THREE.Fog(paper, 250, 520);

  const camera = new THREE.PerspectiveCamera(33.4, 1, 0.1, 1000);
  let width = 1;
  let height = 1;

  const hemi = new THREE.HemisphereLight("#ffffff", "#93adcf", 0.95);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight("#fff4e5", 2.15);
  sun.position.set(-82, 155, 102);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -92;
  sun.shadow.camera.right = 92;
  sun.shadow.camera.top = 92;
  sun.shadow.camera.bottom = -92;
  sun.shadow.camera.near = 20;
  sun.shadow.camera.far = 430;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.06;
  scene.add(sun);
  scene.add(sun.target);

  const rim = new THREE.DirectionalLight("#8ec2ff", 0.78);
  rim.position.set(96, 70, -104);
  scene.add(rim);

  // A large hexagonal porcelain plinth made from the same unit geometry as the cells.
  const pedestalGeo = new THREE.CylinderGeometry(1, 1, 1, 6);
  const pedestalMat = new THREE.MeshStandardMaterial({ color: "#dce8f8", roughness: 0.9, metalness: 0.0 });
  const pedestal = new THREE.Mesh(pedestalGeo, pedestalMat);
  pedestal.rotation.y = Math.PI / 6;
  pedestal.scale.set(83, 1.7, 83);
  pedestal.position.y = -1.05;
  pedestal.receiveShadow = true;
  scene.add(pedestal);

  const lipMat = new THREE.MeshStandardMaterial({ color: "#c4d7ef", roughness: 0.82, metalness: 0.0 });
  const lip = new THREE.Mesh(pedestalGeo, lipMat);
  lip.rotation.y = Math.PI / 6;
  lip.scale.set(84.2, 0.62, 84.2);
  lip.position.y = -1.82;
  lip.receiveShadow = true;
  scene.add(lip);

  // Pillar geometry: one hex prism, unit radius/height, base at y=0.
  const pillarGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, false);
  pillarGeo.translate(0, 0.5, 0);
  const positionAttr = pillarGeo.getAttribute("position") as THREE.BufferAttribute;
  const shade = new Float32Array(positionAttr.count * 3);
  for (let i = 0; i < positionAttr.count; i += 1) {
    const t = clamp(positionAttr.getY(i), 0, 1);
    shade[i * 3] = 0.72 + 0.28 * t;
    shade[i * 3 + 1] = 0.82 + 0.18 * t;
    shade[i * 3 + 2] = 0.96 + 0.04 * t;
  }
  pillarGeo.setAttribute("color", new THREE.BufferAttribute(shade, 3));

  const pillarMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.6,
    metalness: 0.0,
    vertexColors: true,
  });

  const cells = createCells();
  const pillars = new THREE.InstancedMesh(pillarGeo, pillarMat, cells.length);
  pillars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pillars.castShadow = true;
  pillars.receiveShadow = true;
  pillars.frustumCulled = false;
  scene.add(pillars);

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();

  // A fixed full-island orbit. All user-facing zoom is removed; the framing is
  // derived from the viewport aspect so the entire reef stays fully visible.
  let goalCam: CameraState = { x: 0, z: 0, dist: 240, yaw: 0.55, pitch: 0.78 };
  const cam: CameraState = { ...goalCam };
  let lookX = 0;
  let lookY = 0;
  let lookGoalX = 0;
  let lookGoalY = 0;

  const wantProbe: ProbeState = { x: 0, z: 0, r: 10.5, on: 0, fill: 0 };
  const probe: ProbeState = { ...wantProbe };
  let toneGoal: [number, number, number] = [0.06, 0.27, 0.98];
  const tone: [number, number, number] = [...toneGoal] as [number, number, number];
  let arcGoal = 0;
  let arc = 0;
  let planGoal = 0;
  let plan = 0;

  let claimCell = nearestCellIndex(cells, CLAIM[0], CLAIM[1]);

  let waveT = 99;
  let waveX = 0;
  let waveZ = 0;
  let elapsed = 0;
  let last = 0;
  let raf = 0;
  let dead = false;

  // --- scan boundary dots that ride on the demand surface -------------------------------
  const PROBE_DOTS = 84;
  const probePositions = new Float32Array(PROBE_DOTS * 3);
  const probeGeo = new THREE.BufferGeometry();
  probeGeo.setAttribute("position", new THREE.BufferAttribute(probePositions, 3));
  const probeMat = new THREE.PointsMaterial({
    color: "#285bff",
    size: 1.55,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.94,
    depthWrite: false,
  });
  const probeRing = new THREE.Points(probeGeo, probeMat);
  probeRing.frustumCulled = false;
  scene.add(probeRing);

  // --- evidence arc + endpoint halos ----------------------------------------------------
  const ARC_DOTS = 72;
  const arcPositions = new Float32Array(ARC_DOTS * 3);
  const arcGeo = new THREE.BufferGeometry();
  arcGeo.setAttribute("position", new THREE.BufferAttribute(arcPositions, 3));
  const arcMat = new THREE.PointsMaterial({
    color: "#ff9d48",
    size: 1.35,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const arcPoints = new THREE.Points(arcGeo, arcMat);
  arcPoints.frustumCulled = false;
  scene.add(arcPoints);

  const haloGeo = new THREE.RingGeometry(1, 1.26, 48);
  haloGeo.rotateX(-Math.PI / 2);
  const claimHaloMat = new THREE.MeshBasicMaterial({ color: "#ff9f43", transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const anchorHaloMat = new THREE.MeshBasicMaterial({ color: "#ffbd6b", transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const claimHalo = new THREE.Mesh(haloGeo, claimHaloMat);
  const anchorHalo = new THREE.Mesh(haloGeo, anchorHaloMat);
  claimHalo.frustumCulled = false;
  anchorHalo.frustumCulled = false;
  scene.add(claimHalo, anchorHalo);

  // --- quiet idle motes of current -----------------------------------------------------
  const moteCount = 130;
  const motePositions = new Float32Array(moteCount * 3);
  const moteColors = new Float32Array(moteCount * 3);
  const cobalt = new THREE.Color("#3e63ff");
  const mint = new THREE.Color("#58c7b0");
  const gold = new THREE.Color("#ffb15a");
  for (let i = 0; i < moteCount; i += 1) {
    const r = 16 + hash2(i * 1.7, 2.3) * 66;
    const a = hash2(i, 5.1) * Math.PI * 2;
    motePositions[i * 3] = Math.cos(a) * r;
    motePositions[i * 3 + 1] = 3 + hash2(i, 9.2) * 30;
    motePositions[i * 3 + 2] = Math.sin(a) * r;
    const c = hash2(i, 4.4);
    const source = c > 0.84 ? gold : c > 0.45 ? mint : cobalt;
    moteColors[i * 3] = source.r;
    moteColors[i * 3 + 1] = source.g;
    moteColors[i * 3 + 2] = source.b;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute("position", new THREE.BufferAttribute(motePositions, 3));
  moteGeo.setAttribute("color", new THREE.BufferAttribute(moteColors, 3));
  const moteMat = new THREE.PointsMaterial({
    size: 0.7,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  motes.frustumCulled = false;
  scene.add(motes);

  function resize() {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    renderer.setSize(Math.round(width), Math.round(height), false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  function fitDistance() {
    const tanHalfFov = Math.tan((33.4 * Math.PI) / 360);
    // Keep ~10% breathing room around the 120 × 138 world-unit island on narrow screens.
    return Math.max(240, 132 / (2 * tanHalfFov * Math.max(0.25, width / height)));
  }

  function heightForWorld(x: number, z: number) {
    const q = Math.round(x / (HEX_R * 1.5));
    const r = Math.round(z / (SQRT3 * HEX_R) - q / 2);
    const edge = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) / RING;
    return fieldHeight(x, z, edge);
  }

  function placeHalo(halo: THREE.Mesh, mat: THREE.MeshBasicMaterial, cx: number, cz: number, top: number, radius: number, visible: number) {
    halo.position.set(cx, top + 0.18, cz);
    halo.scale.setScalar(radius);
    mat.opacity = visible;
    halo.visible = visible > 0.015;
  }

  function updateGeometryAndColour() {
    const highlight = tmpColor.setRGB(tone[0], tone[1], tone[2], THREE.SRGBColorSpace).clone();
    highlight.multiplyScalar(0.32);
    const wavesOn = waveT < 1.9;
    const waveRadius = waveT * 58;
    const waveAmp = wavesOn ? Math.max(0, 1 - waveT / 1.85) : 0;
    const growTime = still ? 10 : elapsed;

    for (let i = 0; i < cells.length; i += 1) {
      const cell = cells[i]!;
      const dx = cell.x - probe.x;
      const dz = cell.z - probe.z;
      const dist = Math.hypot(dx, dz);
      const waveDist = Math.hypot(cell.x - waveX, cell.z - waveZ);
      const inside = probe.on * probe.fill * (1 - smoothstep(probe.r - 1.15, probe.r + 0.3, dist));
      const wave =
        wavesOn && !still
          ? waveAmp * Math.exp(-Math.pow((waveDist - waveRadius) / 4.2, 2)) * 2.4
          : 0;

      const grow = still ? 1 : smoothstep(0, 1, clamp((growTime - cell.delay) / 1.15, 0, 1));
      let h = cell.baseHeight;
      if (cell.isEmpty) h += plan * 10.6;
      h += inside * 1.15 + wave + (cell === cells[claimCell] ? arc * 1.1 : 0);
      h = Math.max(0.01, h * grow);
      cell.currentHeight = h;

      tmpColor.copy(cell.baseColor);
      if (!cell.isStore) tmpColor.lerp(highlight, inside * 0.93);
      if (cell === cells[claimCell] && arc > 0.015) tmpColor.lerp(AMBER_MAT, arc * 0.96);
      if (cell.isEmpty && plan > 0.015) tmpColor.lerp(AMBER_MAT, clamp(plan * 1.15, 0, 1) * 0.96);
      if (cell.isPark && inside < 0.1) tmpColor.lerp(WHITE, 0.05);
      if (wave > 0.05) tmpColor.lerp(WHITE, clamp(wave * 0.045, 0, 0.1));

      dummy.position.set(cell.x, 0, cell.z);
      dummy.scale.set(HEX_R * 0.987, h, HEX_R * 0.987);
      dummy.updateMatrix();
      pillars.setMatrixAt(i, dummy.matrix);
      pillars.setColorAt(i, tmpColor);
    }
    pillars.instanceMatrix.needsUpdate = true;
    if (pillars.instanceColor) pillars.instanceColor.needsUpdate = true;
  }

  function updateProbeRing() {
    const attr = probeGeo.getAttribute("position") as THREE.BufferAttribute;
    const visible = probe.on * probe.fill > 0.015;
    probeRing.visible = visible;
    if (!visible) return;
    const r = Math.max(1.5, probe.r);
    for (let i = 0; i < PROBE_DOTS; i += 1) {
      const angle = (i / PROBE_DOTS) * Math.PI * 2;
      const x = probe.x + Math.cos(angle) * r;
      const z = probe.z + Math.sin(angle) * r;
      const y = heightForWorld(x, z) + 0.38;
      attr.setXYZ(i, x, y, z);
    }
    attr.needsUpdate = true;
    probeMat.opacity = clamp(probe.on * probe.fill * 0.9, 0, 0.9);
    probeMat.color.copy(tmpColor.setRGB(tone[0], tone[1], tone[2], THREE.SRGBColorSpace)).lerp(WHITE, 0.06);
  }

  function updateArc() {
    arcPoints.visible = arc > 0.015;
    arcMat.opacity = clamp(arc * 0.95, 0, 0.95);
    const showHalos = arc > 0.015;
    const ci = claimCell;
    const si = nearestCellIndex(cells, STORE[0], STORE[1]);
    const cc = cells[ci]!;
    const sc = cells[si]!;
    const topC = cc.currentHeight + 1.15;
    const topS = sc.currentHeight + 1.15;
    if (showHalos) {
      placeHalo(claimHalo, claimHaloMat, cc.x, cc.z, topC, 3.05, arc * 0.95);
      placeHalo(anchorHalo, anchorHaloMat, sc.x, sc.z, topS, 2.45, arc * 0.72);
    } else {
      claimHalo.visible = false;
      anchorHalo.visible = false;
    }
    if (!showHalos) return;
    const attr = arcGeo.getAttribute("position") as THREE.BufferAttribute;
    const span = Math.hypot(cc.x - sc.x, cc.z - sc.z);
    const lift = Math.max(18, Math.min(43, span * 0.56 + 10));
    const mx = cc.x + (sc.x - cc.x) * 0.5;
    const mz = cc.z + (sc.z - cc.z) * 0.5;
    const my = (topC + topS) * 0.5 + lift;
    const startX = cc.x;
    const startZ = cc.z;
    const endX = sc.x;
    const endZ = sc.z;
    const startY = topC;
    const endY = topS;
    for (let i = 0; i < ARC_DOTS; i += 1) {
      const t = i / (ARC_DOTS - 1);
      const inv = 1 - t;
      const x = inv * inv * startX + 2 * inv * t * mx + t * t * endX;
      const y = inv * inv * startY + 2 * inv * t * my + t * t * endY;
      const z = inv * inv * startZ + 2 * inv * t * mz + t * t * endZ;
      attr.setXYZ(i, x, y, z);
    }
    attr.needsUpdate = true;
  }

  const stateHolder: { api?: ChargeReefApi } = {};

  function render(dt: number) {
    if (dead) return;
    if (!still) {
      elapsed += dt;
      waveT += dt;
    }
    const a = still ? 1 : 1 - Math.exp(-dt * 2.35);
    const b = still ? 1 : 1 - Math.exp(-dt * 7.5);
    for (const key of ["x", "z", "yaw", "pitch"] as const) {
      cam[key] += (goalCam[key] - cam[key]) * a;
    }
    const framedDistance = goalCam.dist >= 100 ? Math.max(goalCam.dist, fitDistance()) : goalCam.dist;
    cam.dist += (framedDistance - cam.dist) * a;
    for (const key of ["x", "z", "r", "on", "fill"] as const) {
      probe[key] += (wantProbe[key] - probe[key]) * b;
    }
    for (let i = 0; i < 3; i += 1) tone[i] = (tone[i] ?? 0) + ((toneGoal[i] ?? 0) - (tone[i] ?? 0)) * b;
    arc += (arcGoal - arc) * (still ? 1 : 1 - Math.exp(-dt * 2.1));
    plan += (planGoal - plan) * (still ? 1 : 1 - Math.exp(-dt * 3.0));
    lookX += (lookGoalX - lookX) * b;
    lookY += (lookGoalY - lookY) * b;

    const yaw = cam.yaw + lookX * 0.075 + (still ? 0 : Math.sin(elapsed * 0.18) * 0.012);
    const pitch = clamp(cam.pitch - lookY * 0.04, 0.12, 1.35);
    const cp = Math.cos(pitch);
    camera.position.set(
      cam.x + Math.sin(yaw) * cp * cam.dist,
      Math.sin(pitch) * cam.dist + 1.4,
      cam.z + Math.cos(yaw) * cp * cam.dist,
    );
    camera.lookAt(cam.x, 1.6, cam.z);
    camera.updateMatrixWorld();

    updateGeometryAndColour();
    updateProbeRing();
    updateArc();
    if (!still) {
      motes.rotation.y = elapsed * 0.018;
      motes.position.y = Math.sin(elapsed * 0.3) * 0.5;
    }
    renderer.render(scene, camera);
    if (stateHolder.api) options.onFrame?.(stateHolder.api);
  }

  const api: ChargeReefApi = {
    set(state) {
      if (dead) return;
      if (state.cam) Object.assign(goalCam, state.cam);
      if (state.probe) Object.assign(wantProbe, state.probe);
      if (state.tone) toneGoal = [state.tone[0] ?? 0.06, state.tone[1] ?? 0.27, state.tone[2] ?? 0.98];
      if (typeof state.arc === "number") arcGoal = state.arc;
      if (typeof state.plan === "number") planGoal = state.plan;
      if (still) render(0);
    },
    setClaim(x, z) {
      if (dead) return;
      claimCell = nearestCellIndex(cells, x, z);
      if (still) render(0);
    },
    look(x, y) {
      lookGoalX = clamp(x, -1, 1);
      lookGoalY = clamp(y, -1, 1);
      if (still) render(0);
    },
    turn(delta) {
      goalCam.yaw -= delta;
      if (still) render(0);
    },
    ripple(x, z) {
      if (dead || still) return;
      waveX = x;
      waveZ = z;
      waveT = 0;
    },
    pick(px, py) {
      if (dead) return null;
      const v = new THREE.Vector3();
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < cells.length; i += 1) {
        const c = cells[i]!;
        v.set(c.x, Math.max(0.2, c.currentHeight) + 0.05, c.z).project(camera);
        if (v.z < -1 || v.z > 1) continue;
        const sx = (v.x * 0.5 + 0.5) * width;
        const sy = (-v.y * 0.5 + 0.5) * height;
        const d = (sx - px) * (sx - px) + (sy - py) * (sy - py);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      const maxPx = clamp(70 * (110 / Math.max(30, cam.dist)), 34, 120);
      if (best >= 0 && bestD <= maxPx * maxPx) {
        const c = cells[best]!;
        return [c.x, c.z];
      }
      const ndc = new THREE.Vector2((px / width) * 2 - 1, -(py / height) * 2 + 1);
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(ndc, camera);
      const ray = raycaster.ray;
      if (Math.abs(ray.direction.y) < 1e-5) return null;
      const t = (0.8 - ray.origin.y) / ray.direction.y;
      if (t <= 0) return null;
      const x = ray.origin.x + ray.direction.x * t;
      const z = ray.origin.z + ray.direction.z * t;
      return Math.hypot(x, z) <= 78 ? [x, z] : null;
    },
    inside() {
      if (probe.on * probe.fill < 0.25) return 0;
      let count = 0;
      for (const c of cells) {
        if (Math.hypot(c.x - probe.x, c.z - probe.z) <= probe.r) count += 1;
      }
      return count;
    },
    stop() {
      if (dead) return;
      dead = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
    },
  };
  stateHolder.api = api;

  function onResize() {
    resize();
    if (still) render(0);
  }

  // First pose is fully visible before the intro animation starts.
  resize();
  renderer.compile(scene, camera);
  window.addEventListener("resize", onResize);
  if (still) {
    elapsed = 10;
    for (const key of ["x", "z", "dist", "yaw", "pitch"] as const) cam[key] = goalCam[key];
    Object.assign(probe, wantProbe);
    tone[0] = toneGoal[0]; tone[1] = toneGoal[1]; tone[2] = toneGoal[2];
    arc = arcGoal; plan = planGoal;
    render(0);
  } else {
    const loop = (t: number) => {
      if (dead) return;
      const dt = last ? Math.min(0.05, Math.max(0.001, (t - last) / 1000)) : 0;
      last = t;
      render(dt);
      raf = requestAnimationFrame(loop);
    };
    render(0);
    raf = requestAnimationFrame(loop);
  }

  return api;
}
