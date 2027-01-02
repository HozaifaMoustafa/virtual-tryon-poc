// Colour extraction, naming and comparison. Mirrors closet/color.py.
const NAMED = {
  black: "#17171a", charcoal: "#3d4045", grey: "#85888c", "light grey": "#c4c7ca", white: "#f6f6f4", cream: "#efe6cf", beige: "#d3bd99", tan: "#b98d5b",
  brown: "#6b452c", burgundy: "#6b1a2c", red: "#c62828", coral: "#ef7a63", orange: "#e67a1f", mustard: "#cf9a22", yellow: "#f1d23c", olive: "#6b6b35",
  green: "#2f8548", sage: "#8ba88f", "dark brown": "#35231c", "dark green": "#1f4531", mint: "#a9dcc3", teal: "#1f7a80", "light blue": "#a5c8e4", blue: "#2d66b8",
  "denim blue": "#4a6685", navy: "#1c2745", purple: "#6a3d94", lilac: "#c3b0de", pink: "#efb3c6", "hot pink": "#d93680",
};
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => { const c = v / 255; return c > .04045 ? ((c + .055) / 1.055) ** 2.4 : c / 12.92; });
const f = v => v > .008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116;
export function lab(r, g, b) {
  const R = LINEAR[Math.round(r)], G = LINEAR[Math.round(g)], B = LINEAR[Math.round(b)];
  const x = f((.4124 * R + .3576 * G + .1805 * B) / .95047), y = f(.2126 * R + .7152 * G + .0722 * B), z = f((.0193 * R + .1192 * G + .9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export const hexLab = h => lab(...[1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
export const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const NAMED_LAB = Object.entries(NAMED).map(([n, h]) => [n, hexLab(h)]);
export const colorName = hex => { const c = hexLab(hex); return NAMED_LAB.reduce((a, b) => gap(b[1], c) < gap(a[1], c) ? b : a)[0]; };
const median = a => { const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Up to k main colours of a flat [r, g, b, r, g, b, ...] list, largest share first.
export function dominantColors(rgb, k = 4) {
  const all = rgb.length / 3; if (!all) return [{ hex: "#85888c", share: 1 }];
  const n = Math.min(all, 3000), px = Array.from({ length: n }, (_, i) => { const j = (n === all ? i : Math.floor(i * (all - 1) / (n - 1))) * 3; return [rgb[j], rgb[j + 1], rgb[j + 2]]; });
  const labs = px.map(p => lab(...p)), centres = [[0, 1, 2].map(d => median(labs.map(l => l[d])))], near = labs.map(l => gap(l, centres[0]));
  while (centres.length < k) { let far = 0; near.forEach((v, i) => { if (v > near[far]) far = i; }); const c = labs[far]; centres.push([...c]); labs.forEach((l, i) => { near[i] = Math.min(near[i], gap(l, c)); }); }
  let label = [];
  for (let round = 0; round < 12; round++) {
    label = labs.map(l => { let b = 0; for (let i = 1; i < k; i++) if (gap(l, centres[i]) < gap(l, centres[b])) b = i; return b; });
    for (let i = 0; i < k; i++) { const own = labs.filter((_, j) => label[j] === i); if (own.length) centres[i] = [0, 1, 2].map(d => own.reduce((a, l) => a + l[d], 0) / own.length); }
  }
  const sets = centres.map((c, i) => ({ c, own: px.filter((_, j) => label[j] === i) })).sort((a, b) => b.own.length - a.own.length), groups = [];
  for (const { c, own } of sets) {
    const share = own.length / n; if (share < .06) continue;
    const same = groups.find(g => gap(g.c, c) < 12); if (same) { same.share += share; continue; }
    groups.push({ hex: "#" + [0, 1, 2].map(d => Math.round(own.reduce((a, p) => a + p[d], 0) / own.length).toString(16).padStart(2, "0")).join(""), share, c });
  }
  const total = groups.reduce((a, g) => a + g.share, 0);
  return groups.sort((a, b) => b.share - a.share).map(g => ({ hex: g.hex, share: Math.round(g.share / total * 1000) / 1000 }));
}

// 0 = same colours. Lightness counts less, because photos differ in exposure.
const soft = c => { const l = hexLab(c.hex); return [l[0] * .7, l[1], l[2]]; };
export function paletteDistance(a, b) {
  const one = (src, dst) => src.reduce((s, c) => s + c.share * Math.min(...dst.map(t => gap(soft(c), soft(t)))), 0);
  return .5 * gap(soft(a[0]), soft(b[0])) + .25 * one(a, b) + .25 * one(b, a);
}
