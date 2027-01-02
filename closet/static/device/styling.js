// Matching, advice and suggested looks. Mirrors closet/styling.py.
import { colorName, hexLab, paletteDistance } from "./color.js";

export const CATEGORIES = ["top", "bottom", "dress", "outerwear", "shoes", "bag", "accessory"];
const LABELS = { top: "top", bottom: "bottom", dress: "dress", outerwear: "jacket", shoes: "shoes", bag: "bag", accessory: "accessory" };
export const WASH_AFTER = { top: 1, bottom: 3, dress: 1, outerwear: 8, shoes: 0, bag: 0, accessory: 0 }; // 0 = never flagged
const STAND_INS = { top: "outerwear", outerwear: "top" }, GOOD_MATCH = 30;
export const autoName = (colors, category) => { const n = `${colorName(colors[0].hex)} ${LABELS[category]}`; return n[0].toUpperCase() + n.slice(1); };

function matchPiece(piece, items, limit = 6) {
  const found = [];
  for (const i of items) {
    let d = paletteDistance(piece.colors, i.colors);
    if (i.category !== piece.category) { if (STAND_INS[piece.category] !== i.category) continue; d += 5; }
    found.push({ item_id: i.id, distance: Math.round(d * 10) / 10, closeness: d < 12 ? "very close" : d < 21 ? "close" : d < GOOD_MATCH ? "similar" : "different", ready: i.status === "ready" });
  }
  const cost = m => m.distance + (m.ready ? 0 : 6);
  return found.sort((a, b) => cost(a) - cost(b)).slice(0, limit);
}
export function compareLook(pieces, items) {
  const used = new Set(), picks = [];
  const results = pieces.map(piece => {
    const matches = matchPiece(piece, items), pick = matches.find(m => m.closeness !== "different" && !used.has(m.item_id)), wanted = `${colorName(piece.colors[0].hex)} ${LABELS[piece.category]}`;
    let comment = `Nothing in your closet is close to the ${wanted}.`;
    if (pick) { used.add(pick.item_id); picks.push(pick.item_id); comment = `For the ${wanted}, your ${items.find(i => i.id === pick.item_id).name} is a ${pick.closeness} colour match${pick.ready ? "" : ", but it isn't clean yet"}.`; }
    return { matches, pick: pick?.item_id ?? null, comment };
  });
  return { pieces: results, picks, matched: picks.length, total: pieces.length };
}

const main = i => i.colors[0].hex;
const tone = i => { const [, a, b] = hexLab(main(i)); return [Math.hypot(a, b), (Math.atan2(b, a) * 180 / Math.PI + 360) % 360]; };
const turn = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

export function outfitAdvice(chosen, items) {
  if (!chosen.length) return [];
  const tips = [], count = Object.fromEntries(CATEGORIES.map(c => [c, chosen.filter(i => i.category === c).length])), fix = text => tips.push({ kind: "fix", text, remove: null, add: null });
  for (const i of chosen) {
    if (i.status === "ready") continue;
    const close = items.filter(o => o.status === "ready" && o.category === i.category && !chosen.some(c => c.id === o.id)).map(o => [paletteDistance(i.colors, o.colors), o]).sort((a, b) => a[0] - b[0])[0];
    const swap = close && close[0] < GOOD_MATCH ? close[1] : null;
    tips.push({ kind: "fix", text: `${i.name} is ${i.status === "washing" ? "in the wash" : "waiting to be washed"}.${swap ? ` ${swap.name} is similar and ready.` : ""}`, remove: i.id, add: swap?.id ?? null });
  }
  if (count.dress && count.bottom) fix("A dress and a separate bottom usually compete. Keep one.");
  if (!count.dress) {
    if (!count.bottom) fix("Add a bottom to finish the outfit.");
    if (!count.top) fix(`Add a top${count.outerwear ? " under the jacket." : " to finish the outfit."}`);
  }
  if (!count.shoes) fix("Pick shoes to finish the outfit.");
  const strong = chosen.map(i => [i, ...tone(i)]).filter(s => s[1] > 28), groups = [];
  for (const [, , hue] of strong) if (groups.every(g => turn(hue, g) > 35)) groups.push(hue);
  if (groups.length >= 3) fix(`Several strong colours at once: ${strong.map(s => s[0].name).join(", ")}. Swap one for a neutral.`);
  else if (chosen.length >= 2 && !tips.length) tips.push({ kind: "good", remove: null, add: null, text:
    !strong.length ? `Every piece is neutral, so these all go together.${count.bag || count.accessory ? "" : " A bag or accessory can add colour."}`
    : strong.length === 1 ? `${strong[0][0].name} stands out and the rest stays neutral. That works well.`
    : groups.length === 1 ? "The strong colours are from the same family, so they sit well together." : "Two strong colours, balanced. Keep anything you add neutral." });
  return tips;
}

function pairScore(a, b) {
  const [ca, ha] = tone(a), [cb, hb] = tone(b), step = Math.abs(hexLab(main(a))[0] - hexLab(main(b))[0]);
  return Math.min(step, 45) / 45 + (ca > 28 && cb > 28 ? (turn(ha, hb) < 30 ? .4 : -.9) : .6);
}
function reason(look) {
  const strong = look.filter(i => tone(i)[0] > 28), light = [...look].sort((a, b) => hexLab(main(a))[0] - hexLab(main(b))[0]), low = light[0], high = light.at(-1);
  if (strong.length === 1) return `${strong[0].name} carries the colour. Everything else stays quiet.`;
  if (strong.length > 1) return `${strong[0].name} and ${strong[1].name} share a colour family.`;
  return hexLab(main(high))[0] - hexLab(main(low))[0] > 40 ? `Neutral shades, with ${high.name} bright against ${low.name}.` : "Close neutral shades from head to toe.";
}
function dice(seed) { let s = 2166136261; for (const c of seed) s = Math.imul(s ^ c.charCodeAt(0), 16777619); return () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// Whole outfits from ready pieces: best colours first, favourites and rarely worn pieces ahead.
export function suggestLooks(ready, seed = "", limit = 6) {
  const roll = dice(seed), worn = ready.map(i => i.last_worn ?? "").sort(), group = c => ready.filter(i => i.category === c);
  const bonus = new Map(ready.map(i => [i.id, .35 * !!i.favourite + .3 * (1 - worn.indexOf(i.last_worn ?? "") / worn.length) + roll() * .35]));
  const few = c => group(c).sort((a, b) => bonus.get(b.id) - bonus.get(a.id)).slice(0, 25);
  const best = (c, base) => group(c).map(i => [base.reduce((s, b) => s + pairScore(i, b), 0) / base.length + bonus.get(i.id), i]).sort((a, b) => b[0] - a[0]).slice(0, 1).map(x => x[1]);
  const bases = [...few("top").flatMap(t => few("bottom").map(b => [[t, b], pairScore(t, b)])), ...few("dress").map(d => [[d], .9])], looks = [], used = new Map();
  const value = ([base, s]) => s + base.reduce((a, i) => a + bonus.get(i.id) - (used.get(i.id) ?? 0), 0) / base.length; // repeats cost more each time
  while (bases.length && looks.length < limit) {
    const at = bases.reduce((b, x, n) => value(x) > value(bases[b]) ? n : b, 0), look = [...bases.splice(at, 1)[0][0]];
    if (looks.length % 2 === 0) look.push(...best("outerwear", look));
    for (const c of ["shoes", "bag"]) look.push(...best(c, look));
    for (const i of look) used.set(i.id, (used.get(i.id) ?? 0) + .8);
    looks.push({ ids: look.map(i => i.id), reason: reason(look) });
  }
  return looks;
}
