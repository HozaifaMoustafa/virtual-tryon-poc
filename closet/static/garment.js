// Reads the shape of a garment from its cut-out photo: where the torso, sleeves,
// legs and hem are. All results are fractions of the picture (0..1, y down).

const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

function maskOf(img) {
  const W = 200, H = Math.max(40, Math.min(600, Math.round(W * img.height / img.width)));
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, W, H);
  const d = x.getImageData(0, 0, W, H).data, m = new Uint8Array(W * H);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] > 120 ? 1 : 0;
  const rows = [];
  for (let y = 0; y < H; y++) {
    const runs = []; let a = -1;
    for (let u = 0; u <= W; u++) {
      const on = u < W && m[y * W + u];
      if (on && a < 0) a = u;
      if (!on && a >= 0) { const last = runs.at(-1); if (last && a - last[1] <= 2) last[1] = u; else runs.push([a, u]); a = -1; }
    }
    rows.push(runs.filter(r => r[1] - r[0] >= 5));
  }
  const top = new Array(W).fill(H);
  for (let u = 0; u < W; u++) for (let y = 0; y < H; y++) if (m[y * W + u]) { top[u] = y; break; }
  return { W, H, m, d, rows, top, lo: y => rows[y]?.[0]?.[0] ?? null, hi: y => rows[y]?.at(-1)?.[1] ?? null };
}

// Fill gaps in a per-row table of [lo, hi] and smooth it a little.
function table(raw, n) {
  const t = Array.from({ length: n }, (_, i) => raw[i] ?? null), known = t.map((v, i) => v ? i : -1).filter(i => i >= 0);
  for (let i = 0; i < n; i++) if (!t[i]) {
    const b = known.find(k => k > i), a = known.findLast(k => k < i);
    t[i] = a === undefined ? t[b] ?? [0, 1] : b === undefined ? t[a] : [0, 1].map(k => t[a][k] + (t[b][k] - t[a][k]) * (i - a) / (b - a));
  }
  const r = Math.max(1, Math.round(n * .028)), near = (a, i, k) => a.slice(Math.max(0, i - r), i + r + 1).map(v => v[k]);
  const m = t.map((_, i) => [0, 1].map(k => median(near(t, i, k))));
  return m.map((_, i) => [0, 1].map(k => { const v = near(m, i, k); return v.reduce((a, b) => a + b) / v.length; }));
}
const sampler = (t, n) => v => { const f = Math.min(Math.max(v, 0), 1) * (n - 1), i = Math.floor(f), j = Math.min(i + 1, n - 1); return [0, 1].map(k => t[i][k] + (t[j][k] - t[i][k]) * (f - i)); };

export function readTop(img) {
  const g = maskOf(img), { W, H, rows } = g;
  const bottom = rows.findLastIndex(r => r.some(x => x[1] - x[0] > W * .12));
  const centre = r => r.reduce((a, b) => Math.abs(b[0] + b[1] - W) * 1 - (b[1] - b[0]) < Math.abs(a[0] + a[1] - W) - (a[1] - a[0]) ? b : a);
  const low = [], split = [];
  for (let y = Math.round(H * .35); y < bottom; y++) {
    if (rows[y].length === 2) { // only one sleeve hangs clear: assume the other side mirrors it
      const [a, b] = rows[y], wa = a[1] - a[0], wb = b[1] - b[0];
      if (wa < wb * .4) rows[y] = [a, [b[0], W - b[0]], [W - a[1], W - a[0]]]; else if (wb < wa * .4) rows[y] = [[W - b[1], W - b[0]], [W - a[1], a[1]], b];
    }
    if (rows[y].length >= 3) split.push(y);
    if (y > H * .72 && y < bottom - 2 && rows[y].length) low.push(y);
  }
  let widest = 0; for (let y = 0; y < bottom; y++) widest = Math.max(widest, (g.hi(y) ?? 0) - (g.lo(y) ?? 0));
  let torso;
  const gaps = split.length > H * .03;
  if (gaps) torso = [0, 1].map(k => median(split.map(y => centre(rows[y])[k])));
  else {
    const c = low.map(y => centre(rows[y])), w = median(c.map(r => r[1] - r[0]));
    const mid = [0, 1].map(k => median(c.map(r => r[k])));
    // Long sleeves lying against the body read as one wide shape.
    torso = w > widest * .88 && widest / H > .8 ? [mid[0] + w * .19, mid[1] - w * .19] : mid;
    if (w < widest * .6 && H > W * 1.3) torso = [W / 2 - widest * .3, W / 2 + widest * .3];
  }
  const [tl, tr] = torso, tw = tr - tl, mid = (tl + tr) / 2;
  let hem = bottom; while (hem > H * .4 && !rows[hem].some(r => r[0] < mid && r[1] > mid && r[1] - r[0] > tw * .8)) hem--;
  const collar = Math.max(1, rows.findIndex(r => r.some(q => q[1] - q[0] > tw * .15))), cr = [g.lo(collar + 2) ?? tl, g.hi(collar + 2) ?? tr];
  const at = k => { const q = [-1, 1].map(o => g.top[Math.round(Math.min(W - 1, Math.max(0, mid + o * k * tw)))]); return Math.max(...q.map(v => Math.min(v, H))) ; };
  // Strapless or off-shoulder: the top edge runs level instead of sloping from the neck.
  const dip = g.top[Math.round(mid)] - Math.min(...g.top.slice(Math.round(tl), Math.round(tr)));
  const bare = at(.42) - at(.2) < tw * .03 && dip < tw * .12;
  let tip = rows.findIndex((r, y) => r.length && g.lo(y) <= tl + tw * .05 && g.hi(y) >= tr - tw * .05);
  if (tip < 0 || tip > H * .45) tip = Math.round(H * .15);
  const armpit = gaps ? Math.min(split[0], Math.round(H * .6)) : Math.round(tip + Math.min(tw * .5, H * .3));
  // A hood stands above the shoulders; start at the neck instead.
  const neckTop = tip > H * .2 && !bare ? tip - H * .1 : collar;
  const nr = [0, 1].map(k => Math.min(tr - tw * .12, Math.max(tl + tw * .12, [g.lo, g.hi][k](Math.round(neckTop) + 3) ?? cr[k])));

  const sleeve = side => {
    const px = [], ox = side < 0 ? tl : tr;
    for (let y = tip; y <= bottom; y++) {
      const c = y > armpit && rows[y].length > 1 ? centre(rows[y]) : null; // below the armpit, only what hangs clear of the body
      if (gaps && y > armpit && !c) continue;
      for (const r of rows[y]) if (r !== c) for (let u = r[0]; u < r[1]; u++) if (side < 0 ? u < tl : u > tr) px.push([u - ox, y - tip - tw * .1]);
    }
    if (px.length < W * H * .018) return null;
    let sx = 0, sy = 0; for (const [a, b] of px) { sx += a; sy += b; }
    const L = Math.hypot(sx, sy), d = [sx / L, sy / L], out = side < 0 ? [-d[1], d[0]] : [d[1], -d[0]];
    const len = Math.max(...px.map(([a, b]) => a * d[0] + b * d[1])) * .985, N = 24, bins = new Array(N).fill(null);
    for (const [a, b] of px) {
      const i = Math.floor((a * d[0] + b * d[1]) / len * N), s = a * out[0] + b * out[1];
      if (i < 0 || i >= N) continue;
      bins[i] = bins[i] ? [Math.min(bins[i][0], s), Math.max(bins[i][1], s)] : [s, s];
    }
    const at = sampler(table(bins, N), N), origin = [ox, tip + tw * .1];
    const widths = bins.slice(8, 20).filter(Boolean).map(b => b[1] - b[0]);
    return { length: len / tw, width: (widths.length ? median(widths) : tw * .35) / tw,
      uv(t, s) { const [lo, hi] = at(t), q = lo + (hi - lo) * (.5 + s * .35); return [(origin[0] + d[0] * len * t + out[0] * q) / W, (origin[1] + d[1] * len * t + out[1] * q) / H]; } };
  };
  const cuffs = gaps ? split.at(-1) : 0;
  const body = table(rows.map((r, y) => {
    if (y < armpit) return [tl, tr];
    if (y > hem || (y < cuffs && r.length < 3)) return null; // a sleeve is touching the body here
    const c = r.length ? centre(r) : null;
    return c && c[0] < mid && c[1] > mid ? c : null;
  }), H);
  // The calmest square of cloth, used for the back when there is no back photo.
  const side = Math.max(8, Math.round(tw * .26)); let plain = null, best = Infinity;
  for (let y = Math.round(tip + tw * .2); y + side < hem; y += 3) for (let u = Math.round(tl + tw * .06); u + side < tr - tw * .06; u += 3) {
    let n = 0, a = [0, 0, 0], q = [0, 0, 0], miss = 0;
    for (let j = 0; j < side; j += 2) for (let i = 0; i < side; i += 2) { const o = (y + j) * W + u + i; n++; if (!g.m[o]) miss++; for (let k = 0; k < 3; k++) { const z = g.d[o * 4 + k]; a[k] += z; q[k] += z * z; } }
    const v = q.reduce((t, z, k) => t + z / n - (a[k] / n) ** 2, 0) + miss * 1e4; if (v < best) { best = v; plain = [u / W, y / H, (u + side) / W, (y + side) / H]; }
  }
  plain ??= [(mid - tw * .15) / W, (tip + tw * .3) / H, (mid + tw * .15) / W, (tip + tw * .6) / H];
  // Average cloth colour (linear) in a small patch, to even out studio lighting between parts.
  const colour = (u0, v0, r) => { const a = [0, 0, 0]; let n = 0; for (let y = Math.round(v0 * H) - r; y <= v0 * H + r; y++) for (let u = Math.round(u0 * W) - r; u <= u0 * W + r; u++) if (u >= 0 && u < W && y >= 0 && y < H && g.m[y * W + u]) { n++; for (let k = 0; k < 3; k++) a[k] += (g.d[(y * W + u) * 4 + k] / 255) ** 2.2; } return n ? a.map(v => v / n) : null; };
  const cloth = colour((plain[0] + plain[2]) / 2, (plain[1] + plain[3]) / 2, side >> 1) ?? [1, 1, 1];
  const shade = s => { const t = Array.from({ length: 11 }, (_, i) => { const c = colour(...s.uv(i / 10, 0), Math.max(3, Math.round(tw * .07))); return c ? c.map((v, k) => Math.min(1.7, Math.max(.6, cloth[k] / Math.max(v, .004)))) : [1, 1, 1]; }); return v => { const f = Math.min(Math.max(v, 0), 1) * 10, i = Math.min(9, Math.floor(f)); return [0, 1, 2].map(k => t[i][k] + (t[i + 1][k] - t[i][k]) * (f - i)); }; };
  const sl = sleeve(-1), sr = sleeve(1); for (const s of [sl, sr]) if (s) s.tint = shade(s);
  return { bare, plain, torso: [tl / W, tr / W], neck: [nr[0] / W, nr[1] / W], collar: neckTop / H, tip: tip / H, armpit: armpit / H, hem: hem / H,
    length: (hem - (bare ? collar : tip)) / tw, width: sampler(body.map(r => [r[0] / W, r[1] / W]), H),
    top: u => (g.top[Math.min(W - 1, Math.max(0, Math.round(u * W)))]) / H, sleeves: sl && sr ? [sl, sr] : null };
}

export function readBottom(img) {
  const g = maskOf(img), { W, H, rows } = g;
  const top = rows.findIndex(r => r.length), bottom = rows.findLastIndex(r => r.some(x => x[1] - x[0] > 8));
  const two = []; for (let y = Math.round(H * .3); y <= bottom; y++) if (rows[y].length >= 2) two.push(y);
  const width = y => (g.hi(y) ?? 0) - (g.lo(y) ?? 0);
  const hip = median(Array.from({ length: 9 }, (_, i) => width(top + Math.round((bottom - top) * (.2 + i * .012)))));
  const waist = width(top + 3), legs = two.length > (bottom - top) * .2 || ((bottom - top) / hip > 2 && width(bottom - 4) < waist * 1.7);
  const whole = sampler(table(rows.map(r => r.length ? [r[0][0] / W, r.at(-1)[1] / W] : null), H), H);
  const base = { legs, top: top / H, hem: bottom / H, length: (bottom - top) / hip, flare: width(bottom - 4) / hip, width: whole, hip: hip / W };
  if (!legs) return base;
  const crotch = two.length > 6 ? two.find((y, i) => two[i + 5] === y + 5) ?? two[0] : Math.round(top + hip * .75);
  const leg = k => sampler(table(rows.map((r, y) => {
    if (y < crotch || !r.length) return null;
    if (r.length >= 2) return [(k ? r.at(-1) : r[0])[0] / W, (k ? r.at(-1) : r[0])[1] / W];
    const m = (r[0][0] + r[0][1]) / 2; return k ? [m / W, r[0][1] / W] : [r[0][0] / W, m / W];
  }), H), H);
  return { ...base, crotch: crotch / H, leg: [leg(0), leg(1)] };
}

export const readShoes = img => ({ boot: img.height / img.width > 1.02, ratio: img.height / img.width });
