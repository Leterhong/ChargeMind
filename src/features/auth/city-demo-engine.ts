// @ts-nocheck
// Adapted from the WebGL city model supplied by the user (webgl-city-demo-main/city.js).
// The rendering, layout and shadow technique are preserved; zoom API, editable claim anchor and page palette are ChargeMind additions.
// 可交互 3D 城市：WebGL2 直接绘制，不依赖第三方库。1 个单位约等于 10 米，城市是示意，不对应真实街区。
// 用普通脚本加载（不是 ES 模块），这样双击 index.html 就能打开。对外只有 City.startCity 和 City.SPOTS。
const PITCH = 12, HALF = 11, STREET = 2.6, SPAN = (HALF * 2 + 1) * PITCH;
export const SPOTS = { store: [2.6, 3.7], claim: [85, -69], empty: [-45, 27.2] };
const RADIUS = 10;   // 100 米取证范围

/* ---------- 小型矩阵工具（列主序） ---------- */
const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const norm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function view(eye, at) {
  const z = norm(eye.map((v, i) => v - at[i])), x = norm(cross([0, 1, 0], z)), y = cross(z, x);
  return { m: new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]), x, y, z };
}
const ortho = (s, n, f) => new Float32Array([1 / s, 0, 0, 0, 0, 1 / s, 0, 0, 0, 0, -2 / (f - n), 0, 0, 0, -(f + n) / (f - n), 1]);

/* ---------- 城市布局：固定随机种子，每次打开都是同一座城 ---------- */
let seed = 20261213;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const river = z => -84 + 13 * Math.sin(z * .028);
const bump = (x, z, cx, cz, s) => Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (2 * s * s));
function layout() {
  const out = [], put = (x, z, w, d, h, kind) => out.push(x, z, w, d, h, rnd(), kind, Math.hypot(x - SPOTS.store[0], z - SPOTS.store[1]) * .013 + rnd() * .25);
  for (let i = -HALF; i <= HALF; i++) for (let j = -HALF; j <= HALF; j++) {
    const x = i * PITCH, z = j * PITCH, b = PITCH - STREET;
    if (Math.hypot(x, z) > 138 || Math.abs(x - river(z)) < 13) continue;
    const special = (i === 0 && j === 0) || (i === -4 && j === 2) || (i === 7 && j === -6), park = !special && rnd() < .07;
    put(x, z, b, b, .16, park ? 3 : 1);
    if (park) { for (let k = 0; k < 16; k++) put(x + (rnd() - .5) * 8, z + (rnd() - .5) * 8, .75, .75, .5 + rnd() * .8, 3); continue; }
    const split = (x0, z0, w, d, n) => {
      if (n > 0 && (w > 3.4 || d > 3.4)) { const k = .38 + rnd() * .24; if (w > d) { split(x0, z0, w * k, d, n - 1); split(x0 + w * k, z0, w * (1 - k), d, n - 1); } else { split(x0, z0, w, d * k, n - 1); split(x0, z0 + d * k, w, d * (1 - k), n - 1); } return; }
      const cx = x0 + w / 2, cz = z0 + d / 2;
      // 给案例门店和“查无此店”的空地留出位置
      for (const [sx, sz] of [SPOTS.store, SPOTS.empty]) if (Math.abs(cx - sx) < w / 2 + 1.5 && Math.abs(cz - sz) < d / 2 + 1.3) return;
      if (rnd() < .05) return;
      let h = 1.3 + rnd() * 2.6 + 15 * bump(cx, cz, 88, -66, 20) * rnd() + 9 * bump(cx, cz, 30, -62, 17) * rnd() + 8 * bump(cx, cz, -34, -34, 15) * rnd() ** 2;
      for (const [sx, sz] of Object.values(SPOTS)) { const dz = cz - sz; if (Math.abs(cx - sx) < 13 && dz > -2 && dz < 24) h = Math.min(h, .8 + rnd() * .9); }
      put(cx, cz, w - .34, d - .34, h, 0);
      if (h > 7) put(cx, cz, (w - .34) * .6, (d - .34) * .6, h + 1 + rnd() * 2, 0);
    };
    split(x - b / 2 + .35, z - b / 2 + .35, b - .7, b - .7, 3);
  }
  put(...SPOTS.store, 2.5, 2, 1.5, 2);
  put(SPOTS.store[0], SPOTS.store[1] + 1.15, 2.7, .5, .72, 2);
  put(...SPOTS.empty, 2.7, 2.2, 1.7, 4);   // 拟开的店，只在开店分析时升起
  return new Float32Array(out);
}
// 行人：前 WALK 个沿街直行，其余从两侧走向门店
const WALK = 3400, FLOW = 260, LEN = 250;
function crowd() {
  const a = [];
  for (let i = 0; i < WALK; i++) { const k = Math.floor(rnd() * HALF * 2) - HALF, near = rnd() < .45 ? Math.round((rnd() - .5) * 6) : k; a.push(rnd() < .5 ? 0 : 1, (near + .5) * PITCH + (rnd() - .5) * 1.9, rnd() * LEN, (rnd() < .5 ? -1 : 1) * (.7 + rnd() * 1.1)); }
  for (let i = 0; i < FLOW; i++) a.push(2, (rnd() - .5) * 1.7, rnd(), (rnd() < .5 ? -1 : 1) * (18 + rnd() * 34));
  return new Float32Array(a);
}

/* ---------- 着色器 ---------- */
const COMMON = `#version 300 es
precision highp float; precision highp sampler2DShadow;
uniform vec4 uProbe; uniform vec4 uProbe2; uniform vec3 uTone; uniform float uTime, uFill; uniform vec4 uWave; uniform vec3 uBg;
float rise(float d){ float k = clamp((uTime - .25 - d) / 1.15, 0., 1.); float q = k - 1.; return k <= 0. ? 0. : 1. + 2.2*q*q*q + 1.2*q*q; }
float wave(vec2 p){ float d = distance(p, uWave.xy), r = uWave.z * 62.; return uWave.w * exp(-pow((d - r) / 4.5, 2.)); }`;
const LIT = `
in vec4 vL; uniform sampler2DShadow uMap; out vec4 o;
float shade(){ vec3 p = vL.xyz * .5 + .5; if (any(lessThan(p, vec3(0.))) || any(greaterThan(p, vec3(1.)))) return 1.; p.z -= .0011; float s = 0., e = 1. / 2048.;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) s += texture(uMap, vec3(p.xy + vec2(i, j) * e * 1.2, p.z)); return s / 9.; }
float ring(float d, float r, float w){ return 1. - smoothstep(w * .5, w * .5 + .1, abs(d - r)); }
vec3 fog(vec3 c, vec2 p){ return mix(c, uBg, smoothstep(92., 136., length(p))); }`;
const BOX_V = COMMON + `
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec4 aBox; layout(location=3) in vec4 aMeta;
uniform mat4 uVP, uL; uniform float uPlan; out vec3 vP, vN; out vec4 vL; flat out vec3 vM; out float vW;
void main(){ float w = wave(aBox.xy), g = aMeta.z == 1. ? 1. : aMeta.z == 4. ? uPlan : max(.001, rise(aMeta.w)); float h = aMeta.x * g * (1. + (aMeta.z == 1. ? 0. : w * .55));
  vec3 p = vec3(aBox.x + aP.x * aBox.z, aP.y * h, aBox.y + aP.z * aBox.w); if (aMeta.z == 4. && uPlan < .02) p.y -= 1.; vP = p; vN = aN; vM = vec3(aMeta.x, aMeta.y, aMeta.z); vW = w; vL = uL * vec4(p, 1.); gl_Position = uVP * vec4(p, 1.); }`;
const BOX_F = COMMON + `in vec3 vP, vN; flat in vec3 vM; in float vW;` + LIT + `
float h1(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
void main(){ float sun = max(dot(vN, normalize(vec3(-.55, .86, .42))), 0.) * shade(); float up = step(.5, vN.y), side = 1. - up;
  vec3 base = vM.z == 1. ? vec3(.955, .963, .972) : vM.z == 3. ? mix(vec3(.80, .87, .80), vec3(.70, .81, .72), vM.y) : vec3(.972, .976, .982) - vM.y * .035;
  vec3 c = base * (vec3(.655, .71, .80) + vec3(.45, .39, .285) * sun);
  float along = abs(vN.x) > .5 ? vP.z : vP.x; vec2 cell = vec2(along * 1.15, vP.y * 1.75); vec2 f = fract(cell);
  float win = side * smoothstep(.2, .3, f.x) * (1. - smoothstep(.7, .8, f.x)) * smoothstep(.24, .34, f.y) * (1. - smoothstep(.68, .78, f.y)) * smoothstep(.45, .7, vP.y) * step(1.7, vM.x) * float(vM.z == 0.);
  c *= 1. - win * .045; c *= 1. - side * .16 * exp(-vP.y * 1.1);
  float d = distance(vP.xz, uProbe.xy), in1 = (1. - smoothstep(uProbe.z - .06, uProbe.z + .06, d)) * uFill;
  vec3 ink = mix(vec3(.03, .17, .68), vec3(.09, .30, 1.), clamp(sun * .75 + up * .25 + vP.y * .02, 0., 1.));
  if (vM.z == 1.) ink = vec3(.76, .855, 1.) * (.80 + .2 * sun); if (vM.z == 3.) ink = vec3(.42, .64, .96);
  float on = smoothstep(.55, .65, h1(floor(cell) + vM.y * 57.)); ink = mix(ink, vec3(1., .93, .74), win * on * .72);
  c = mix(c, ink, in1);
  if (vM.z == 2. || vM.z == 4.) { vec3 s = mix(vec3(.80, .27, .02), vec3(1., .50, .12), clamp(sun + up * .3, 0., 1.)); c = mix(s, vec3(1., .95, .82), side * step(vP.y, .95) * step(.18, vP.y) * step(.2, fract(along * 1.1)) * step(fract(along * 1.1), .8) * step(vN.z, 1.5) * step(.5, vN.z)); }
  c = mix(c, uTone, ring(d, uProbe.z, .16) * uProbe.w * .9); c = mix(c, uTone, clamp(vW, 0., 1.) * .62);
  o = vec4(fog(c, vP.xz), 1.); }`;
const GROUND_V = COMMON + `layout(location=0) in vec2 aQ; uniform mat4 uVP, uL; out vec3 vP; out vec4 vL; void main(){ vP = vec3(aQ.x * 260., 0., aQ.y * 260.); vL = uL * vec4(vP, 1.); gl_Position = uVP * vec4(vP, 1.); }`;
const GROUND_F = COMMON + `in vec3 vP;` + LIT + `uniform vec2 uEmpty; uniform float uHatch;
void main(){ vec2 p = vP.xz; float s = shade(); vec3 c = vec3(.865, .885, .915) * (.80 + .22 * s);
  float rv = abs(p.x - (-84. + 13. * sin(p.y * .028))); float w = 1. - smoothstep(7.6, 7.9, rv);
  float rip = sin(p.x * .31 + p.y * .53 + uTime * .5) + sin(p.x * -.47 + p.y * .29 - uTime * .37) + .6 * sin(p.x * 1.3 + p.y * .9 + uTime * .8); vec3 water = mix(vec3(.62, .755, .90), vec3(.72, .835, .945), smoothstep(-1.6, 2., rip)) * (.9 + .1 * s); c = mix(c, water, w);
  float d = distance(p, uProbe.xy), inside = 1. - smoothstep(uProbe.z - .05, uProbe.z + .05, d);
  float a = atan(p.y - uProbe.y, p.x - uProbe.x), sweep = pow(fract((a + uTime * 1.5) / 6.28318), 5.);
  c = mix(c, vec3(.70, .815, .995) * (.82 + .18 * s), inside * uFill * .92); c = mix(c, uTone, inside * sweep * .34 * uProbe.w);
  c = mix(c, uTone, (ring(d, uProbe.z, .3) + ring(d, uProbe.z * .5, .05) * .5) * uProbe.w);
  float halo = fract(uTime * .32); c = mix(c, uTone, ring(d, uProbe.z * (1. + halo * .55), .12) * (1. - halo) * .55 * uProbe.w);
  float d2 = distance(p, uProbe2.xy); c = mix(c, vec3(.86, .20, .13), (ring(d2, uProbe2.z, .4) + (1. - smoothstep(0., uProbe2.z, d2)) * .22) * uProbe2.w);
  c = mix(c, uTone, clamp(wave(p), 0., 1.) * .5); o = vec4(fog(c, p), 1.); }`;
const DOT_V = COMMON + `layout(location=0) in vec4 aD; uniform mat4 uVP; uniform float uPx; uniform vec2 uStore; out vec4 vC;
void main(){ vec3 p = vec3(0., .32, 0.); float size = .3, show = smoothstep(1.4, 2.6, uTime), hot = 0.;
  if (aD.x < 1.5) { float s = mod(aD.z + uTime * aD.w, ${LEN}.) - ${LEN / 2}.; p.xz = aD.x < .5 ? vec2(s, aD.y) : vec2(aD.y, s); show *= step(9., abs(p.x - (-84. + 13. * sin(p.z * .028)))); }
  else { float u = fract(aD.z + uTime * .05 * (1. + abs(aD.w) * .004)), k = min(u / .86, 1.), q = max((u - .86) / .14, 0.); p.x = uStore.x + aD.w * (1. - k) + aD.y * .5 * k; p.z = mix(6. + aD.y, uStore.y + 1.2, q); show *= smoothstep(0., .08, u) * (1. - smoothstep(.97, 1., u)); hot = 1.; size = .36; }
  float in1 = 1. - step(uProbe.z, distance(p.xz, uProbe.xy)); vec3 c = mix(vec3(.36, .42, .52), vec3(.0, .27, .86), in1 * uFill); if (hot > .5) c = mix(c, vec3(.96, .40, .05), in1 * uFill);
  float w = wave(p.xz); p.y += w * 2.2; gl_Position = uVP * vec4(p, 1.); gl_PointSize = max(1.5, size * (1. + in1 * .5) * uPx / gl_Position.w);
  vC = vec4(c, show * mix(.62, 1., in1) * (1. - smoothstep(80., 128., length(p.xz)))); }`;
const ARC_V = COMMON + `layout(location=0) in float aT; uniform mat4 uVP; uniform float uPx, uArc; uniform vec2 uStore, uClaim; out vec4 vC;
void main(){ vec2 g = mix(uClaim, uStore, aT); vec3 p = vec3(g.x, 1. + 116. * aT * (1. - aT), g.y); float run = fract(aT * 5. - uTime * .55), head = smoothstep(.0, .02, uArc - aT);
  gl_Position = uVP * vec4(p, 1.); gl_PointSize = max(2., (.55 + .5 * pow(run, 6.)) * uPx / gl_Position.w); vC = vec4(.86, .20, .13, head * (.55 + .45 * pow(run, 3.))); }`;
const DOT_F = COMMON + `in vec4 vC; out vec4 o; void main(){ float d = length(gl_PointCoord - .5); o = vec4(vC.rgb, vC.a * (1. - smoothstep(.38, .5, d))); if (o.a < .01) discard; }`;
const WALL_V = COMMON + `layout(location=0) in vec2 aQ; uniform mat4 uVP; out vec2 vQ; void main(){ vQ = aQ; float a = aQ.x * 6.28318; gl_Position = uVP * vec4(uProbe.x + cos(a) * uProbe.z, aQ.y * 9., uProbe.y + sin(a) * uProbe.z, 1.); }`;
const WALL_F = COMMON + `in vec2 vQ; out vec4 o; void main(){ float l = step(.55, fract(vQ.x * 90.)) * .35 + .65; o = vec4(uTone, pow(1. - vQ.y, 2.4) * .34 * l * uProbe.w); }`;

/** 启动城市。返回控制接口；浏览器不支持 WebGL2 时抛出异常，由页面改用静态背景 */
export function startCity(canvas, { still = false, onFrame = () => {} } = {}) {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
  if (!gl) throw new Error("webgl2");
  const program = (v, f) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); gl.attachShader(p, s); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const at = {}; return { p, u: n => n in at ? at[n] : (at[n] = gl.getUniformLocation(p, n)) };
  };
  const P = { box: program(BOX_V, BOX_F), ground: program(GROUND_V, GROUND_F), dot: program(DOT_V, DOT_F), arc: program(ARC_V, DOT_F), wall: program(WALL_V, WALL_F),
    depth: program(BOX_V, "#version 300 es\nprecision highp float; void main(){}") };
  const buffer = data => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
  const mesh = (data, sizes, stride = 0) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); buffer(data); let o = 0; sizes.forEach((n, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, o); o += n * 4; }); return v; };
  // 去掉底面的单位方块
  const cube = [], face = (n, a, b, c, d) => [a, b, c, a, c, d].forEach(v => cube.push(...v, ...n)), k = .5;
  face([0, 1, 0], [-k, 1, k], [k, 1, k], [k, 1, -k], [-k, 1, -k]); face([0, 0, 1], [-k, 0, k], [k, 0, k], [k, 1, k], [-k, 1, k]); face([0, 0, -1], [k, 0, -k], [-k, 0, -k], [-k, 1, -k], [k, 1, -k]);
  face([1, 0, 0], [k, 0, k], [k, 0, -k], [k, 1, -k], [k, 1, k]); face([-1, 0, 0], [-k, 0, -k], [-k, 0, k], [-k, 1, k], [-k, 1, -k]);
  const boxes = layout(), count = boxes.length / 8, people = crowd();
  const boxVao = mesh(new Float32Array(cube), [3, 3], 24); buffer(boxes);
  for (const [i, o] of [[2, 0], [3, 16]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, o); gl.vertexAttribDivisor(i, 1); }
  const quad = mesh(new Float32Array([-1, -1, -1, 1, 1, 1, -1, -1, 1, 1, 1, -1]), [2]), dots = mesh(people, [4]), arcN = 170, arc = mesh(Float32Array.from({ length: arcN }, (_, i) => i / (arcN - 1)), [1]);
  const wallData = []; for (let i = 0; i < 96; i++) { const a = i / 96, b = (i + 1) / 96; wallData.push(a, 0, b, 0, b, 1, a, 0, b, 1, a, 1); } const wall = mesh(new Float32Array(wallData), [2]);

  const map = gl.createTexture(), fbo = gl.createFramebuffer(); gl.bindTexture(gl.TEXTURE_2D, map); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 2048, 2048);
  for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, a, b);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, map, 0); gl.drawBuffers([gl.NONE]); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const light = mul(ortho(142, 1, 420), view([-.55 * 200, .86 * 200, .42 * 200], [0, 0, 0]).m);

  let claimX = SPOTS.claim[0], claimZ = SPOTS.claim[1];
  const BG = [.929, .949, .973], cam = { x: 0, z: 0, dist: 210, yaw: .9, pitch: .95 }, goal = { x: 2.6, z: 2, dist: 74, yaw: .42, pitch: .62 };
  const probe = { x: 2.6, z: 3.7, r: 0, on: 0, fill: 1 }, want = { x: 2.6, z: 3.7, r: RADIUS, on: 1, fill: 1 }, tone = [0, .32, .85], toneTo = [0, .32, .85];
  const st = { t: 0, arc: 0, arcTo: 0, claim: 0, plan: 0, planTo: 0, wave: { x: 0, z: 0, t: 9 }, px: 0, py: 0, sx: 0, sy: 0, scale: Math.min(Math.max(1.35, (devicePixelRatio || 1) * 1.25), 2), slow: 0, spin: 0, diving: false };
  let W = 1, H = 1, vp = null, lens = null, last = 0, raf = 0, dead = false;
  function resize() { const r = canvas.getBoundingClientRect(); W = Math.max(1, r.width); H = Math.max(1, r.height); canvas.width = Math.round(W * st.scale); canvas.height = Math.round(H * st.scale); }
  const ease = (o, t, keys, a) => { for (const key of keys) o[key] += (t[key] - o[key]) * a; };

  function common(g) {
    gl.useProgram(g.p);
    gl.uniform4f(g.u("uProbe"), probe.x, probe.z, Math.max(.01, probe.r), probe.on); gl.uniform4f(g.u("uProbe2"), claimX, claimZ, 5.5, st.claim); gl.uniform3f(g.u("uTone"), ...tone);
    gl.uniform1f(g.u("uTime"), st.t); gl.uniform1f(g.u("uPlan"), st.plan); gl.uniform1f(g.u("uFill"), probe.fill); gl.uniform3f(g.u("uBg"), ...BG);
    gl.uniform4f(g.u("uWave"), st.wave.x, st.wave.z, st.wave.t, Math.max(0, 1 - st.wave.t / 1.7));
    gl.uniformMatrix4fv(g.u("uL"), false, light); gl.uniform1i(g.u("uMap"), 0); gl.uniform2f(g.u("uStore"), ...SPOTS.store); gl.uniform2f(g.u("uClaim"), claimX, claimZ);
    gl.uniform1f(g.u("uPx"), canvas.height / (2 * lens.tan));
  }
  function draw(dt) {
    st.t += dt; st.wave.t += dt; const a = 1 - Math.exp(-dt * (st.diving ? 3.6 : 2.3)), b = 1 - Math.exp(-dt * 7);
    if (!st.diving) st.spin += dt * .02;
    const sway = still ? 0 : Math.sin(st.spin * 3) * .13;
    ease(cam, { ...goal, yaw: goal.yaw + sway + st.px * .10, pitch: goal.pitch - st.py * .05 }, ["x", "z", "dist", "yaw", "pitch"], still ? 1 : a);
    ease(probe, want, ["x", "z", "r", "on", "fill"], still ? 1 : b); for (let i = 0; i < 3; i++) tone[i] += (toneTo[i] - tone[i]) * (still ? 1 : b);
    st.plan += (st.planTo - st.plan) * (still ? 1 : 1 - Math.exp(-dt * 3)); st.arc += (st.arcTo * 1.05 - st.arc) * (still ? 1 : 1 - Math.exp(-dt * 1.9)); st.claim += (st.arcTo - st.claim) * (still ? 1 : b);
    const cp = Math.cos(cam.pitch), eye = [cam.x + Math.sin(cam.yaw) * cp * cam.dist, Math.sin(cam.pitch) * cam.dist, cam.z + Math.cos(cam.yaw) * cp * cam.dist], v = view(eye, [cam.x, 0, cam.z]);
    const tan = Math.tan(.30), asp = W / H, n = 1, f = 700; lens = { tan, asp, eye, v };
    vp = mul(new Float32Array([1 / (tan * asp), 0, 0, 0, 0, 1 / tan, 0, 0, -st.sx, -st.sy, -(f + n) / (f - n), -1, 0, 0, -2 * f * n / (f - n), 0]), v.m);
    gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    // 楼房升起或波纹经过时才重画阴影，其余时间沿用
    if (st.t < 4.6 || st.wave.t < 1.9 || Math.abs(st.plan - st.planTo) > .002 || still) { gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, 2048, 2048); gl.clear(gl.DEPTH_BUFFER_BIT); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null); common(P.depth); gl.uniformMatrix4fv(P.depth.u("uVP"), false, light); gl.bindVertexArray(boxVao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 30, count); gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
    gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(...BG, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, map);
    const pass = (g, vao, go) => { common(g); gl.uniformMatrix4fv(g.u("uVP"), false, vp); gl.bindVertexArray(vao); go(); };
    pass(P.ground, quad, () => gl.drawArrays(gl.TRIANGLES, 0, 6)); pass(P.box, boxVao, () => gl.drawArraysInstanced(gl.TRIANGLES, 0, 30, count));
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    pass(P.dot, dots, () => gl.drawArrays(gl.POINTS, 0, WALK + FLOW)); pass(P.wall, wall, () => gl.drawArrays(gl.TRIANGLES, 0, 576));
    if (st.arc > .01) { gl.disable(gl.DEPTH_TEST); common(P.arc); gl.uniformMatrix4fv(P.arc.u("uVP"), false, vp); gl.uniform1f(P.arc.u("uArc"), st.arc); gl.bindVertexArray(arc); gl.drawArrays(gl.POINTS, 0, arcN); }
    gl.depthMask(true); onFrame(api);
  }
  function loop(now) {
    if (dead) return; raf = requestAnimationFrame(loop); const raw = (now - last) / 1000 || .016; last = now; draw(Math.min(raw, .1));
    // 连续掉帧时降低分辨率，不影响操作
    if (st.t > 3 && raw < .5) { st.slow = raw > .028 ? st.slow + 1 : Math.max(0, st.slow - 1); if (st.slow > 45 && st.scale > .8) { st.scale = Math.max(.8, st.scale * .78); st.slow = 0; resize(); } }
  }
  const api = {
    project(x, y, z) { const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15]; return [((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w * .5 + .5) * W, (.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w * .5) * H]; },
    pick(px, py) { const nx = (px / W * 2 - 1 - st.sx) * lens.tan * lens.asp, ny = (1 - py / H * 2 - st.sy) * lens.tan, { x, y, z } = lens.v, d = [0, 1, 2].map(i => x[i] * nx + y[i] * ny - z[i]); if (d[1] > -.02) return null; const k = -lens.eye[1] / d[1], p = [lens.eye[0] + d[0] * k, lens.eye[2] + d[2] * k]; return Math.hypot(...p) < 125 ? p : null; },
    /** 数一数圈内的示意行人 */
    inside() { let n = 0; for (let i = 0; i < WALK; i++) { const o = i * 4, s = ((people[o + 2] + st.t * people[o + 3]) % LEN + LEN) % LEN - LEN / 2, x = people[o] ? people[o + 1] : s, z = people[o] ? s : people[o + 1]; const insideRadius = Math.max(1, probe.r); if ((x - probe.x) ** 2 + (z - probe.z) ** 2 < insideRadius * insideRadius) n++; } return n; },
    probe, get ready() { return st.t > 2.1 || still; }, get arc() { return st.arc; },
    set(o) { Object.assign(goal, o.cam || {}); Object.assign(want, o.probe || {}); if (o.tone) o.tone.forEach((v, i) => { toneTo[i] = v; }); if (o.plan !== undefined) st.planTo = o.plan; if (o.arc !== undefined) { st.arcTo = o.arc; if (!o.arc) st.arc = Math.min(st.arc, .6); } if (still) draw(0); },
    offset(x, y) { st.sx = x; st.sy = y; if (still) draw(0); }, look(x, y) { st.px = x; st.py = y; }, turn(d) { goal.yaw += d; },
    ripple(x, z) { if (!still) Object.assign(st.wave, { x, z, t: 0 }); },
    dive() { if (still) return Promise.resolve(); st.diving = true; Object.assign(goal, { x: SPOTS.store[0], z: SPOTS.store[1], dist: 9, pitch: .34, yaw: 0 }); Object.assign(want, { x: SPOTS.store[0], z: SPOTS.store[1], r: 60, on: 1, fill: 1 }); return new Promise(r => setTimeout(r, 1050)); },
    stop() { dead = true; cancelAnimationFrame(raf); removeEventListener("resize", onResize); },
    zoomTo(value) { goal.dist = Math.max(38, Math.min(380, value)); if (still) draw(0); },
    zoomBy(factor) { goal.dist = Math.max(38, Math.min(380, goal.dist * factor)); if (still) draw(0); },
    getDist() { return goal.dist; },
    setClaim(x, z) { claimX = x; claimZ = z; if (still) draw(0); }
  };
  const onResize = () => { resize(); if (still) draw(0); };
  addEventListener("resize", onResize);
  resize(); if (still) { st.t = 12; draw(0); } else { draw(0); raf = requestAnimationFrame(t => { last = t; loop(t); }); }
  return api;
}
