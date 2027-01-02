// Cut-outs and garment detection on the device, off the main thread.
// Same results in the same shape as closet/vision.py, with smaller models:
// u2netp finds the subject; MediaPipe's finds clothes, skin and hair, and the body's joints.
import * as ort from "onnxruntime-web/wasm";
import { FilesetResolver, ImageSegmenter, PoseLandmarker } from "@mediapipe/tasks-vision";
import { dominantColors, gap, hexLab, lab } from "./color.js";

const MAX_SIDE = 1280, MODELS = new URL("models/", self.location.href).href;
const CLOTHES = 4, EXTRAS = 5; // 1 hair, 2 body skin, 3 face
const NO_MODEL = "The photo tools aren't on this device yet. Connect to the internet once and try again.";
const canvas = (w, h) => { const c = new OffscreenCanvas(w, h); return [c, c.getContext("2d", { willReadFrequently: true })]; };
const once = fn => { let p; return () => p ??= fn().catch(e => { p = null; console.error(e); throw new Error(NO_MODEL); }); };

const subjectModel = once(() => { ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = { mjs: `${MODELS}ort.js`, wasm: `${MODELS}ort.wasm` }; return ort.InferenceSession.create(`${MODELS}u2netp.onnx`, { executionProviders: ["wasm"] }); });
const bodyModels = once(async () => {
  const files = await FilesetResolver.forVisionTasks(MODELS.slice(0, -1), true), base = f => ({ baseOptions: { modelAssetPath: MODELS + f, delegate: "CPU" }, runningMode: "IMAGE" });
  // MediaPipe forgets its engine after the first model, and a second import doesn't bring it back.
  await import(files.wasmLoaderPath); const engine = self.ModuleFactory; Object.defineProperty(self, "ModuleFactory", { get: () => engine, set() {}, configurable: true });
  return [await ImageSegmenter.createFromOptions(files, { ...base("clothes.tflite"), outputCategoryMask: true, outputConfidenceMasks: false }), await PoseLandmarker.createFromOptions(files, { ...base("pose.task"), numPoses: 1 })];
});

async function load(blob) {
  let bitmap; try { bitmap = await createImageBitmap(blob); } catch { throw new Error("That file isn't a photo we can read. Use JPG, PNG or WebP."); }
  const k = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height)), w = Math.max(1, Math.round(bitmap.width * k)), h = Math.max(1, Math.round(bitmap.height * k)), [c, x] = canvas(w, h);
  x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.imageSmoothingQuality = "high"; x.drawImage(bitmap, 0, 0, w, h); bitmap.close();
  return { c, w, h, px: x.getImageData(0, 0, w, h).data };
}
// WebP where the system can write it (not on iPhone), otherwise the nearest format.
async function encode(c, clear) {
  const webp = await c.convertToBlob({ type: "image/webp", quality: .88 });
  return webp.type === "image/webp" ? webp : c.convertToBlob(clear ? { type: "image/png" } : { type: "image/jpeg", quality: .9 });
}

// ---------- mask helpers. Masks are Float32Array or Uint8Array, one value per pixel ----------
function spread(a, w, h, r, pick) { // largest or smallest value within r, rows then columns
  const line = (src, n, m, step, hop) => {
    const out = src.slice();
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) { let v = src[j * hop + i * step]; for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) v = pick(v, src[j * hop + k * step]); out[j * hop + i * step] = v; }
    return out;
  };
  return line(line(a, w, h, 1, w), h, w, w, 1);
}
const grow = (a, w, h, r) => spread(a, w, h, r, (x, y) => x > y ? x : y), shrink = (a, w, h, r) => spread(a, w, h, r, (x, y) => x < y ? x : y);
function soften(a, w, h) { // light 3x3 blur, twice
  for (let n = 0; n < 2; n++) { const src = a; a = src.slice(); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; a[i] = (src[i] * 4 + (src[i - 1] + src[i + 1] + src[i - w] + src[i + w]) * 2 + src[i - w - 1] + src[i - w + 1] + src[i + w - 1] + src[i + w + 1]) / 16; } }
  return a;
}
function majority(a, w, h) { // 5x5 median of a 0/1 mask
  const out = a.slice();
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) { let n = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) n += a[(y + j) * w + x + i]; out[y * w + x] = +(n > 12); }
  return out;
}
function flood(open, w, h, starts) { // everything reachable from the starts through open pixels
  const seen = new Uint8Array(w * h), todo = starts.filter(i => open[i]); todo.forEach(i => { seen[i] = 1; });
  while (todo.length) { const i = todo.pop(), x = i % w; for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < seen.length && open[j] && !seen[j]) { seen[j] = 1; todo.push(j); } }
  return seen;
}
const mean = a => { let s = 0; for (const v of a) s += v; return s / a.length; };
function bounds(m, w, over = .5) { let x0 = w, y0 = Infinity, x1 = -1, y1 = -1; for (let i = 0; i < m.length; i++) if (m[i] > over) { const x = i % w, y = i / w | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = y; } return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1]; }
function coloursWhere({ px }, test) { // thinned out evenly, as dominantColors only samples
  const at = []; for (let i = 0; i < px.length / 4; i++) if (test(i)) at.push(i);
  const step = Math.max(1, at.length / 12000), out = []; for (let n = 0; n < at.length; n += step) { const j = at[n | 0] * 4; out.push(px[j], px[j + 1], px[j + 2]); } return out;
}

// ---------- the subject ----------
async function subject(photo) {
  if (photo.subject) return photo.subject;
  const model = await subjectModel(), n = 320, [c, x] = canvas(n, n); x.imageSmoothingQuality = "high"; x.drawImage(photo.c, 0, 0, n, n);
  const d = x.getImageData(0, 0, n, n).data, input = new Float32Array(3 * n * n); let top = 1; for (let i = 0; i < d.length; i++) if (i % 4 < 3 && d[i] > top) top = d[i];
  for (let k = 0; k < 3; k++) for (let i = 0; i < n * n; i++) input[k * n * n + i] = (d[i * 4 + k] / top - [.485, .456, .406][k]) / [.229, .224, .225][k];
  const r = (await model.run({ [model.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, n, n]) }))[model.outputNames[0]].data;
  let lo = Infinity, hi = -Infinity; for (const v of r) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const id = x.createImageData(n, n); for (let i = 0; i < n * n; i++) { id.data[i * 4] = (r[i] - lo) / Math.max(hi - lo, 1e-6) * 255; id.data[i * 4 + 3] = 255; } x.putImageData(id, 0, 0);
  const [, big] = canvas(photo.w, photo.h); big.imageSmoothingQuality = "high"; big.drawImage(c, 0, 0, photo.w, photo.h);
  const full = big.getImageData(0, 0, photo.w, photo.h).data, mask = new Float32Array(photo.w * photo.h); for (let i = 0; i < mask.length; i++) mask[i] = full[i * 4] / 255;
  return photo.subject = mask;
}

// On a plain backdrop, trim halos and open gaps the model filled in.
function refine({ px, w, h }, mask) {
  const n = w * h, out = []; let solid = 0; for (let i = 0; i < n; i++) { if (mask[i] < .1) out.push(i); if (mask[i] > .9) solid++; }
  if (out.length < n * .05 || !solid) return mask;
  const sample = out.filter((_, i) => i % Math.ceil(out.length / 8000) === 0).map(i => lab(px[i * 4], px[i * 4 + 1], px[i * 4 + 2])), mid = d => sample.map(l => l[d]).sort((a, b) => a - b)[sample.length >> 1], back = [mid(0), mid(1), mid(2)];
  if (sample.map(l => gap(l, back)).sort((a, b) => a - b)[Math.floor(sample.length * .8)] > 9) return mask; // patterned or busy backdrop
  const far = new Float32Array(n), alike = new Uint8Array(n); let same = 0;
  for (let i = 0; i < n; i++) { far[i] = gap(lab(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]), back); if (far[i] < 9 && mask[i] > .5) { alike[i] = 1; same++; } }
  // A gap such as the inside of a bag handle: one solid patch, closed in by the piece.
  const core = shrink(alike, w, h, 7), patch = []; for (let i = 0; i < n; i++) if (core[i]) patch.push(i);
  let closed = same > 0 && patch.length > .4 * same;
  if (closed) { // can the backdrop be reached from the patch without crossing the piece?
    const near = grow(Uint8Array.from(mask, v => +(v < .1)), w, h, 6), from = flood(alike, w, h, [patch[patch.length >> 1]]); let met = 0;
    for (let i = 0; i < n; i++) met += near[i] & from[i]; closed = met <= .02 * patch.length;
  }
  const main = dominantColors(coloursWhere({ px }, i => mask[i] > .9 && !(closed && alike[i]))).filter(c => c.share > .12);
  if (main.every(c => gap(hexLab(c.hex), back) > 24)) return mask.map((v, i) => v * Math.min(1, Math.max(0, (far[i] - 7) / 12)));
  // The piece looks like its backdrop, so only trim what touches the outside.
  const outside = flood(Uint8Array.from(far, (v, i) => +(v < 5 || mask[i] < .1)), w, h, [0, w - 1, (h - 1) * w, n - 1]);
  const keep = soften(Float32Array.from(majority(outside.map(v => 1 - v), w, h)), w, h), trimmed = mask.map((v, i) => v * keep[i]);
  return mean(trimmed) > .75 * mean(mask) ? trimmed : mask;
}
async function alone(photo) { // mask of a piece photographed on its own
  if (photo.alone) return photo.alone;
  const { w, h } = photo, mask = refine(photo, (await subject(photo)).map(v => Math.min(1, Math.max(0, (v - .3) / .4)))), whole = shrink(grow(mask, w, h, 4), w, h, 4); // close pinholes
  return photo.alone = mask.map((v, i) => Math.max(v, whole[i]));
}

// ---------- clothes on a person ----------
async function outfit(photo) {
  if (photo.outfit) return photo.outfit;
  const { c, w, h } = photo, [segmenter, poser] = await bodyModels(), joints = poser.detect(c).landmarks[0];
  const look = pic => { const r = segmenter.segment(pic), a = r.categoryMask.getAsUint8Array().slice(); r.close(); return a; };
  let labels = look(c); const around = bounds(labels, w, 0);
  if (around && (around[2] - around[0]) * (around[3] - around[1]) < .5 * w * h) { // small in the photo: look again, closer
    const mx = (around[2] - around[0]) * .12 + 8 | 0, my = (around[3] - around[1]) * .06 + 8 | 0, x0 = Math.max(0, around[0] - mx), y0 = Math.max(0, around[1] - my), cw = Math.min(w, around[2] + mx) - x0, ch = Math.min(h, around[3] + my) - y0;
    const [crop, x] = canvas(cw, ch); x.drawImage(c, -x0, -y0); const close = look(crop); labels = new Uint8Array(w * h); for (let y = 0; y < ch; y++) labels.set(close.subarray(y * cw, y * cw + cw), (y + y0) * w + x0);
  }
  const count = [0, 0, 0, 0, 0, 0]; for (const v of labels) count[v]++;
  const all = count[1] + count[2] + count[3] + count[4] + count[5], bare = (count[1] + count[2] + count[3]) / Math.max(all, 1), person = !!joints && all > .01 * w * h && bare > .03;
  let split = h, whole = false, knee = h;
  const seen = i => joints[i].visibility > .5 && joints[i].y < 1, level = (a, b) => (joints[a].y + joints[b].y) / 2 * h;
  if (person && seen(23) && seen(24)) {
    const shoulder = level(11, 12), hip = level(23, 24), tall = Math.max(hip - shoulder, h * .05); knee = seen(25) && seen(26) ? level(25, 26) : hip + tall;
    const mid = (joints[23].x + joints[24].x) / 2 * w, side = Math.max(Math.abs(joints[11].x - joints[12].x) * w * .6, tall * .25), band = Math.max(3, tall * .16 | 0);
    const tone = y => { const s = [0, 0, 0]; let n = 0; for (let j = Math.max(0, y | 0); j < Math.min(h, y + band); j += 2) for (let x = Math.max(0, mid - side | 0); x < Math.min(w, mid + side); x += 2) { const i = j * w + x; if (labels[i] !== CLOTHES) continue; const l = lab(photo.px[i * 4], photo.px[i * 4 + 1], photo.px[i * 4 + 2]); n++; for (let d = 0; d < 3; d++) s[d] += l[d]; } return n > 12 ? s.map(v => v / n) : null; };
    // The line between top and bottom is where the colour changes most around the waist.
    let best = 0; for (let y = shoulder + tall * .5; y < hip + tall * .45; y += 2) { const a = tone(y - band), b = tone(y); if (a && b && gap(a, b) > best) { best = gap(a, b); split = y; } }
    const legs = []; for (let y = hip + (knee - hip) * .6 | 0; y < Math.min(h, knee + (knee - hip) * .3); y += 3) { let runs = 0, run = 0; for (let x = 0; x < w; x++) { if (labels[y * w + x] === CLOTHES) { if (++run === Math.max(3, tall * .06 | 0)) runs++; } else run = 0; } legs.push(runs); }
    const apart = legs.length && legs.filter(r => r >= 2).length > legs.length * .5, low = labels.some((v, i) => v === CLOTHES && i > (hip + tall * .4) * w);
    if (best < 14) { if (!low) split = h; else if (apart) split = hip - tall * .1; else { whole = seen(25) && seen(26); split = h; } } // a dress needs more than the waist in view
  }
  const part = new Uint8Array(w * h); // 1 upper, 2 lower, 3 full body, 4 shoes
  for (let i = 0; i < part.length; i++) { const y = i / w; if (labels[i] === CLOTHES) part[i] = whole ? 3 : y < split ? 1 : 2; else if (labels[i] === EXTRAS && knee < h && y > knee + (knee - split) * .3) part[i] = 4; }
  return photo.outfit = { person, part };
}
const PARTS = { 1: "top", 2: "bottom", 3: "dress", 4: "shoes" }, PART_OF = { top: 1, outerwear: 1, bottom: 2, dress: 3, shoes: 4 };
const share = (part, k) => { let n = 0; for (const v of part) n += v === k; return n / part.length; };
function wornMask({ part }, category) { // a dress can be seen as a top, a skirt, or both
  const k = PART_OF[category], yes = k === 3 || (k === 1 && !part.includes(1)) ? v => v > 0 && v < 4 : v => v === k;
  return Float32Array.from(part, v => +yes(v));
}

function shape(mask, w) { // the type of a piece photographed alone, where its outline makes that clear
  const b = bounds(mask, w); if (!b) return null;
  const W = b[2] - b[0], H = b[3] - b[1], on = (x, y) => mask[(y + b[1]) * w + x + b[0]] > .5, row = at => { let n = 0; for (let x = 0; x < W; x++) n += on(x, H * at | 0); return n; }, tall = H / W;
  let filled = 0; const pair = Array.from({ length: H }, (_, y) => { let runs = 0; for (let x = 0; x < W; x++) { const v = on(x, y); filled += v; if (v && !(x && on(x - 1, y))) runs++; } return +(runs === 2); }); filled /= W * H;
  if (tall < .75) return row(.06) > .45 * W && row(.9) > row(.06) && filled > .72 ? "bottom" : "shoes";
  if (tall > 1.25 && mean(pair.slice(H * .6 | 0, H * .95 | 0)) > .7) return mean(pair.slice(0, H * .3 | 0)) > .5 ? "shoes" : "bottom";
  if (tall < 1 && row(.06) > .45 * W && filled > .72 && row(.9) > 1.15 * row(.06)) return "bottom";
  return tall > 1.9 ? "dress" : null;
}

// ---------- what the app asks for ----------
const KEEP = 2, recent = new Map(); // the last photos, so a second question is quick
async function open(key, blob) {
  let photo = recent.get(key); recent.delete(key); photo ??= await load(blob); recent.set(key, photo);
  if (recent.size > KEEP) recent.delete(recent.keys().next().value); return photo;
}
const TASKS = {
  photo: async p => ({ blob: await encode(p.c) }),
  async category(p) {
    const o = await outfit(p);
    if (o.person) { const sizes = [1, 2, 3].map(k => share(o.part, k)), best = sizes.indexOf(Math.max(...sizes)); if (sizes[best] > .01) return PARTS[best + 1]; }
    return shape(await alone(p), p.w) ?? "top";
  },
  async cutout(p, { mode, category }) {
    const { w, h, px } = p; let mask, m = mode;
    if (m === "auto") { const o = PART_OF[category] ? await outfit(p) : null; m = o?.person && mean(wornMask(o, category)) > .01 ? "garment" : "object"; }
    if (m === "none") mask = new Float32Array(w * h).fill(1);
    else if (m === "object") mask = await alone(p);
    else { const raw = wornMask(await outfit(p), category); if (mean(raw) < .005) throw new Error("No matching garment found in this photo. Try another cut-out."); mask = soften(raw, w, h); }
    const b = bounds(mask, w, .3) ?? [0, 0, w, h], firm = mask.some(v => v > .85) ? .85 : .3, colors = dominantColors(coloursWhere(p, i => mask[i] > firm));
    const id = new ImageData(new Uint8ClampedArray(px), w, h); for (let i = 0; i < mask.length; i++) id.data[i * 4 + 3] = mask[i] * 255;
    const [full, x] = canvas(w, h); x.putImageData(id, 0, 0);
    const k = Math.min(1, 1000 / Math.max(b[2] - b[0], b[3] - b[1])), [out, y] = canvas(Math.max(1, (b[2] - b[0]) * k | 0), Math.max(1, (b[3] - b[1]) * k | 0)); y.imageSmoothingQuality = "high"; y.drawImage(full, b[0], b[1], b[2] - b[0], b[3] - b[1], 0, 0, out.width, out.height);
    return { blob: await encode(out, true), colors, mode: m };
  },
  async pieces(p) {
    const { part } = await outfit(p), found = [], { w, h } = p;
    for (const k of [1, 2, 3, 4]) {
      if (share(part, k) < (k === 4 ? .002 : .006)) continue;
      const xs = new Uint32Array(w), ys = new Uint32Array(h); let n = 0; part.forEach((v, i) => { if (v === k) { xs[i % w]++; ys[i / w | 0]++; n++; } });
      const edge = (a, q) => { let s = 0; for (let i = 0; i < a.length; i++) if ((s += a[i]) >= q * n) return i; return a.length; }; // trims stray pixels
      found.push({ category: PARTS[k], box: [edge(xs, .01) / w, edge(ys, .01) / h, edge(xs, .99) / w, edge(ys, .99) / h].map(v => Math.round(v * 1e4) / 1e4), colors: dominantColors(coloursWhere(p, i => part[i] === k)) });
    }
    return found;
  },
  async colours(p, { box: [x0, y0, x1, y1] }) { // a hand-marked area, favouring the subject over the background
    const dx = (x1 - x0) * .1, dy = (y1 - y0) * .1, l = (x0 + dx) * p.w | 0, t = (y0 + dy) * p.h | 0, r = Math.max(l + 1, (x1 - dx) * p.w | 0), b = Math.max(t + 1, (y1 - dy) * p.h | 0), mask = await subject(p);
    const inside = i => { const x = i % p.w, y = i / p.w | 0; return x >= l && x < r && y >= t && y < b; }, main = coloursWhere(p, i => inside(i) && mask[i] > .5);
    let on = 0; for (let y = t; y < b; y++) for (let x = l; x < r; x++) on += mask[y * p.w + x] > .5;
    return dominantColors(on > .15 * (r - l) * (b - t) ? main : coloursWhere(p, inside));
  },
};
let queue = Promise.resolve();
self.onmessage = ({ data: { id, task, key, blob, options } }) => {
  queue = queue.then(async () => {
    try { self.postMessage({ id, result: await TASKS[task](await open(key, blob), options ?? {}) }); } catch (e) { self.postMessage({ id, error: e.message || "That photo couldn't be read." }); }
  });
};
