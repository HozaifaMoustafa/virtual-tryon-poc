// The on-device closet, with storage and photo work replaced by simple stand-ins.
// Covers the same behaviour as tests/test_closet.py.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = fileURLToPath(new URL(".", import.meta.url)), dir = mkdtempSync(join(tmpdir(), "closet-")), device = join(here, "../../closet/static/device");
await build({
  stdin: { contents: `export * from "./backend.js"; export * as color from "./color.js"; export * as styling from "./styling.js"; export * as store from "./store.js";`, resolveDir: device },
  outfile: join(dir, "app.mjs"), bundle: true, format: "esm", platform: "node", nodePaths: [join(here, "../node_modules")],
  plugins: [{ name: "stand-ins", setup(b) {
    b.onResolve({ filter: /\/(files|vision)\.js$/ }, a => ({ path: a.path, namespace: "stub" }));
    b.onLoad({ filter: /files/, namespace: "stub" }, () => ({ contents: `const m = globalThis.disk = new Map(); let saved = null;
      export const native = false, toBase64 = null, fromBase64 = null;
      export const files = { open: async () => saved, save: async s => { if (globalThis.full) throw new Error("full"); saved = JSON.parse(JSON.stringify(s)); }, put: async (n, b) => { m.set(n, b); }, get: async n => m.get(n), drop: async n => { m.delete(n); }, url: n => "blob:" + n };` }));
    b.onLoad({ filter: /vision/, namespace: "stub" }, () => ({ contents: `export async function look(task, key, blob, o) { const [hex, category = "top"] = (await blob.text()).split(" "), colors = [{ hex, share: 1 }];
      return task === "category" ? category : task === "pieces" ? [] : task === "colours" ? colors : { blob: new Blob([hex + " " + category], { type: "image/webp" }), colors }; }` }));
  } }],
});
const { api, makeBackup, restoreBackup, color, styling, store } = await import(pathToFileURL(join(dir, "app.mjs")));
const disk = globalThis.disk;
const form = (hex, category) => { const f = new FormData(); f.append("photo", new Blob([`${hex} ${category ?? "top"}`], { type: "image/webp" })); if (category) f.append("category", category); return f; };
const add = (hex, category) => api("/items", "POST", form(hex, category));
const one = async id => (await api("")).items.find(i => i.id === id);

test("colours are named and compared", () => {
  assert.equal(color.colorName("#1b2646"), "navy"); assert.equal(color.colorName("#ffffff"), "white");
  const px = [...Array(900).fill([200, 30, 30]).flat(), ...Array(300).fill([20, 20, 200]).flat()], found = color.dominantColors(px);
  assert.equal(found.length, 2); assert.equal(found[0].hex, "#c81e1e"); assert.ok(Math.abs(found[0].share - .75) < .01);
  const c = h => [{ hex: h, share: 1 }]; assert.ok(color.paletteDistance(c("#1c2745"), c("#202c4d")) < color.paletteDistance(c("#1c2745"), c("#c62828")));
});
test("wearing counts once a day, moves to the wash and can be undone", async () => {
  const top = await add("#1c2745", "top"); assert.equal(top.name, "Navy top");
  const r = await api("/wear", "POST", { ids: [top.id] }); assert.equal(r.items[0].status, "dirty"); assert.equal(r.items[0].wears, 1);
  assert.equal((await api("/wear", "POST", { ids: [top.id] })).items[0].wears, 1);
  await api("/undo", "POST", r.undo); assert.deepEqual([(await one(top.id)).status, (await one(top.id)).wears, (await one(top.id)).last_worn], ["ready", 0, null]);
  await api("/wear", "POST", { ids: [top.id] }); assert.equal((await api("/status", "POST", { ids: [top.id], status: "ready" })).items[0].wears, 0);
});
test("a new type updates defaults but keeps the person's own values", async () => {
  const i = await add("#2f8548", "top"), moved = await api(`/items/${i.id}`, "PATCH", { category: "outerwear" }); assert.equal(moved.name, "Green jacket"); assert.equal(moved.wash_after, 8);
  await api(`/items/${i.id}`, "PATCH", { name: "Mine", wash_after: 5 }); const again = await api(`/items/${i.id}`, "PATCH", { category: "bottom" }); assert.equal(again.name, "Mine"); assert.equal(again.wash_after, 5);
  await assert.rejects(api(`/items/${i.id}`, "PATCH", { category: "x\"><img" }));
});
test("pictures: main, back, removal, and no leftovers", async () => {
  const i = await add("#c62828", "top"), f = new FormData(); for (const h of ["#2d66b8", "#f1d23c"]) f.append("photo", new Blob([h], { type: "image/webp" }));
  const more = await api(`/items/${i.id}/photos`, "POST", f); assert.equal(more.photos.length, 2);
  const main = await api(`/items/${i.id}/main`, "POST", { photo: more.photos[0] }); assert.equal(main.name, "Blue top"); assert.ok(main.photos.includes(i.photo)); assert.ok(!disk.has(i.cutout));
  const back = await api(`/items/${i.id}/back`, "POST", { photo: more.photos[1] }); assert.ok(disk.has(back.back));
  await assert.rejects(api(`/items/${i.id}/photos/${main.photo}`, "DELETE"), /another main picture/);
  const less = await api(`/items/${i.id}/photos/${more.photos[1]}`, "DELETE"); assert.equal(less.back, null); assert.ok(!disk.has(back.back));
  await api(`/items/${i.id}`, "DELETE"); for (const n of [main.photo, main.cutout, i.photo]) assert.ok(!disk.has(n));
});
test("deleting a piece cleans the outfits it was in", async () => {
  const a = await add("#17171a", "shoes"), b = await add("#f6f6f4", "bag"); await api("/outfits", "POST", { name: "Both", ids: [a.id, b.id, b.id] }); await api("/outfits", "POST", { name: "One", ids: [a.id] });
  await api(`/items/${a.id}`, "DELETE"); const { outfits } = await api(""); assert.deepEqual(outfits.map(o => o.name), ["Both"]); assert.equal(outfits[0].layout.pieces.length, 1);
});
test("an idea is matched with the closet", async () => {
  const navy = await add("#1c2745", "bottom"), f = new FormData(); f.append("photo", new Blob(["#1e2a49"], { type: "image/webp" })); const l = await api("/inspirations", "POST", f);
  const marked = await api(`/inspirations/${l.id}/pieces`, "POST", { category: "bottom", box: [.1, .1, .6, .9] }); assert.equal(marked.result.picks[0], navy.id); assert.match(marked.result.pieces[0].comment, /very close/);
  await api(`/inspirations/${l.id}/note`, "PUT", { note: "hi" }); const p = marked.pieces[0].id; assert.equal((await api(`/inspirations/${l.id}/pieces/${p}?category=dress`, "PATCH")).pieces[0].category, "dress");
  assert.equal((await api(`/inspirations/${l.id}/pieces/${p}`, "DELETE")).pieces.length, 0);
});
test("advice and suggestions only use ready pieces", async () => {
  const shirt = await add("#f6f6f4", "top"), jeans = await add("#2d66b8", "bottom"), shoes = await add("#17171a", "shoes");
  assert.match((await api("/advice", "POST", { ids: [shirt.id] })).map(t => t.text).join(), /Add a bottom/); assert.equal((await api("/advice", "POST", { ids: [shirt.id, jeans.id, shoes.id] }))[0].kind, "good");
  await api("/status", "POST", { ids: [jeans.id], status: "washing" }); const looks = await api("/suggestions?seed=1"); assert.ok(looks.length); assert.ok(looks.every(l => !l.ids.includes(jeans.id) && l.reason));
  assert.match((await api("/advice", "POST", { ids: [shirt.id, jeans.id] }))[0].text, /in the wash/);
});
test("a failed save changes nothing", async () => {
  const before = await api(""), kept = disk.size; globalThis.full = true; await assert.rejects(add("#c62828", "top")); globalThis.full = false; assert.deepEqual(await api(""), before); assert.equal(disk.size, kept);
});
test("quick taps at the same time all count", async () => {
  const made = await Promise.all(["#c62828", "#2f8548", "#2d66b8"].map(h => add(h, "top"))); assert.equal(new Set(made.map(i => i.id)).size, 3); const { items } = await api(""); assert.ok(made.every(m => items.some(i => i.id === m.id)));
});
test("a backup brings everything back, and damaged ones are refused", async () => {
  const before = await api(""), file = await makeBackup(), text = s => s.items.map(i => [i.id, i.name, i.status, i.photos.length]);
  await add("#c62828", "top"); await restoreBackup(file); const after = await api(""); assert.deepEqual(text(after), text(before)); assert.ok(after.items.every(i => disk.has(i.photo) && disk.has(i.cutout)));
  const size = disk.size; await assert.rejects(restoreBackup(file.slice(0, file.size - 3))); await assert.rejects(restoreBackup(new Blob(["hello"])));
  const raw = await file.text(), evil = raw.replace('"status":"ready"', '"status":"rea<b"'); assert.notEqual(evil, raw); await assert.rejects(restoreBackup(new Blob([evil]))); assert.equal(disk.size, size); assert.deepEqual(text(await api("")), text(before));
});
test("shop pages are read, and only https", async () => {
  const p = store.readPage({ title: "x", meta: [["og:image", "/b.jpg"]], blocks: ["{bad", JSON.stringify({ "@graph": [{ "@type": "Product", name: "Wool  coat", brand: { name: "Acme" }, image: ["http://shop.test/a.jpg"], offers: { price: 90, priceCurrency: "EUR" } }] })] }, "https://shop.test/p");
  assert.deepEqual(p, { name: "Wool coat", brand: "Acme", price: "90 EUR", url: "https://shop.test/p", images: ["https://shop.test/a.jpg", "https://shop.test/b.jpg"], category: "outerwear" });
  await assert.rejects(api("/store", "POST", { url: "http://shop.test" }), /https/); const f = new FormData(); f.append("url", "https://pinterest.com.evil.test/pin/1"); await assert.rejects(api("/inspirations", "POST", f), /Pinterest/);
});
