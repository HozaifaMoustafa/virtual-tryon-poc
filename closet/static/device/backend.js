// The closet, kept and run on this device. Answers the same paths as closet/api.py,
// so the app's screens don't know the difference.
import { files } from "./files.js";
import { categoryFromName, fetchPicture, fetchPin, readProduct } from "./store.js";
import { CATEGORIES, WASH_AFTER, autoName, compareLook, outfitAdvice, suggestLooks } from "./styling.js";
import { look } from "./vision.js";

export const media = name => files.url(name);
const EMPTY = { version: 1, last: 0, items: [], outfits: [], inspirations: [] }, GONE = "That's no longer in your closet.";
const fail = text => { throw new Error(text); };
const code = () => crypto.randomUUID().replaceAll("-", "");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

let state, opening, queue = Promise.resolve();
const open = () => opening ??= files.open().then(s => { state = s ?? structuredClone(EMPTY); }).catch(e => { opening = null; throw e; });
// Changes run one after another and only count once they're safely stored.
function change(fn) {
  const turn = queue.then(async () => { const next = structuredClone(state), result = fn(next); await files.save(next); state = next; return structuredClone(result); });
  queue = turn.catch(() => {}); return turn;
}
const find = (s, table, id) => s[table].find(r => r.id === id) ?? fail(GONE);
const some = (s, ids) => s.items.filter(i => ids.includes(i.id));
const states = items => items.map(({ id, status, wears, last_worn }) => ({ id, status, wears, last_worn }));
const add = (s, table, row) => { const r = { id: ++s.last, ...row }; s[table].unshift(r); return r; };

const ENDING = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" };
async function keep(blob) { const name = `${code()}.${ENDING[blob.type] ?? "img"}`; await files.put(name, blob); return name; }
const drop = (...names) => Promise.all(names.filter(Boolean).map(n => files.drop(n)));
async function saving(work) { // pictures written for something that then fails are removed again
  const made = [], save = async blob => { const n = await keep(blob); made.push(n); return n; };
  try { return await work(save); } catch (e) { await drop(...made); throw e; }
}
function ready(blob) { if (!blob || blob.size > 40 * 1024 * 1024) fail("That photo is over 40 MB."); return { key: code(), blob }; }
const own = (i, name) => name === i.photo || i.photos.includes(name) || fail("That picture is no longer on this piece.");

const createItem = (blobs, category, extra = {}) => saving(async save => {
  const [first, ...rest] = blobs.map(ready), kind = category || await look("category", first.key, first.blob);
  const cut = await look("cutout", first.key, first.blob, { mode: "auto", category: kind }), photo = await save((await look("photo", first.key, first.blob)).blob), cutout = await save(cut.blob), photos = [];
  for (const r of rest) photos.push(await save((await look("photo", r.key, r.blob)).blob));
  return change(s => add(s, "items", { name: extra.name || autoName(cut.colors, kind), category: kind, photo, cutout, colors: cut.colors, status: "ready", wears: 0, wash_after: WASH_AFTER[kind], last_worn: null, favourite: 0, brand: extra.brand ?? "", price: extra.price ?? "", store_url: extra.store_url ?? "", photos, back_photo: null, back: null }));
});
async function usePhoto(id, name, mode) {
  const before = find(state, "items", id), pick = name || before.photo; own(before, pick);
  const cut = await look("cutout", pick, await files.get(pick), { mode, category: before.category });
  return saving(async save => {
    const cutout = await save(cut.blob); let old;
    const item = await change(s => {
      const i = find(s, "items", id); own(i, pick); old = i.cutout;
      if (i.name === autoName(i.colors, i.category)) i.name = autoName(cut.colors, i.category);
      return Object.assign(i, { photos: [i.photo, ...i.photos].filter(p => p !== pick), photo: pick, cutout, colors: cut.colors });
    });
    await drop(old); return item;
  });
}
const matched = l => ({ ...structuredClone(l), result: compareLook(l.pieces, state.items) });
const pieces = async (id, fn) => matched(await change(s => { const l = find(s, "inspirations", id); l.pieces = fn(l.pieces); return l; }));
const EDITABLE = ["name", "category", "wash_after", "favourite", "brand", "price", "store_url"];

const ROUTES = [
  ["GET", "", () => ({ items: state.items, outfits: state.outfits, inspirations: state.inspirations, models_ready: true })],
  ["POST", "/items", (_, b) => createItem([b.get("photo")], b.get("category"))],
  ["POST", "/store", (_, b) => readProduct(b.url)],
  ["POST", "/items/from-store", async (_, b) => { const blobs = []; for (const link of b.images.slice(0, 8)) blobs.push(await fetchPicture(link)); return createItem(blobs, b.category || categoryFromName(b.name), { name: b.name.trim(), brand: b.brand, price: b.price, store_url: b.url }); }],
  ["PATCH", "/items/:id", ([id], b) => change(s => {
    const i = find(s, "items", id), was = i.category, named = i.name === autoName(i.colors, was); if (b.category && !CATEGORIES.includes(b.category)) fail("Pick one of the listed types.");
    if (b.wash_after !== undefined && !(b.wash_after >= 0 && b.wash_after <= 100)) fail("Use a number from 0 to 100.");
    if (b.category && b.category !== was) { if (i.wash_after === WASH_AFTER[was]) i.wash_after = WASH_AFTER[b.category]; if (named) i.name = autoName(i.colors, b.category); } // unless they set their own
    for (const k of EDITABLE) if (b[k] != null) i[k] = k === "favourite" ? +b[k] : b[k]; return i;
  })],
  ["POST", "/items/:id/cutout", ([id], b) => usePhoto(id, null, b.mode)],
  ["POST", "/items/:id/main", ([id], b) => usePhoto(id, b.photo, "auto")],
  ["POST", "/items/:id/photos", ([id], b) => saving(async save => { find(state, "items", id); const names = []; for (const f of b.getAll("photo")) { const p = ready(f); names.push(await save((await look("photo", p.key, p.blob)).blob)); } return change(s => { const i = find(s, "items", id); i.photos.push(...names); return i; }); })],
  ["DELETE", "/items/:id/photos/:name", async ([id, name]) => {
    let back; const item = await change(s => { const i = find(s, "items", id); if (!i.photos.includes(name)) fail("Choose another main picture before removing this one."); i.photos = i.photos.filter(p => p !== name); if (i.back_photo === name) { back = i.back; i.back_photo = i.back = null; } return i; });
    await drop(name, back); return item;
  }],
  ["POST", "/items/:id/back", async ([id], b) => {
    const before = find(state, "items", id); if (b.photo) own(before, b.photo); const cut = b.photo && await look("cutout", b.photo, await files.get(b.photo), { mode: "auto", category: before.category });
    return saving(async save => { const back = cut ? await save(cut.blob) : null; let old; const item = await change(s => { const i = find(s, "items", id); if (b.photo) own(i, b.photo); old = i.back; return Object.assign(i, { back_photo: b.photo, back }); }); await drop(old); return item; });
  }],
  ["DELETE", "/items/:id", async ([id]) => {
    const i = await change(s => { const gone = find(s, "items", id); s.items = s.items.filter(x => x !== gone); for (const o of s.outfits) o.layout.pieces = o.layout.pieces.filter(p => p.item_id !== id); s.outfits = s.outfits.filter(o => o.layout.pieces.length); return gone; });
    await drop(i.photo, i.cutout, i.back, ...i.photos); return null;
  }],
  ["POST", "/status", (_, b) => change(s => { const items = some(s, b.ids), undo = states(items); for (const i of items) { i.status = b.status; if (b.status === "ready") i.wears = 0; } return { items, undo }; })],
  ["POST", "/wear", (_, b) => change(s => {
    const items = some(s, b.ids), undo = states(items), day = today();
    for (const i of items) { if (i.last_worn === day) continue; i.wears++; i.last_worn = day; if (i.wash_after && i.wears >= i.wash_after) i.status = "dirty"; } return { items, undo }; // twice in a day counts once
  })],
  ["POST", "/undo", (_, b) => change(s => { for (const u of b) { const i = s.items.find(x => x.id === u.id); if (i) Object.assign(i, { status: u.status, wears: u.wears, last_worn: u.last_worn }); } return { items: some(s, b.map(u => u.id)) }; })],
  ["POST", "/advice", (_, b) => outfitAdvice(some(state, b.ids), state.items)],
  ["GET", "/suggestions", (_, _b, q) => suggestLooks(state.items.filter(i => i.status === "ready"), q.get("seed") ?? "")],
  ["POST", "/outfits", (_, b) => change(s => { b.ids.forEach(id => find(s, "items", id)); return add(s, "outfits", { name: b.name, layout: { pieces: [...new Set(b.ids)].map(item_id => ({ item_id })) } }); })],
  ["DELETE", "/outfits/:id", ([id]) => change(s => { const o = find(s, "outfits", id); s.outfits = s.outfits.filter(x => x !== o); return null; })],
  ["POST", "/inspirations", async (_, b) => {
    const p = ready(b.get("photo") ?? (b.get("url") ? await fetchPin(b.get("url")) : fail("Add a photo or a Pinterest link."))), found = (await look("pieces", p.key, p.blob)).map(x => ({ id: code().slice(0, 8), ...x }));
    return matched(await saving(async save => { const photo = await save((await look("photo", p.key, p.blob)).blob); return change(s => add(s, "inspirations", { photo, pieces: found, note: "" })); }));
  }],
  ["GET", "/inspirations/:id", ([id]) => matched(find(state, "inspirations", id))],
  ["POST", "/inspirations/:id/pieces", async ([id], b) => {
    const [x0, y0, x1, y1] = b.box; if (x1 - x0 < .01 || y1 - y0 < .01) fail("Mark a larger area."); const { photo } = find(state, "inspirations", id), colors = await look("colours", photo, await files.get(photo), { box: b.box });
    return pieces(id, list => [...list, { id: code().slice(0, 8), category: b.category, box: b.box, colors }]);
  }],
  ["PATCH", "/inspirations/:id/pieces/:piece", ([id, piece], _, q) => pieces(id, list => list.map(p => p.id === piece ? { ...p, category: q.get("category") } : p))],
  ["DELETE", "/inspirations/:id/pieces/:piece", ([id, piece]) => pieces(id, list => list.filter(p => p.id !== piece))],
  ["PUT", "/inspirations/:id/note", ([id], b) => change(s => { find(s, "inspirations", id).note = b.note.slice(0, 2000); return null; })],
  ["DELETE", "/inspirations/:id", async ([id]) => { const l = await change(s => { const gone = find(s, "inspirations", id); s.inspirations = s.inspirations.filter(x => x !== gone); return gone; }); await drop(l.photo); return null; }],
].map(([method, path, run]) => [method, new RegExp(`^${path.replace(/:id/g, "(\\d+)").replace(/:\w+/g, "([\\w.]+)")}$`), run]);

export async function api(path, method = "GET", body) {
  await open(); const [where, query] = path.split("?");
  for (const [m, pattern, run] of ROUTES) { const hit = m === method && where.match(pattern); if (hit) return structuredClone(await run(hit.slice(1).map((v, n) => n ? v : +v), body, new URLSearchParams(query))); }
  throw new Error("That didn't work. Update the app and try again.");
}

// ---------- backup: one file holding the closet and every picture ----------
const MARK = "CLOSET1\n";
const pictures = s => [...s.items.flatMap(i => [i.photo, i.cutout, i.back, ...i.photos]), ...s.inspirations.map(l => l.photo)].filter(Boolean);
export async function makeBackup() {
  await open(); const now = structuredClone(state), parts = [], list = [];
  for (const name of pictures(now)) { const blob = await files.get(name); parts.push(blob); list.push({ name, size: blob.size, type: blob.type }); }
  const head = new TextEncoder().encode(JSON.stringify({ state: now, files: list }));
  return new Blob([MARK, new Uint8Array(new Uint32Array([head.length]).buffer), head, ...parts], { type: "application/octet-stream" });
}
// Backups come from outside, so every value the screens rely on is checked.
function sound(s) {
  const text = (...v) => v.every(x => typeof x === "string" && x.length <= 2000), whole = (...v) => v.every(x => Number.isInteger(x) && x >= 0), ids = [...s.items, ...s.outfits, ...s.inspirations].map(r => r.id), kind = c => CATEGORIES.includes(c);
  const colours = c => Array.isArray(c) && c.length > 0 && c.every(x => /^#[0-9a-f]{6}$/.test(x.hex) && x.share >= 0 && x.share <= 1);
  return whole(s.last, ...ids) && new Set(ids).size === ids.length && ids.every(id => id <= s.last)
    && s.items.every(i => kind(i.category) && ["ready", "dirty", "washing"].includes(i.status) && text(i.name, i.brand, i.price, i.store_url) && /^(https:\/\/|$)/.test(i.store_url) && whole(i.wears, i.wash_after, i.favourite) && colours(i.colors) && Array.isArray(i.photos) && (i.last_worn === null || /^\d{4}-\d\d-\d\d$/.test(i.last_worn)))
    && s.outfits.every(o => text(o.name) && o.layout.pieces.length && o.layout.pieces.every(p => whole(p.item_id)))
    && s.inspirations.every(l => text(l.note) && l.pieces.every(p => /^\w{1,40}$/.test(p.id) && kind(p.category) && colours(p.colors) && p.box.length === 4 && p.box.every(v => v >= 0 && v <= 1)));
}
export async function restoreBackup(file) {
  await open(); const bad = "That isn't a closet backup, or part of it is missing."; let head, at = MARK.length + 4;
  try {
    if (await file.slice(0, MARK.length).text() !== MARK) fail(bad); const size = new DataView(await file.slice(MARK.length, at).arrayBuffer()).getUint32(0, true);
    head = JSON.parse(await file.slice(at, at + size).text()); at += size;
  } catch { fail(bad); }
  const s = head.state, safe = n => /^\w{1,64}\.\w{2,4}$/.test(n), names = new Set(head.files?.map(f => f.name));
  if (s?.version !== 1 || ![s.items, s.outfits, s.inspirations].every(Array.isArray) || ![...names].every(safe) || !pictures(s).every(n => names.has(n)) || at + head.files.reduce((a, f) => a + f.size, 0) !== file.size) fail(bad);
  let fine = false; try { fine = sound(s); } catch { /* a field is missing */ } if (!fine) fail(bad);
  const fresh = new Map(); // new names, so nothing is overwritten until the whole backup is in
  await saving(async save => {
    for (const f of head.files) { fresh.set(f.name, await save(file.slice(at, at + f.size, ENDING[f.type] ? f.type : "image/jpeg"))); at += f.size; }
    const to = n => n && fresh.get(n); for (const i of s.items) Object.assign(i, { photo: to(i.photo), cutout: to(i.cutout), back: to(i.back) ?? null, back_photo: to(i.back_photo) ?? null, photos: i.photos.map(to) }); for (const l of s.inspirations) l.photo = to(l.photo);
    const old = pictures(state); await change(next => { Object.assign(next, s); }); await drop(...old);
  });
}
