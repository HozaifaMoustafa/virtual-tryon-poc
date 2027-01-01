// The 3D person in the dressing room, and the clothes built around it.
import * as T from "./vendor/three.js";
import { readBottom, readShoes, readTop } from "./garment.js";

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const RING = 64;
export const DEFAULT_BODY = { masc: 0, build: 0, height: 168, skin: "#c99373", hair: "#2b1d16", style: "long" };

let source;
async function loadBody() {
  const buf = await (await fetch("avatar.bin")).arrayBuffer(), n = new DataView(buf).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), at = 4 + n;
  return { ...h, shapes: h.shapes.map(o => new Int16Array(buf, at + o, h.count * 3)),
    skinIndex: new Uint8Array(buf, at + h.skinIndex, h.count * 4), skinWeight: new Uint8Array(buf, at + h.skinWeight, h.count * 4),
    index: Object.fromEntries(Object.entries(h.meshes).map(([k, m]) => [k, new Uint16Array(buf, at + m.index, m.indexCount)])) };
}

// ---------- mesh helpers ----------
function normalsOf(P, I) {
  const N = new Float32Array(P.length);
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    for (const k of [a, b, c]) { N[k] += x; N[k + 1] += y; N[k + 2] += z; }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
  return N;
}
function relax(P, I, rounds, amount = .5) {
  const n = P.length / 3, sum = new Float32Array(P.length), count = new Uint16Array(n);
  for (let r = 0; r < rounds; r++) {
    sum.fill(0); count.fill(0);
    for (let i = 0; i < I.length; i += 3) for (let k = 0; k < 3; k++) {
      const a = I[i + k], b = I[i + (k + 1) % 3];
      for (let d = 0; d < 3; d++) { sum[a * 3 + d] += P[b * 3 + d]; sum[b * 3 + d] += P[a * 3 + d]; }
      count[a]++; count[b]++;
    }
    for (let i = 0; i < n; i++) if (count[i]) for (let d = 0; d < 3; d++) P[i * 3 + d] = lerp(P[i * 3 + d], sum[i * 3 + d] / count[i], amount);
  }
}
// Cut a mesh cleanly along keep(x, y, z) = 0, dropping the negative side.
function clip(P, I, skin, keep) {
  const p = [...P], si = [...skin.si], sw = [...skin.sw], v = Float32Array.from({ length: P.length / 3 }, (_, i) => keep(P[i * 3], P[i * 3 + 1], P[i * 3 + 2])), made = new Map(), out = [];
  const between = (a, b) => { const k = a < b ? a * 1e6 + b : b * 1e6 + a; if (!made.has(k)) { const t = v[a] / (v[a] - v[b]), near = a < b ? a : b; made.set(k, p.length / 3); for (let d = 0; d < 3; d++) p.push(lerp(P[a * 3 + d], P[b * 3 + d], t)); for (let d = 0; d < 4; d++) { si.push(skin.si[near * 4 + d]); sw.push(skin.sw[near * 4 + d]); } } return made.get(k); };
  for (let i = 0; i < I.length; i += 3) {
    const poly = []; for (let k = 0; k < 3; k++) { const a = I[i + k], b = I[i + (k + 1) % 3]; if (v[a] >= 0) poly.push(a); if (v[a] >= 0 !== v[b] >= 0) poly.push(between(a, b)); }
    for (let k = 2; k < poly.length; k++) out.push(poly[0], poly[k - 1], poly[k]);
  }
  return { P: new Float32Array(p), I: out, si, sw: new Float32Array(sw) };
}
// Collects vertices for one garment; the same source vertex can appear with different texture positions.
class Cloth {
  p = []; n = []; uv = []; si = []; sw = []; tint = []; solid = []; cut = []; rear = []; seen = new Map();
  vertex(key, p, n, uv, si, sw, tint = [1, 1, 1]) {
    let i = this.seen.get(key);
    if (i === undefined) { i = this.p.length / 3; this.seen.set(key, i); this.p.push(...p); this.n.push(...n); this.uv.push(...uv); this.si.push(...si); this.sw.push(...sw); this.tint.push(...tint); }
    return i;
  }
  geometry() {
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(this.p, 3)); g.setAttribute("normal", new T.Float32BufferAttribute(this.n, 3));
    g.setAttribute("uv", new T.Float32BufferAttribute(this.uv, 2)); g.setAttribute("skinIndex", new T.Uint16BufferAttribute(this.si, 4)); g.setAttribute("skinWeight", new T.Float32BufferAttribute(this.sw, 4));
    g.setAttribute("color", new T.Float32BufferAttribute(this.tint, 3));
    g.setIndex([...this.solid, ...this.cut, ...this.rear]); g.addGroup(0, this.solid.length, 0); g.addGroup(this.solid.length, this.cut.length, 1); g.addGroup(this.solid.length + this.cut.length, this.rear.length, 2);
    return g;
  }
}

// Colour runs past the edge of the cut-out, so seams never show the backdrop.
export function fabric(img, holes = false) {
  const s = Math.min(1, 1024 / Math.max(img.width, img.height)), w = Math.max(2, Math.round(img.width * s)), h = Math.max(2, Math.round(img.height * s));
  const canvas = () => { const c = document.createElement("canvas"); c.width = w; c.height = h; return [c, c.getContext("2d", { willReadFrequently: true })]; };
  const [, x] = canvas(); x.drawImage(img, 0, 0, w, h);
  const own = x.getImageData(0, 0, w, h), core = new ImageData(new Uint8ClampedArray(own.data), w, h);
  const e = Math.max(2, Math.round(Math.max(w, h) / 170)), solid = (i, j) => i >= 0 && j >= 0 && i < w && j < h && own.data[(j * w + i) * 4 + 3] > 200; // stay clear of the fringe
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) core.data[(j * w + i) * 4 + 3] = solid(i, j) && solid(i - e, j) && solid(i + e, j) && solid(i, j - e) && solid(i, j + e) ? 255 : 0;
  const [c2, y] = canvas(), [c1, x1] = canvas(); x1.putImageData(core, 0, 0);
  y.drawImage(c1, 0, 0); y.globalCompositeOperation = "destination-over";
  for (let src = c1, k = 2; k < Math.max(w, h); k *= 2) { // fill outwards from ever blurrier copies
    const c = document.createElement("canvas"), q = c.getContext("2d"); c.width = Math.max(1, Math.round(w / k)); c.height = Math.max(1, Math.round(h / k));
    q.imageSmoothingQuality = "high"; q.drawImage(src, 0, 0, c.width, c.height); for (let i = 0; i < 5; i++) y.drawImage(c, 0, 0, w, h); src = c;
  }
  const [, xv] = canvas(); xv.drawImage(c1, 0, 0, 1, 1); const px = xv.getImageData(0, 0, 1, 1).data; y.fillStyle = `rgb(${px[0]},${px[1]},${px[2]})`; y.fillRect(0, 0, w, h);
  const full = y.getImageData(0, 0, w, h);
  // Only the space above the neckline is open; specks lower down count as cloth.
  for (let i = 0; i < w; i++) for (let j = 0, run = 0; j < h; j++) { const k = (j * w + i) * 4 + 3; run = run > e * 2 || own.data[k] > 200 ? run + 1 : 0; full.data[k] = run > e * 2 && !holes ? 255 : own.data[k]; }
  const t = new T.DataTexture(new Uint8Array(full.data.buffer), w, h, T.RGBAFormat);
  t.colorSpace = T.SRGBColorSpace; t.magFilter = T.LinearFilter; t.minFilter = T.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}
const image = src => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error("A picture didn't load. Try again.")); im.src = src; });

export class Figure {
  static async create(canvas) { source ??= loadBody(); const f = new Figure(canvas, await source); f.setBody(DEFAULT_BODY); return f; }

  constructor(canvas, src) {
    this.src = src; this.canvas = canvas; this.clothes = []; this.cache = new Map(); this.yaw = 0; this.spin = 0; this.mode = "stand"; this.walkMix = 0; this.zoom = 1;
    this.calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const r = this.renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: false });
    r.toneMapping = T.ACESFilmicToneMapping; r.toneMappingExposure = .86; r.shadowMap.enabled = true; r.shadowMap.type = T.PCFShadowMap;
    const scene = this.scene = new T.Scene(), pm = new T.PMREMGenerator(r);
    scene.environment = pm.fromScene(new T.RoomEnvironment(), .04).texture; scene.environmentIntensity = .62;
    const key = new T.DirectionalLight("#fff6ec", 2.3); key.position.set(1.6, 3.2, 2.6); key.target.position.set(0, .9, 0); key.castShadow = true;
    Object.assign(key.shadow.camera, { left: -1, right: 1, top: 1.3, bottom: -1.2, near: .5, far: 8 }); key.shadow.mapSize.set(1536, 1536); key.shadow.radius = 5; key.shadow.normalBias = .012;
    const rim = new T.DirectionalLight("#dfe8ff", 1.1); rim.position.set(-2.4, 2.4, -2);
    scene.add(key, key.target, rim);
    this.camera = new T.PerspectiveCamera(22, 1, .1, 30);
    this.root = new T.Group(); scene.add(this.root);
    const stone = new T.MeshStandardMaterial({ color: "#dedbd7", roughness: .8 });
    const plinth = new T.Mesh(new T.CylinderGeometry(.5, .505, .07, 96), stone); plinth.position.y = -.035; plinth.receiveShadow = true;
    scene.add(plinth);
    this.bones = src.bones.map(b => { const o = new T.Bone(); o.name = b.name; return o; });
    src.bones.forEach((b, i) => (b.parent < 0 ? this.root : this.bones[b.parent]).add(this.bones[i]));
    this.bone = Object.fromEntries(this.bones.map(b => [b.name, b]));
    this.person = new T.Group(); this.wear_ = new T.Group(); this.root.add(this.person, this.wear_);
    this.timer = new T.Timer(); this.time = 0;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement); this.resize();
    this.drag();
    r.setAnimationLoop(() => this.frame());
  }
  dispose() { this.renderer.setAnimationLoop(null); this.renderer.dispose(); }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement; if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.aim();
  }
  aim() {
    const H = this.body ? this.body.height / 100 : 1.7, fit = Math.max(H * 1.17, 1.02 / this.camera.aspect) / this.zoom;
    const d = fit / 2 / Math.tan(this.camera.fov * Math.PI / 360), y = lerp(H * .485, H * .74, clamp((this.zoom - 1) / 1.4));
    this.camera.position.set(0, y + .16, d); this.camera.lookAt(0, y, 0); this.camera.updateProjectionMatrix();
  }
  drag() {
    const el = this.canvas; let last = null;
    el.addEventListener("pointerdown", e => { last = e.clientX; el.setPointerCapture(e.pointerId); this.velocity = 0; });
    el.addEventListener("pointermove", e => { if (last === null) return; this.velocity = (e.clientX - last) * .011; this.yaw += this.velocity; last = e.clientX; });
    for (const t of ["pointerup", "pointercancel"]) el.addEventListener(t, () => { last = null; });
    el.addEventListener("keydown", e => { const d = { ArrowLeft: -.3, ArrowRight: .3 }[e.key]; if (d) { this.yaw += d; e.preventDefault(); } });
  }

  // ---------- body ----------
  setBody(body) {
    this.body = { ...DEFAULT_BODY, ...body };
    const { src } = this, { masc, build, height } = this.body, b = Math.abs(build) * (build > 0 ? .6 : .9), k = build > 0 ? 2 : 1;
    const mix = [0, 0, 0, 0, 0, 0]; for (const [g, w] of [[0, 1 - masc], [3, masc]]) { mix[g] += w * (1 - b); mix[g + k] += w * b; }
    const P = new Float32Array(src.count * 3);
    mix.forEach((w, s) => { if (w) for (let i = 0; i < P.length; i++) P[i] += src.shapes[s][i] * w; });
    const blend = list => [0, 1, 2].map(d => mix.reduce((a, w, s) => a + w * list[s][d], 0));
    let tall = 0; for (let i = 0; i < src.meshes.body.count; i++) tall = Math.max(tall, P[i * 3 + 1]);
    const scale = height / 100 / (tall / src.scale);
    for (let i = 0; i < P.length; i++) P[i] *= scale / src.scale;
    this.scale = scale;
    this.J = Object.fromEntries(src.bones.map(o => [o.name, blend(o.head).map(v => v * scale)])); this.mouth = blend(src.mouth).map(v => v * scale); this.mouth[1] -= .043 * scale;
    src.bones.forEach((o, i) => { const h = this.J[o.name], p = o.parent < 0 ? [0, 0, 0] : this.J[src.bones[o.parent].name]; this.bones[i].rotation.set(0, 0, 0); this.bones[i].position.set(h[0] - p[0], h[1] - p[1], h[2] - p[2]); });
    this.rest = this.bones.map(o => o.position.clone());
    this.root.updateMatrixWorld(true);
    const keep = this.root.matrixWorld.clone(); this.root.matrixWorld.identity(); // bind in the figure's own space
    this.root.position.set(0, 0, 0); this.root.rotation.set(0, 0, 0); this.root.updateMatrixWorld(true);
    this.skeleton = new T.Skeleton(this.bones); this.root.matrixWorld.copy(keep);
    this.P = P;
    const part = name => { const m = src.meshes[name]; return { P: P.slice(m.start * 3, (m.start + m.count) * 3), I: src.index[name], si: src.skinIndex.subarray(m.start * 4, (m.start + m.count) * 4), sw: Float32Array.from(src.skinWeight.subarray(m.start * 4, (m.start + m.count) * 4), v => v / 255) }; };
    this.mesh = { body: part("body"), eyes: part("eyes"), cloth: part("cloth") };
    this.measure(); this.plain(); this.aim(); this.rebuild();
  }
  skinned(g, mat) { const m = new T.SkinnedMesh(g, mat); m.bind(this.skeleton, new T.Matrix4()); m.castShadow = m.receiveShadow = true; m.frustumCulled = false; return m; }
  raw({ si, sw }, P, I, N, color) {
    const g = new T.BufferGeometry(); g.setAttribute("position", new T.BufferAttribute(P, 3)); g.setAttribute("normal", new T.BufferAttribute(N ?? normalsOf(P, I), 3));
    g.setAttribute("skinIndex", new T.Uint16BufferAttribute(Uint16Array.from(si), 4)); g.setAttribute("skinWeight", new T.Float32BufferAttribute(sw, 4)); if (color) g.setAttribute("color", new T.BufferAttribute(color, 3));
    g.setIndex([...I]); return g;
  }

  measure() {
    const C = this.mesh.cloth, n = C.P.length / 3, J = this.J, names = this.src.bones.map(b => b.name);
    relax(C.P, C.I, 6, .5); // cloth spans the body instead of following every contour
    const N = normalsOf(C.P, C.I); for (let i = 0; i < C.P.length; i++) C.P[i] += N[i] * .004 * this.scale;
    C.N = normalsOf(C.P, C.I);
    C.arm = new Float32Array(n); // negative: right, positive: left
    const isArm = names.map(b => /upperarm|lowerarm|wrist/.test(b) ? (b.endsWith("L") ? 1 : -1) : 0);
    for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) C.arm[i] += isArm[C.si[i * 4 + k]] * C.sw[i * 4 + k];
    let crotch = 9, tip = 0;
    for (let i = 0; i < n; i++) { const x = Math.abs(C.P[i * 3]), y = C.P[i * 3 + 1]; if (x < .012 && y < crotch) crotch = y; if (Math.abs(x - Math.abs(J["upperarm01.L"][0])) < .012 && Math.abs(C.arm[i]) < .7) tip = Math.max(tip, y); }
    const s = this.scale;
    this.M = { crotch, tip, neck: J.neck01[1] + .018 * s, neckHalf: .068 * s, waist: J.spine03[1] + .035 * s, armpit: J["upperarm01.L"][1] - .125 * s, cz: (J.spine05[2] + J.spine01[2]) / 2 - .01, ankle: J["foot.L"][1] };
    const arm = S => { const a = J["upperarm01." + S], b = J["lowerarm01." + S], c = J["wrist." + S]; return this.axis([a, b, c], S === "L" ? 1 : -1); };
    const leg = S => { const a = J["upperleg01." + S], f = J["foot." + S]; return this.axis([[a[0], crotch, a[2]], J["lowerleg01." + S], [f[0], .02, f[2]]], S === "L" ? 1 : -1); };
    this.arm = { 1: arm("L"), [-1]: arm("R") }; this.leg = { 1: leg("L"), [-1]: leg("R") };
  }
  // A limb as a bent line: gives how far along a point is, and which way is outward.
  axis(pts, side) {
    const seg = pts.slice(1).map((b, i) => { const a = pts[i], d = b.map((v, k) => v - a[k]), l = Math.hypot(...d); return { a, d: d.map(v => v / l), l }; }), total = seg.reduce((s, x) => s + x.l, 0);
    return { total, at(x, y, z) {
      const q = seg.map((g, i) => {
        const t = (x - g.a[0]) * g.d[0] + (y - g.a[1]) * g.d[1] + (z - g.a[2]) * g.d[2], c = g.a.map((v, k) => v + g.d[k] * t), h = Math.hypot(g.d[0], g.d[1]) || 1;
        return { t: (t + (i ? seg[0].l : 0)) / total, c, d: g.d, out: [-g.d[1] / h * side, g.d[0] / h * side] };
      });
      const j = seg[1].a, m = (x - j[0]) * (seg[0].d[0] + seg[1].d[0]) + (y - j[1]) * (seg[0].d[1] + seg[1].d[1]) + (z - j[2]) * (seg[0].d[2] + seg[1].d[2]), w = smooth(-.07, .07, m);
      const mix = k => q[0][k].map((v, i) => lerp(v, q[1][k][i], w)), c = mix("c"), r = [x - c[0], y - c[1], z - c[2]], out = mix("out");
      return { l: Math.hypot(...r), t: lerp(q[0].t, q[1].t, w), c, r, d: mix("d"), s: r[0] * out[0] + r[1] * out[1] };
    } };
  }

  // ---------- person ----------
  plain() { // a smooth, mannequin-like torso and a light smile
    const B = this.mesh.body, M = this.M, s = this.scale, Q = new Float32Array(B.P), m = this.mouth; relax(Q, B.I, 26, .6);
    for (let i = 0; i < Q.length; i += 3) {
      const [x, y, z] = [B.P[i], B.P[i + 1], B.P[i + 2]], k = smooth(M.crotch - .1, M.crotch, y) * smooth(M.tip + .02, M.armpit + .03, y) * smooth(.2 * s, .16 * s, Math.abs(x));
      for (let d = 0; d < 3; d++) B.P[i + d] = lerp(B.P[i + d], Q[i + d], k);
      if (z > m[2]) { const e = Math.exp(-((Math.abs(x) - .024 * s) ** 2 + (y - m[1]) ** 2) / (.00014 * s * s)); B.P[i + 1] += .0036 * s * e; B.P[i] += Math.sign(x) * .0015 * s * e; }
    }
  }
  rebuild() {
    this.person.clear();
    const B = this.mesh.body, { skin, hair, style } = this.body, J = this.J, s = this.scale, M = this.M;
    const cover = this.cover = this.coverage(), P = new Float32Array(B.P), N = normalsOf(P, B.I), col = new Float32Array(P.length);
    const base = new T.Color(skin), lip = base.clone().lerp(new T.Color("#9c3f3f"), .42), blush = base.clone().lerp(new T.Color("#c4574a"), .14), m = this.mouth;
    const front = P.reduce((a, _, i) => i % 3 === 2 && Math.abs(P[i - 2]) < .01 && Math.abs(P[i - 1] - m[1]) < .012 * s ? Math.max(a, P[i]) : a, -9);
    for (let i = 0; i < P.length; i += 3) {
      const [x, y, z] = [P[i], P[i + 1], P[i + 2]], dx = x / (.0235 * s), dy = (y - m[1]) / (.0085 * s);
      const onLip = z > front - .022 * s ? 1 - smooth(.75, 1.15, Math.hypot(dx, dy)) : 0;
      const cheek = z > J.head[2] ? Math.exp(-((Math.abs(x) - .042 * s) ** 2 + (y - m[1] - .036 * s) ** 2) / (.0002 * s * s)) : 0;
      const c = base.clone().lerp(blush, cheek).lerp(lip, onLip); col.set([c.r, c.g, c.b], i);
      const hide = cover(x, y, z); if (hide) for (let k = 0; k < 3; k++) P[i + k] -= N[i + k] * hide * s;
    }
    const shod = this.clothes.find(c => c.kind === "shoes"), inShoe = shod ? (shod.info.boot ? .13 : .062) * s : -1, I = []; for (let i = 0; i < B.I.length; i += 3) if (Math.max(P[B.I[i] * 3 + 1], P[B.I[i + 1] * 3 + 1], P[B.I[i + 2] * 3 + 1]) > inShoe) I.push(B.I[i], B.I[i + 1], B.I[i + 2]);
    this.person.add(this.skinned(this.raw(B, P, I, N, col), new T.MeshPhysicalMaterial({ vertexColors: true, roughness: .52, sheen: .35, sheenRoughness: .5, sheenColor: new T.Color("#ffd9c4") })));
    // a plain base layer under the clothes
    const C = this.mesh.cloth, worn = this.clothes.map(c => c.kind), upper = worn.some(k => /top|dress|outer/.test(k)) && !this.clothes.some(c => c.info?.bare), lower = worn.some(k => /bottom|dress/.test(k));
    const faces = []; for (let i = 0; i < C.I.length; i += 3) if (Math.abs(C.arm[C.I[i]]) < .75) faces.push(C.I[i], C.I[i + 1], C.I[i + 2]);
    const bare = this.clothes.some(c => c.info?.bare), line = x => bare ? M.armpit - .02 : lerp(M.neck - .1 * s, M.tip + .05, smooth(.045 * s, .085 * s, x));
    const layer = (fn, color) => { const g = clip(C.P, faces, C, fn); if (g.I.length) this.person.add(this.skinned(this.raw(g, g.P, g.I), new T.MeshStandardMaterial({ color, roughness: .92, side: T.DoubleSide }))); };
    if (!upper) layer((x, y) => Math.min(y - M.waist, line(Math.abs(x)) - y, y > M.armpit - .04 ? lerp(.15, .118, smooth(M.armpit - .04, M.armpit + .05, y)) * s - Math.abs(x) : 1), "#cfcbc6");
    if (!lower) layer((x, y) => Math.min(M.waist - y, y - M.crotch + .15 * s), "#b9b4ae");
    this.face(); this.hairdo(style, hair);
  }
  face() {
    const head = this.bone.head, H = this.J.head, s = this.scale, E = this.mesh.eyes.P, half = E.length / 2;
    const c = document.createElement("canvas"); c.width = 256; c.height = 128; const x = c.getContext("2d");
    x.fillStyle = "#e4dcd6"; x.fillRect(0, 0, 256, 128);
    const g = x.createRadialGradient(64, 64, 3, 64, 64, 25); g.addColorStop(0, "#0b0807"); g.addColorStop(.42, "#0b0807"); g.addColorStop(.5, "#5b3a22"); g.addColorStop(.9, "#3a2415"); g.addColorStop(1, "#1d120b");
    x.fillStyle = g; x.beginPath(); x.ellipse(64, 64, 25, 25, 0, 0, 7); x.fill();
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace;
    this.faceParts?.forEach(o => head.remove(o)); this.faceParts = [];
    const B = this.mesh.body.P, brow = new T.Color(this.body.hair).multiplyScalar(.8);
    for (const o of [0, half]) {
      const mn = [9, 9, 9], mx = [-9, -9, -9]; for (let i = o; i < o + half; i++) { mn[i % 3] = Math.min(mn[i % 3], E[i]); mx[i % 3] = Math.max(mx[i % 3], E[i]); }
      const ctr = mn.map((v, k) => (v + mx[k]) / 2), r = (mx[1] - mn[1]) / 2;
      const eye = new T.Mesh(new T.SphereGeometry(r * .985, 32, 24), new T.MeshPhysicalMaterial({ map: t, roughness: .35, clearcoat: .4, envMapIntensity: .6 }));
      eye.position.set(ctr[0] - H[0], ctr[1] - H[1], ctr[2] - H[2]); eye.rotation.y = 0; head.add(eye); this.faceParts.push(eye);
      // eyebrow: a thin strip laid on the face
      const side = Math.sign(ctr[0]), pts = []; for (let i = 0; i <= 12; i++) {
        const u = i / 12, px = ctr[0] + side * lerp(-.019, .024, u) * s, py = ctr[1] + (.0215 + .0035 * Math.sin(u * 2.6)) * s; let pz = -9;
        for (let k = 0; k < B.length; k += 3) if (Math.abs(B[k] - px) < .006 * s && Math.abs(B[k + 1] - py) < .005 * s) pz = Math.max(pz, B[k + 2]);
        if (pz > -9) pts.push([px - H[0], py - H[1], pz - H[2] + .0012 * s, Math.sin(Math.PI * clamp(u * .8 + .17)) * .0024 * s]);
      }
      const pos = [], idx = []; pts.forEach(([a, b, z, w], i) => { pos.push(a, b + w, z, a, b - w, z); if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1); });
      const bg = new T.BufferGeometry(); bg.setAttribute("position", new T.Float32BufferAttribute(pos, 3)); bg.setIndex(idx); bg.computeVertexNormals();
      const bm = new T.Mesh(bg, new T.MeshStandardMaterial({ color: brow, roughness: 1, side: T.DoubleSide })); head.add(bm); this.faceParts.push(bm);
    }
  }
  hairdo(style, color) {
    if (style === "none") return;
    const B = this.mesh.body.P, s = this.scale, H = this.J.head, scarf = style === "scarf", top = this.body.height / 100, c = [0, top - .1 * s, H[2] - .012 * s];
    // distance from the middle of the head to its surface, in every direction
    const nu = 96, nv = 48, R = new Float32Array((nu + 1) * (nv + 1));
    const dir = (u, v) => { const a = u / nu * Math.PI * 2, b = v / nv * Math.PI; return [Math.sin(b) * Math.sin(a), Math.cos(b), Math.sin(b) * Math.cos(a)]; };
    for (let i = 0; i < B.length; i += 3) {
      const p = [B[i], B[i + 1] - c[1], B[i + 2] - c[2]], l = Math.hypot(...p); if (B[i + 1] < H[1] - .05 * s || l > .17 * s) continue;
      if (!scarf && Math.abs(p[0]) > .074 * s && p[1] < .03 * s) continue; // leave the ears out
      const u = Math.round((Math.atan2(p[0], p[2]) / (Math.PI * 2) + 1) * nu) % nu, v = Math.round(Math.acos(p[1] / l) / Math.PI * nv); R[v * (nu + 1) + u] = Math.max(R[v * (nu + 1) + u], l);
    }
    for (let v = 0; v <= nv; v++) for (let u = 0; u < nu; u++) if (!R[v * (nu + 1) + u]) { let a = 1, b = 1; while (a < nu && !R[v * (nu + 1) + (u - a + nu) % nu]) a++; while (b < nu && !R[v * (nu + 1) + (u + b) % nu]) b++; const A = R[v * (nu + 1) + (u - a + nu) % nu], D = R[v * (nu + 1) + (u + b) % nu]; R[v * (nu + 1) + u] = A && D ? lerp(A, D, a / (a + b)) : .1 * s; }
    for (let r = 0; r < (scarf ? 10 : 5); r++) { const q = R.slice(); for (let v = 1; v < nv; v++) for (let u = 0; u < nu; u++) { const at = (a, b) => q[b * (nu + 1) + (a + nu) % nu]; R[v * (nu + 1) + u] = Math.max(at(u, v) * (scarf ? .97 : .99), (at(u, v) * 2 + at(u - 1, v) + at(u + 1, v) + at(u, v - 1) + at(u, v + 1)) / 6); } }
    const thick = { short: .012, bob: .016, long: .016, scarf: .011 }[style] * s, line = (x, y, z) => { // positive where hair grows
      const l = Math.hypot(x, y, z), a = y / l, f = z / l, w = Math.abs(x) / l;
      return scarf ? Math.hypot(x / (.066 * s), (y + .035 * s) / (.094 * s)) - 1 + (z < .02 * s ? 2 : 0) : a - (f > 0 ? -.12 + .64 * f - .12 * w * f : -.12 + .62 * f) + .014 * Math.sin(Math.atan2(x, z) * 23) + .01 * Math.sin(Math.atan2(x, z) * 51);
    };
    const pos = [], uv = [], idx = [];
    for (let v = 0; v <= nv; v++) for (let u = 0; u <= nu; u++) { const d = dir(u, v), r = R[v * (nu + 1) + u % nu], e = scarf ? 1 : smooth(-.02, .3, line(...d)), q = r + lerp(.001, thick, e) * (1 + (scarf ? 0 : .09 * Math.sin(u * 1.9 + v * .25) * e)); pos.push(...d.map((k, i) => k * q + c[i])); uv.push(u / nu * 5, v / nv);
      if (v && u) { const a = (v - 1) * (nu + 1) + u - 1, b = a + 1, f = a + nu + 1; idx.push(a, f, b, b, f, f + 1); } }
    const head = this.src.bones.findIndex(b => b.name === "head"), rigid = n => ({ si: new Uint8Array(n * 4).fill(head), sw: Float32Array.from({ length: n * 4 }, (_, i) => i % 4 ? 0 : 1) });
    const mat = scarf ? new T.MeshStandardMaterial({ color, roughness: .85, side: T.DoubleSide }) : this.strands(color);
    const g = clip(new Float32Array(pos), idx, rigid(pos.length / 3), (x, y, z) => Math.min(line(x, y - c[1], z - c[2]), y - (scarf ? H[1] - .03 * s : 0)));
    const geo = this.raw(g, g.P, g.I), t = new Float32Array(g.P.length / 3 * 2);
    for (let i = 0; i < t.length / 2; i++) { t[i * 2] = Math.atan2(g.P[i * 3], g.P[i * 3 + 2] - c[2]) / 6.283 * 5; t[i * 2 + 1] = g.P[i * 3 + 1] * 3; }
    geo.setAttribute("uv", new T.BufferAttribute(t, 2)); this.person.add(this.skinned(geo, mat));
    if (scarf) return this.drape(color);
    if (style === "short") return;
    // a curtain of hair from ear to ear around the back, two layers deep
    const end = style === "bob" ? H[1] - .03 * s : this.J.spine01[1] - .02 * s, y0 = c[1] + .035 * s, span = 1.93, na = 72, nt = 22, sp = this.src.bones.findIndex(b => b.name === "spine01");
    for (const layer of [0, 1]) {
      const p = [], q = [], id = [], si = [], sw = [];
      for (let i = 0; i <= nt; i++) for (let j = 0; j <= na; j++) {
        const k = j / na * 2 - 1, a = Math.PI + k * (span - layer * .1), tt = i / nt, tip = end + (.025 * k * k + .006 * Math.sin(j * 2.3)) * s, y = lerp(y0, tip, tt), low = smooth(H[1] + .05 * s, H[1] - .1 * s, y);
        const d = [Math.sin(a), 0, Math.cos(a)], v = Math.acos(clamp((y - c[1]) / (.1 * s), -.75, 1)) / Math.PI * nv, u = ((a / (Math.PI * 2)) % 1) * nu, r0 = R[Math.round(v) * (nu + 1) + Math.round(u) % nu] * Math.sin(v / nv * Math.PI);
        const rr = Math.max(lerp(r0 + thick, (.093 + .02 * Math.abs(k)) * s, smooth(0, .35, tt)), .07 * s) - layer * .008 * s + Math.sin(j * 1.7 + tt * 2) * .0022 * s * tt;
        p.push(d[0] * rr * (1 + .1 * low), y, c[2] + d[2] * rr * (1 + .12 * low) - .022 * s * low * (1 - Math.abs(k))); q.push(j / na * 3.2, y * 3); si.push(head, sp, 0, 0); const w = .45 * smooth(H[1] - .04, end, y) * (style === "long" ? 1 : 0); sw.push(1 - w, w, 0, 0);
        if (i && j) { const A = (i - 1) * (na + 1) + j - 1, Z = A + na + 1; id.push(A, Z, A + 1, A + 1, Z, Z + 1); }
      }
      const g2 = this.raw({ si, sw: new Float32Array(sw) }, new Float32Array(p), id); g2.setAttribute("uv", new T.Float32BufferAttribute(q, 2)); this.person.add(this.skinned(g2, mat));
    }
  }
  drape(color) { // the part of a scarf that covers the neck
    const s = this.scale, H = this.J.head, K = new Cloth(), y0 = H[1] - .002 * s, y1 = this.M.neck - .035 * s, n = 10, si = this.src.bones.findIndex(b => b.name === "neck01"), sp = this.src.bones.findIndex(b => b.name === "spine01"), hd = this.src.bones.findIndex(b => b.name === "head"), at = (i, j) => { const t = i / n, a = (j % RING) / RING * Math.PI * 2, r = lerp(.066, .092, smooth(.1, 1, t)) * s * (1 + .035 * Math.sin(a * 7 + t * 5)); return [Math.sin(a) * r * 1.12, lerp(y0, y1, t) - .015 * Math.cos(a) * t * s, lerp(H[2] + .006, this.M.cz + .02, t) + Math.cos(a) * r]; };
    const pos = [], idx = [], skI = [], skW = []; for (let i = 0; i <= n; i++) for (let j = 0; j < RING; j++) { pos.push(...at(i, j)); const t = i / n; skI.push(hd, si, sp, 0); skW.push(clamp(1 - t * 2), 1 - Math.abs(t * 2 - 1), clamp(t * 2 - 1), 0); if (i) { const a = (i - 1) * RING + j, b = (i - 1) * RING + (j + 1) % RING, c = i * RING + j, d = i * RING + (j + 1) % RING; idx.push(a, c, b, b, c, d); } }
    const P = new Float32Array(pos); this.person.add(this.skinned(this.raw({ si: skI, sw: new Float32Array(skW) }, P, idx), new T.MeshStandardMaterial({ color, roughness: .8, side: T.DoubleSide })));
  }
  strands(color) {
    const c = document.createElement("canvas"); c.width = 256; c.height = 64; const x = c.getContext("2d"), base = new T.Color(color); let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < 256; i++) { const v = .62 + rnd() * .75, k = base.clone().multiplyScalar(v).lerp(new T.Color("#ffffff"), .02 * rnd()); x.fillStyle = `#${k.getHexString()}`; x.fillRect(i, 0, 1, 64); }
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.wrapS = t.wrapT = 1000; t.anisotropy = 8;
    return new T.MeshPhysicalMaterial({ map: t, bumpMap: t, bumpScale: .0012, roughness: .66, side: T.DoubleSide });
  }

  // ---------- clothes ----------
  async load(item) { // item: { id, kind, src, back }
    const key = item.src + (item.back ?? ""); let c = this.cache.get(key);
    if (!c) {
      const img = await image(item.src), back = item.back ? await image(item.back) : null;
      const read = { top: readTop, outerwear: readTop, dress: readTop, bottom: readBottom, shoes: readShoes }[item.kind];
      c = { img, map: fabric(img, item.kind === "bag"), backMap: back && fabric(back), info: read?.(img), backInfo: back && read === readTop ? readTop(back) : null }; this.cache.set(key, c);
    }
    return { ...item, ...c };
  }
  async wear(items, { turn = true } = {}) {
    const ticket = this.ticket = (this.ticket ?? 0) + 1, ready = await Promise.all(items.map(i => this.load(i)));
    if (ticket !== this.ticket) return;
    const swap = () => { this.clothes = ready; this.dress(); };
    if (!turn || this.calm || !this.shown) { swap(); this.shown = true; return; }
    this.pending = swap; this.spin = Math.max(this.spin, 1e-4);
  }
  coverage() { // how far to tuck the skin in where clothes sit over it
    const M = this.M, rules = [];
    for (const c of this.clothes) {
      if (/top|dress|outer/.test(c.kind)) rules.push({ arm: c.sleeve, low: c.hemY, high: c.info.bare ? c.bareY : M.armpit + .05 });
      if (c.kind === "bottom") rules.push({ low: c.hemY, high: M.waist, legs: c.info.legs });
    }
    return (x, y, z) => {
      const side = x > 0 ? 1 : -1, a = this.arm[side].at(x, y, z), onArm = Math.abs(x) > (y > this.J["wrist.L"][1] - .05 ? .17 : .3) * this.scale;
      for (const r of rules) {
        if (onArm) { if (r.arm && a.t < r.arm - .05) return .011; continue; }
        if (y < r.high && y > r.low + .02) return y < M.crotch && !r.legs ? .004 : .012;
      }
      return y < M.armpit - .03 && y > M.crotch - .1 && !onArm ? .006 : 0;
    };
  }
  dress() {
    this.wear_.children.forEach(o => o.geometry?.dispose()); this.wear_.clear(); this.bag = null; this.lift = 0;
    const order = ["shoes", "bottom", "top", "dress", "outerwear", "bag"], has = k => this.clothes.some(c => c.kind === k);
    this.under = [];
    for (const c of [...this.clothes].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
      if (c.kind === "bottom") c.info.legs ? this.trousers(c) : this.skirt(c);
      else if (c.kind === "outerwear") this.top(c, has("top") || has("dress") ? .021 : .014);
      else if (c.kind === "top" || c.kind === "dress") this.top(c, .0085);
      else if (c.kind === "shoes") this.shoes(c);
      else if (c.kind === "bag") this.hang(c);
    }
    this.rebuild();
  }
  materials(c) {
    const o = { map: c.map, bumpMap: c.map, bumpScale: .0035, vertexColors: true, roughness: .84, side: T.DoubleSide };
    return [new T.MeshStandardMaterial(o), new T.MeshStandardMaterial({ ...o, alphaTest: .5 }), new T.MeshStandardMaterial(c.backMap ? { ...o, map: c.backMap, bumpMap: c.backMap } : o)];
  }
  // Outline of the body at one height, as a radius for each direction.
  slice(P, I, arm, y, cz, cx = 0) {
    const R = new Float32Array(RING);
    for (let i = 0; i < I.length; i += 3) {
      const v = [I[i], I[i + 1], I[i + 2]], q = []; if (Math.abs(arm[v[0]]) > .5) continue;
      for (let k = 0; k < 3; k++) { const a = v[k] * 3, b = v[(k + 1) % 3] * 3, ya = P[a + 1] - y, yb = P[b + 1] - y; if (ya * yb < 0) { const t = ya / (ya - yb); q.push([lerp(P[a], P[b], t) - cx, lerp(P[a + 2], P[b + 2], t) - cz]); } }
      if (q.length === 2) for (let t = 0; t <= 1; t += .25) { const x = lerp(q[0][0], q[1][0], t), z = lerp(q[0][1], q[1][1], t), j = Math.round(Math.atan2(x, z) / (Math.PI * 2) * RING + RING) % RING; R[j] = Math.max(R[j], Math.hypot(x, z)); }
    }
    for (let j = 0; j < RING; j++) if (!R[j]) { let a = 1, b = 1; while (a < RING && !R[(j - a + RING) % RING]) a++; while (b < RING && !R[(j + b) % RING]) b++; R[j] = lerp(R[(j - a + RING) % RING], R[(j + b) % RING], a / (a + b)); }
    return R;
  }
  // Cloth that hangs: rings falling from y0 to y1, never inside the body, following the photo's outline.
  // `leg` lofts around one leg (1 left, -1 right) instead of the whole body.
  loft(K, P, arm, y0, y1, half, uv, { leg = 0, normals, flare = 9 } = {}) {
    const C = this.mesh.cloth, cz0 = this.M.cz, n = Math.max(3, Math.ceil((y0 - y1) / .018)), rings = [], J = this.J, S = leg > 0 ? "L" : "R";
    const mid = y => { if (!leg) return [0, cz0]; const a = J["upperleg01." + S], k = J["lowerleg01." + S], f = J["foot." + S], t = y > k[1] ? [a, k] : [k, f], q = clamp((t[0][1] - y) / (t[0][1] - t[1][1]), 0, 1.1); return [lerp(t[0][0], t[1][0], q), lerp(t[0][2], t[1][2], q)]; };
    let I = C.I; if (leg) { I = []; for (let i = 0; i < C.I.length; i += 3) if (P[C.I[i] * 3] * leg > 0) I.push(C.I[i], C.I[i + 1], C.I[i + 2]); }
    const wide = t => { let a = 0; for (let k = -3; k <= 3; k++) a += half(clamp(t + k * .035, 0, .92)); a /= 7; return flare > 8 ? a : Math.min(a, half(0) * (1 + flare * t * t)); };
    let prev = null, h0 = wide(0);
    for (let i = 0; i <= n; i++) {
      const t = i / n, y = lerp(y0, y1, t), c = mid(y), body = this.slice(P, I, arm, Math.max(y, leg ? .115 * this.scale : .1), c[1], c[0]), R = new Float32Array(RING), h1 = wide(t), g = clamp(h1 / h0, .9, 1.12);
      const u = leg ? [] : this.under.filter(o => y < o.top && y > o.low).map(o => o.at(y)), room = lerp(.014, .006, smooth(J.root[1] - .05, J.root[1] + .1, y));
      for (let j = 0; j < RING; j++) { const b = Math.max(body[j], ...u.map(o => o[j] + room)); R[j] = prev ? Math.max(b, prev[j] * g) : b; }
      if (prev) for (let r = 0; r < 2; r++) { const q = R.slice(); for (let j = 0; j < RING; j++) R[j] = Math.max(q[j], (q[(j + RING - 1) % RING] + 2 * q[j] + q[(j + 1) % RING]) / 4); }
      if (leg && i) { const now = Math.max(...R), want = h1, f = lerp(1, clamp(want / now, 1, 1.12), smooth(0, .12, t)); for (let j = 0; j < RING; j++) R[j] *= f; }
      rings.push({ y, t, R, c, flare: R[16] / (rings[0]?.R[16] ?? R[16]) }); prev = R; h0 = h1;
    }
    const pos = new Float32Array((n + 1) * RING * 3), idx = [];
    rings.forEach((r, i) => { const fold = leg ? 0 : clamp((r.flare - 1.12) * .22, 0, .07); for (let j = 0; j < RING; j++) { const a = j / RING * Math.PI * 2, q = r.R[j] * (1 + fold * Math.sin(a * 9 + .6)); let x = r.c[0] + Math.sin(a) * q; if (leg) x = leg * Math.max(x * leg, .002); pos.set([x, r.y, r.c[1] + Math.cos(a) * q], (i * RING + j) * 3); if (i) { const k = (j + 1) % RING, A = (i - 1) * RING; idx.push(A + j, A + RING + j, A + k, A + k, A + RING + j, A + RING + k); } } });
    const N = normalsOf(pos, idx), skin = rings.map(r => Array.from({ length: RING }, (_, j) => leg ? this.legWeights(r.y, S) : this.hangWeights(r.y, j, r.R[j])));
    if (normals) for (let j = 0; j < RING; j++) { // carry the shading over from the cloth above
      const p = [pos[j * 3], y0, pos[j * 3 + 2]]; let best = 9, at = 0; for (let k = 0; k < P.length; k += 3) { const d = (P[k] - p[0]) ** 2 + (P[k + 1] - p[1]) ** 2 + (P[k + 2] - p[2]) ** 2; if (d < best) { best = d; at = k; } }
      const last = Math.min(n, 9); for (let i = 0; i <= last; i++) { const w = 1 - smooth(0, last, i), o = (i * RING + j) * 3; let l = 0; for (let d = 0; d < 3; d++) { N[o + d] = lerp(N[o + d], normals[at + d], w); l += N[o + d] ** 2; } for (let d = 0; d < 3; d++) N[o + d] /= Math.sqrt(l) || 1; }
    }
    for (let f = 0; f < idx.length; f += 3) {
      const v = [idx[f], idx[f + 1], idx[f + 2]], js = v.map(k => k % RING), front = js.reduce((q, j) => q + Math.cos(j / RING * Math.PI * 2), 0) > 0;
      K[front ? "solid" : "rear"].push(...v.map((k, q) => { const i = Math.floor(k / RING), j = js[q], a = Math.atan2(Math.sin(j / RING * 6.28318), Math.cos(j / RING * 6.28318)), e = clamp((front ? a : (Math.PI - Math.abs(a)) * Math.sign(a || 1)) / (Math.PI / 2), -1, 1), x = lerp(e, Math.sin(a), .5), w = skin[i][j]; return K.vertex(`l${leg}${k}${front}`, [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]], [N[k * 3], N[k * 3 + 1], N[k * 3 + 2]], uv(x, rings[i].t, front), w[0], w[1]); }));
    }
    return { top: y0, low: y1, ring: y => rings[Math.round(clamp((y0 - y) / (y0 - y1)) * n)], at(y) { return this.ring(y).R; } };
  }
  legWeights(y, S) { const id = b => this.src.bones.findIndex(o => o.name === b), k = this.J["lowerleg01." + S][1], r = smooth(this.M.crotch - .02, this.J.root[1] + .04, y) * .5, t = smooth(k + .07, k - .07, y); return [[id("root"), id("upperleg01." + S), id("lowerleg01." + S), 0], [r, (1 - r) * (1 - t), (1 - r) * t, 0]]; }
  hangWeights(y, j, r) {
    const id = b => this.src.bones.findIndex(o => o.name === b), M = this.M, J = this.J, x = Math.sin(j / RING * Math.PI * 2) * r;
    const chain = [["root", J.root[1] - .02], ["spine05", J.spine05[1] + .06], ["spine03", J.spine03[1] + .07], ["spine01", J.spine01[1]]];
    if (y > chain[0][1]) { let k = 1; while (k < 3 && y > chain[k][1]) k++; const t = smooth(chain[k - 1][1], chain[k][1], y); return [[id(chain[k - 1][0]), id(chain[k][0]), 0, 0], [1 - t, t, 0, 0]]; }
    const d = .88 * smooth(chain[0][1], M.crotch - .07, y), left = smooth(-.13, .13, x);
    return [[id("root"), id("upperleg01.L"), id("upperleg01.R"), 0], [1 - d, d * left, d * (1 - left), 0]];
  }
  finish(c, K, extra = {}) { const mats = this.materials(c), m = this.skinned(K.geometry(), mats); Object.assign(m.userData, extra); this.wear_.add(m); return m; }

  top(c, ease) {
    const g = c.info, M = this.M, C = this.mesh.cloth, s = this.scale, n = C.P.length / 3, K = new Cloth(), cz = M.cz;
    const P = new Float32Array(C.P.length); ease *= s;
    const H0 = (g.torso[1] - g.torso[0]) / 2; 
    c.bareY = M.armpit + .045 * s; const topY = g.bare ? c.bareY : M.neck, tipY = g.bare ? topY : M.tip;
    // sleeves
    const sl = g.sleeves, long = sl ? (sl[0].length + sl[1].length) / 2 : 0, tEnd = c.sleeve = sl ? (long > .95 ? 1.0 : clamp(long * .78, .2, .9)) : .035, start = .0;
    const wide = sl ? (sl[0].width + sl[1].width) / 2 : .3;
    for (let i = 0; i < n; i++) {
      const k = i * 3, a = Math.abs(C.arm[i]); let p = [0, 1, 2].map(d => C.P[k + d] + C.N[k + d] * ease);
      if (a > .5) { // widen the sleeve to match the photo, easing in from the shoulder
        const q = this.arm[Math.sign(C.arm[i])].at(...p), want = wide * .168 * s * .5, f = 1 + (Math.max(1, Math.min(want / Math.max(q.l, .02), 1.9)) - 1) * smooth(.02, .3, q.t);
        p = q.c.map((v, d) => v + q.r[d] * f);
      }
      P.set(p, k);
    }
    const N = normalsOf(P, C.I), junc = M.armpit - .035 * s;
    const W0 = Math.max(...this.half(P, C.I, C.arm, junc, cz));
    const tall = this.J.head[1], length = c.kind === "dress" ? clamp(g.length * 2 * W0 * 1.1, .5, tipY - .1) : clamp(g.length * 2 * W0 * (c.kind === "outerwear" ? lerp(1.06, 1.28, smooth(1.9, 2.3, g.length)) : 1.06), .24, c.kind === "outerwear" ? 1.15 : .8);
    const hemY = c.hemY = tipY - length, pv = y => y > tipY && !g.bare ? lerp(g.tip, g.collar, clamp((y - tipY) / (topY - tipY))) : lerp(g.bare ? g.collar + .01 : g.tip, g.hem - .006, clamp((tipY - y) / length));
    const bodyUV = (x, y, front) => {
      const q = !front && c.backInfo ? c.backInfo : g, own = front || q !== g; if (!front && own) x = -x; // a back photo is seen from behind
      const ax = Math.abs(x), inner = M.neckHalf / W0, v0 = y > tipY && !g.bare ? lerp(q.tip, q.collar, clamp((y - tipY) / (topY - tipY))) : lerp(g.bare ? q.collar + .01 : q.tip, q.hem - .006, clamp((tipY - y) / length));
      const cx = (q.torso[0] + q.torso[1]) / 2, H0 = (q.torso[1] - q.torso[0]) / 2, nh = x < 0 ? cx - q.neck[0] : q.neck[1] - cx, [lo, hi] = q.width(v0), c0 = (lo + hi) / 2, H = (hi - lo) / 2;
      if (!own) { // without one, repeat the plainest patch of cloth
        const [u0, v1, u2, v2] = q.plain, fold = z => Math.abs(((z % 2) + 2) % 2 - 1), cell = (u2 - u0) / (2 * H0) * 2 * W0 * 1.15; return [lerp(u0, u2, fold(x * 1.5 * W0 / cell)), lerp(v1, v2, fold(y / cell))];
      }
      const neck = cx + Math.sign(x) * (ax < inner ? ax / inner * nh : lerp(nh, H0 * .9, (ax - inner) / (1 - inner))), u = lerp(c0 + x * H * .86, neck, g.bare ? 0 : smooth(junc + .03, tipY - .02, y));
      return [u, front && ax <= inner * 1.05 ? v0 : Math.max(v0, q.top(u) + .02)]; // keep shoulders inside the cloth
    };
    for (let i = 0; i < C.I.length; i += 3) {
      const v = [C.I[i], C.I[i + 1], C.I[i + 2]], a = (C.arm[v[0]] + C.arm[v[1]] + C.arm[v[2]]) / 3, arm = Math.abs(a) > .5;
      const ps = v.map(j => [P[j * 3], P[j * 3 + 1], P[j * 3 + 2]]);
      if (arm) {
        const side = Math.sign(a), ax = this.arm[side], q = ps.map(p => ax.at(...p)); if (Math.min(...q.map(o => o.t)) > tEnd || (g.bare && Math.min(...ps.map(p => p[1])) > topY)) continue;
        const pic = sl?.[side > 0 ? 1 : 0];
        K.solid.push(...v.map((j, m) => {
          const o = q[m]; let p = ps[m]; if (o.t > tEnd) p = p.map((z, d) => z - o.d[d] * (o.t - tEnd) * ax.total); if (g.bare && p[1] > topY) p[1] = topY;
          return K.vertex(`a${j}`, p, [N[j * 3], N[j * 3 + 1], N[j * 3 + 2]], pic ? pic.uv(clamp((o.t - start) / tEnd, .02, .985), clamp(o.s / Math.max(o.l, .001), -1, 1)) : bodyUV(side * .97, clamp(p[1], junc, topY), false), C.si.subarray(j * 4, j * 4 + 4), C.sw.subarray(j * 4, j * 4 + 4), pic ? pic.tint(clamp(o.t / tEnd)).map(v => lerp(v, 1 + (v - 1) * .45, smooth(.1, .5, o.t))) : undefined);
        })); continue;
      }
      const ys = ps.map(p => p[1]); if (Math.max(...ys) < junc || Math.min(...ys) > topY) continue;
      const mz = (N[v[0] * 3 + 2] + N[v[1] * 3 + 2] + N[v[2] * 3 + 2]) / 3, front = mz > -.05 && ps.reduce((z, p) => z + p[2], 0) / 3 > cz - .035 * s;
      const nearNeck = front && !g.bare && ps.every(p => Math.abs(p[0]) < M.neckHalf * 1.35);
      K[nearNeck ? "cut" : front ? "solid" : "rear"].push(...v.map((j, m) => {
        const p = ps[m]; p[1] = clamp(p[1], junc, topY); const an = Math.atan2(p[0], Math.abs(p[2] - cz)), x = clamp(lerp(lerp(an / (Math.PI / 2), Math.sin(an), .5), p[0] / W0, smooth(junc + .02, tipY - .05, p[1])), -1, 1);
        return K.vertex(`t${j}${front}`, p, [N[j * 3], N[j * 3 + 1], N[j * 3 + 2]], bodyUV(x, p[1], front), C.si.subarray(j * 4, j * 4 + 4), C.sw.subarray(j * 4, j * 4 + 4));
      }));
    }
    const k = W0 / H0;
    const ring = this.loft(K, P, C.arm, junc + .003, Math.min(hemY, junc - .05), t => { const [lo, hi] = g.width(pv(lerp(junc, hemY, t))); return (hi - lo) / 2 * k; }, (x, t, front) => bodyUV(x, lerp(junc, hemY, t), front), { normals: N, flare: c.kind === "dress" ? 2 : .25 });
    this.under.push(ring); this.finish(c, K);
  }
  half(P, I, arm, y, cz) { const R = this.slice(P, I, arm, y, cz); return [0, 1].map(k => Math.max(...R.map((r, j) => (k ? 1 : -1) * Math.sin(j / RING * Math.PI * 2) * r))); }

  trousers(c) {
    const g = c.info, M = this.M, C = this.mesh.cloth, s = this.scale, K = new Cloth(), P = new Float32Array(C.P.length), cz = M.cz;
    const hipY = (M.crotch + M.waist) / 2 - .02, W0 = Math.max(...this.half(C.P, C.I, C.arm, hipY, cz)) + .006, k = W0 / (g.hip / 2);
    const full = M.waist - M.ankle + .01, hemY = c.hemY = g.length > 2.15 ? M.ankle - .012 : M.waist - clamp(g.length * 2 * W0 * .95, M.waist - M.crotch + .07, full);
    const pv = y => y > M.crotch ? lerp(g.crotch, g.top + .01, clamp((y - M.crotch) / (M.waist - M.crotch))) : lerp(g.crotch, g.hem - .006, clamp((M.crotch - y) / (M.crotch - hemY)));
    for (let i = 0; i < P.length; i++) P[i] = C.P[i] + C.N[i] * .005 * s;
    const N = normalsOf(P, C.I), junc = M.crotch - .012, widths = Array.from({ length: 9 }, (_, i) => Math.max(...this.half(P, C.I, C.arm, lerp(junc, M.waist - .004, i / 8), cz))), wideAt = y => { const f = clamp((y - junc) / (M.waist - junc)) * 8, i = Math.min(7, Math.floor(f)); return lerp(widths[i], widths[i + 1], f - i); };
    for (let i = 0; i < C.I.length; i += 3) {
      const v = [C.I[i], C.I[i + 1], C.I[i + 2]]; if (Math.abs(C.arm[v[0]]) > .3) continue;
      const ps = v.map(j => [P[j * 3], P[j * 3 + 1], P[j * 3 + 2]]), ys = ps.map(p => p[1]); if (Math.min(...ys) > M.waist || Math.max(...ys) < junc) continue;
      const front = N[v[0] * 3 + 2] + N[v[1] * 3 + 2] + N[v[2] * 3 + 2] > 0;
      K.solid.push(...v.map((j, m) => {
        const p = ps[m]; p[1] = clamp(p[1], junc, M.waist); const vv = Math.min(pv(p[1]), g.crotch - .045), [lo, hi] = g.width(vv), x = clamp(p[0] / wideAt(p[1]), -1, 1), H = (hi - lo) / 2;
        return K.vertex(`p${j}${front}`, p, [N[j * 3], N[j * 3 + 1], N[j * 3 + 2]], [(hi + lo) / 2 + (front ? x : Math.sign(x || 1) * (.2 + .74 * Math.abs(x))) * H * .95, vv], C.si.subarray(j * 4, j * 4 + 4), C.sw.subarray(j * 4, j * 4 + 4));
      }));
    }
    const legs = {}; for (const side of [1, -1]) {
      const run = t => g.leg[side > 0 ? 1 : 0](Math.max(pv(lerp(junc, hemY, t)), g.crotch + .03));
      legs[side] = this.loft(K, P, C.arm, junc + .003, hemY, t => { const [lo, hi] = run(t); return (hi - lo) / 2 * k * .97; }, (x, t) => { const [lo, hi] = run(t); return [(lo + hi) / 2 + x * (hi - lo) / 2 * .92, pv(lerp(junc, hemY, t))]; }, { leg: side, normals: N });
    }
    this.finish(c, K);
    this.under.push({ top: M.waist, low: hemY, at: y => {
      if (y > junc) return this.slice(P, C.I, C.arm, y, cz);
      const R = new Float32Array(RING).fill(.05); // outline of both legs together
      for (const side of [1, -1]) { const g = legs[side].ring(y); g.R.forEach((r, j) => { const a = j / RING * Math.PI * 2, x = g.c[0] + Math.sin(a) * r, z = g.c[1] + Math.cos(a) * r - cz, q = Math.round(Math.atan2(x, z) / (Math.PI * 2) * RING + RING) % RING; for (const o of [0, 1, RING - 1]) R[(q + o) % RING] = Math.max(R[(q + o) % RING], Math.hypot(x, z)); }); }
      return R;
    } });
  }
  skirt(c) {
    const g = c.info, M = this.M, C = this.mesh.cloth, K = new Cloth(), P = Float32Array.from(C.P, (v, i) => v + C.N[i] * .005 * this.scale), cz = M.cz;
    const W = Math.max(...this.half(P, C.I, C.arm, M.waist, cz)), [lo, hi] = g.width(g.top + .02), k = W / ((hi - lo) / 2);
    const len = clamp((g.hem - g.top) * c.img.height / c.img.width * k * 1.08, .26, M.waist - .12), hemY = c.hemY = M.waist - len, pv = t => lerp(g.top + .012, g.hem - .012, t);
    const ring = this.loft(K, P, C.arm, M.waist, hemY, t => { const [a, b] = g.width(pv(t)); return (b - a) / 2 * k; }, (x, t, front) => { const [a, b] = g.width(pv(t)); return [(a + b) / 2 + (front ? x : -x) * (b - a) / 2 * .95, pv(t)]; });
    this.under.push(ring); this.finish(c, K);
  }
  shoes(c) {
    const B = this.mesh.body, s = this.scale, boot = c.info.boot, x = document.createElement("canvas"); x.width = x.height = 24; const q = x.getContext("2d", { willReadFrequently: true }); q.drawImage(c.img, 0, 0, 24, 24);
    const d = q.getImageData(0, 0, 24, 24).data, tone = (a, b) => { const r = []; for (let y = a; y < b; y++) for (let i = 0; i < 24; i++) { const k = (y * 24 + i) * 4; if (d[k + 3] > 200) r.push([d[k], d[k + 1], d[k + 2]]); } r.sort((m, n) => m[0] + m[1] + m[2] - n[0] - n[1] - n[2]); const v = r[r.length >> 1] ?? [90, 90, 90]; return new T.Color(`rgb(${v})`); };
    const upper = tone(4, 18), sole = boot ? upper.clone().multiplyScalar(.55) : tone(20, 24).lerp(new T.Color("#f4f2ee"), .35), lift = .018; this.lift = lift;
    const leather = new T.MeshPhysicalMaterial({ color: upper, roughness: .42, clearcoat: .25, clearcoatRoughness: .4 }), rubber = new T.MeshStandardMaterial({ color: sole, roughness: .8 });
    for (const S of ["L", "R"]) {
      const side = S === "L" ? 1 : -1, bone = this.src.bones.findIndex(b => b.name === "foot." + S), pts = []; for (let i = 0; i < B.P.length; i += 3) if (B.P[i] * side > 0 && B.P[i + 1] < .12 * s) pts.push([B.P[i], B.P[i + 1], B.P[i + 2]]);
      const low = pts.filter(p => p[1] < .07 * s), z0 = Math.min(...low.map(p => p[2])) - .006, z1 = Math.max(...low.map(p => p[2])) + .012, n = 22, A = 20, ring = [], flat = [];
      const near = (z, k, f) => { const r = low.filter(p => Math.abs(p[2] - z) < .016 * s).map(p => p[k]); return r.length ? f(...r) : null; };
      let px = null; for (let i = 0; i <= n; i++) {
        const t = i / n, z = lerp(z0, z1, t), zz = clamp(z, z0 + .012, z1 - .03 * s), a = near(zz, 0, Math.min), b = near(zz, 0, Math.max); if (a !== null) px = [a, b];
        const end = Math.sqrt(clamp(Math.min((t + .012) / .1, (1.012 - t) / .2))), c0 = (px[0] + px[1]) / 2, w = ((px[1] - px[0]) / 2 + .0055 * s) * end, h = lerp(.088, .036, smooth(.34, .74, t)) * s * Math.sqrt(clamp((1.02 - t) / .1)) ;
        ring.push({ z, c0, w, h }); flat.push(w);
      }
      const build = (fn, rows, mat) => { const pos = [], idx = []; ring.forEach((r, i) => { for (let j = 0; j < rows; j++) { pos.push(...fn(r, j / rows, i)); if (i) { const a = (i - 1) * rows + j, b = (i - 1) * rows + (j + 1) % rows, e = i * rows + j, f = i * rows + (j + 1) % rows; idx.push(a, b, e, b, f, e); } } });
        for (const i of [0, n]) { const r = ring[i], m = pos.length / 3; pos.push(r.c0, r.h * .3, r.z); for (let j = 0; j < rows; j++) { const a = i * rows + j, b = i * rows + (j + 1) % rows; idx.push(...(i ? [m, a, b] : [m, b, a])); } }
        const P = new Float32Array(pos), cnt = P.length / 3, m = this.skinned(this.raw({ si: new Uint8Array(cnt * 4).fill(bone), sw: Float32Array.from({ length: cnt * 4 }, (_, i) => i % 4 ? 0 : 1) }, P, idx), mat); mat.side = T.DoubleSide; this.wear_.add(m); };
      build((r, u) => { const a = u * Math.PI * 2, x0 = Math.cos(a), y = Math.sin(a); return [r.c0 + Math.sign(x0) * Math.abs(x0) ** .8 * r.w, y > 0 ? y ** .75 * r.h : y * .004, r.z]; }, A, leather);
      build((r, u) => { const a = u * Math.PI * 2, x0 = Math.cos(a), y = Math.sin(a); return [r.c0 + Math.sign(x0) * Math.abs(x0) ** .35 * (r.w + .003), y > 0 ? .012 * Math.abs(y) ** .4 : -lift * Math.abs(y) ** .4, r.z]; }, A, rubber);
      if (boot) {
        const C = this.mesh.cloth, over = this.clothes.find(o => (o.kind === "bottom" && o.info.legs)), topY = Math.min(clamp(.1 + (c.info.ratio - 1) * .42, .16, .42) * s, over ? .15 * s : 9), keep = [], P = Float32Array.from(C.P, (v, i) => v + C.N[i] * .011 * s);
        for (let i = 0; i < C.I.length; i += 3) { const v = [0, 1, 2].map(k => C.I[i + k]); if (v.every(j => P[j * 3 + 1] < topY + .02 && P[j * 3 + 1] > .05 && P[j * 3] * side > 0)) keep.push(...v); }
        for (let i = 1; i < P.length; i += 3) P[i] = Math.min(P[i], topY);
        this.wear_.add(this.skinned(this.raw(C, P, keep), leather));
      }
    }
  }
  hang(c) {
    const h = .27, w = h * c.img.width / c.img.height, k = Math.min(1, .32 / w); this.bag = new T.Group();
    for (let i = -2; i <= 2; i++) { const m = new T.Mesh(new T.PlaneGeometry(w * k, h * k), new T.MeshStandardMaterial({ map: c.map, alphaTest: .5, roughness: .55, side: T.DoubleSide })); const uv = m.geometry.attributes.uv; for (let j = 0; j < uv.count; j++) uv.setY(j, 1 - uv.getY(j)); m.position.set(0, -h * k / 2 + .012, i * .006); m.castShadow = true; this.bag.add(m); }
    this.wear_.add(this.bag);
  }

  // ---------- motion ----------
  pose(t, dt) {
    const b = this.bone, w = this.walkMix = clamp(this.walkMix + (this.mode === "walk" ? dt : -dt) * 2.2), breathe = Math.sin(t * 1.55), sway = Math.sin(t * .55), ph = t * 5.1, st = 1 - w, calm = this.calm ? 0 : 1;
    this.bones.forEach((o, i) => { o.position.copy(this.rest[i]); o.rotation.set(0, 0, 0); });
    const wide = this.clothes.some(c => c.kind === "outerwear") ? .05 : 0, br = breathe * calm, sw = sway * calm;
    b.root.position.x += sw * .011 * st; b.root.rotation.z = sw * .014 * st; b.root.rotation.y = Math.sin(ph) * .07 * w;
    b.spine05.rotation.z = -sw * .018 * st; b.spine03.rotation.set(.012 * br, -Math.sin(ph) * .05 * w, -sw * .012 * st); b.spine01.rotation.x = -.014 * br + .02 * w; b.spine01.rotation.y = -Math.sin(ph) * .07 * w;
    b.neck01.rotation.x = .01 * br; b.head.rotation.set(.02 + .015 * Math.sin(t * .8) * calm, .1 * Math.sin(t * .37) * st * calm, .025 * Math.sin(t * .5) * st * calm);
    for (const [S, q] of [["L", 1], ["R", -1]]) {
      const swing = Math.sin(ph) * q, lift = Math.max(0, Math.cos(ph) * q);
      b["clavicle." + S].rotation.z = -.05 * q + .012 * br * q;
      b["upperarm01." + S].rotation.set(.1 * st + swing * .32 * w, 0, (-.47 + wide + .012 * br) * q);
      const e = this.J["lowerarm01." + S], h = this.J["wrist." + S], across = (this.axisV ??= new T.Vector3()).set(Math.abs(e[1] - h[1]), (h[0] - e[0]), 0).normalize();
      b["lowerarm01." + S].quaternion.setFromAxisAngle(across, .1 * st - (.14 + .22 * Math.max(0, -swing)) * w); // elbows bend forwards
      b["wrist." + S].rotation.set(.1, 0, .1 * q);
      const inward = -.072 * q; // bring the feet together
      b["upperleg01." + S].rotation.set(-swing * .42 * w, 0, inward - sw * .014 * st); b["lowerleg01." + S].rotation.set((.06 + lift * .85) * w, 0, 0);
      b["foot." + S].rotation.set((swing * .3 - lift * .25) * w, .06 * q, -inward);
    }
    this.root.position.y = 0; this.root.updateMatrixWorld(true);
    const v = this.v ??= new T.Vector3(), low = Math.min(...["L", "R"].map(S => b["foot." + S].getWorldPosition(v).y - this.J["foot." + S][1]));
    this.root.position.y = -low + (this.lift || 0);
  }
  frame() {
    this.timer.update(); const dt = Math.min(this.timer.getDelta(), .05); this.time += dt;
    if (!this.canvas.isConnected || this.canvas.offsetParent === null) return;
    if (this.velocity) { this.velocity *= .93; if (Math.abs(this.velocity) > 2e-4) this.yaw += this.velocity * .6; else this.velocity = 0; }
    let extra = 0;
    if (this.spin) { // turn once; clothes change while the back is turned
      this.spin += dt / 1.15; if (this.pending && this.spin >= .46) { this.pending(); this.pending = null; }
      if (this.spin >= 1) this.spin = 0; else extra = smooth(0, 1, this.spin) * Math.PI * 2;
    }
    this.root.rotation.y = this.yaw + extra; this.pose(this.time, dt);
    if (this.bag) { this.root.updateMatrixWorld(true); const p = this.bone["wrist.R"].getWorldPosition(new T.Vector3()); this.root.worldToLocal(p); this.bag.position.set(p.x + .01, p.y - .075 * this.scale, p.z + .045); this.bag.rotation.set(0, -.45, Math.sin(this.time * 5.1) * .06 * this.walkMix); }
    this.renderer.render(this.scene, this.camera);
  }
}
