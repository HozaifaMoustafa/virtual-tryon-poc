const API = "/api/closet";
const $ = (s, el = document) => el.querySelector(s);
const view = $("#view"), sheet = $("#sheet"), toastEl = $("#toast");
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const media = name => `${API}/media/${name}`;

const CATS = {
  top: ["Tops", "Top"], bottom: ["Bottoms", "Bottom"], dress: ["Dresses", "Dress"],
  outerwear: ["Jackets", "Jacket"], shoes: ["Shoes", "Shoes"], bag: ["Bags", "Bag"], accessory: ["Accessories", "Accessory"],
};
const SHELF = ["shoes", "bag", "accessory"];
const STATUS = { ready: "Ready", dirty: "Needs wash", washing: "In the wash" };
// Drawn like the symbols on a garment care label.
const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const TUB = '<path d="M3 7l2 13h14l2-13"/><path d="M4 11c2-2 4-2 6 0s4 2 6 0 3-1.500 4-1"/>';
const ICON = {
  ready: svg('<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M8 12.500l3 3 5.500-6.500"/>'),
  dirty: svg(TUB),
  washing: svg('<rect x="3" y="3" width="18" height="18" rx="1"/><circle cx="12" cy="12" r="5.500"/><path d="M8 13c1.500-1.500 2.700-1.500 4 0s2.500 1.500 4 0"/>'),
  closet: svg('<path d="M10 7a2 2 0 1 1 2.600 1.900c-.4.200-.6.500-.6 1.100L21 16.500a1 1 0 0 1-.6 1.800H3.600a1 1 0 0 1-.6-1.800L12 10"/>'),
  dress: svg('<path d="M8 3l-5 3 2 5 2-1v11h10V10l2 1 2-5-5-3a4 4 0 0 1-8 0z"/>'),
  inspire: svg('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 16l5-5 5 6 2-2 4 4"/><circle cx="15" cy="8" r="1.500"/>'),
  laundry: svg(TUB),
};
const HOOK = '<svg class="hook" viewBox="0 0 128 48" fill="none" stroke-width="2.500" stroke-linecap="round" aria-hidden="true"><path d="M57 12a7 7 0 1 1 10 6c-2.500 1.200-3 2.500-3 6M64 24L28 43M64 24l36 19"/></svg>';

const db = { items: [], outfits: [], inspirations: [], profile: null, models_ready: true };
const item = id => db.items.find(i => i.id === id);
const ui = { onlyReady: false, tray: "top", trayReady: false };
// What's on the stage right now. Survives switching tabs.
const room = { pieces: [], sel: null, onPhoto: false };
let look = null, marking = false;

// ---------- plumbing ----------
async function api(path, method = "GET", body) {
  const opts = { method };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers = { "Content-Type": "application/json" }; }
  let res;
  try { res = await fetch(API + path, opts); }
  catch { throw new Error("Can't reach the closet server. Check that it's running."); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "That didn't work. Check what you entered and try again.");
  return data;
}
let toastTimer;
function toast(text, undo) {
  toastEl.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button">Undo</button>' : ""}`;
  if (undo) $("button", toastEl).onclick = () => { toastEl.classList.remove("on"); run(undo); };
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("on"), undo ? 8000 : 5000);
}
const run = async fn => { try { return await fn(); } catch (e) { toast(e.message); } };
const merge = items => { for (const i of items) { const at = db.items.findIndex(x => x.id === i.id); if (at < 0) db.items.unshift(i); else db.items[at] = i; } };
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

async function setStatus(ids, status) {
  const r = await api("/status", "POST", { ids, status });
  merge(r.items); render();
  const what = r.items.length === 1 ? r.items[0].name : plural(r.items.length, "piece");
  toast({ ready: `${what} ready to wear`, dirty: `${what} added to the wash pile`, washing: `${what} in the wash` }[status], () => restore(r.undo));
}
async function wear(ids) {
  const r = await api("/wear", "POST", { ids });
  merge(r.items); render();
  const wash = r.items.filter(i => i.status === "dirty").length;
  toast(wash ? `Worn today. ${plural(wash, "piece")} to wash after.` : "Worn today", () => restore(r.undo));
}
async function restore(before) { merge((await api("/undo", "POST", before)).items); render(); }

const tag = s => `<span class="tag ${s}">${ICON[s]}${STATUS[s]}</span>`;
const catOptions = c => Object.entries(CATS).map(([k, v]) => `<option value="${k}"${k === c ? " selected" : ""}>${v[1]}</option>`).join("");
const fileButton = (act, text, cls = "", multiple = "") =>
  `<label class="btn ${cls}">${text}<input class="file" type="file" accept="image/jpeg,image/png,image/webp" data-file="${act}" ${multiple}></label>`;

// ---------- closet ----------
function closetView() {
  const ready = db.items.filter(i => i.status === "ready").length;
  if (!db.items.length) return `
    <div class="head"><h1>Your closet is empty</h1></div>
    <div class="empty"><p>Photograph a few pieces, one per photo, on a plain floor or bed. You can add many at once. Each background is removed for you.</p>
    ${fileButton("items", "Add pieces", "main", "multiple")}</div>`;
  const rails = Object.entries(CATS).map(([c, [title]]) => {
    const all = db.items.filter(i => i.category === c);
    const shown = all.filter(i => !ui.onlyReady || i.status === "ready");
    if (!shown.length) return "";
    return `<section class="rail ${SHELF.includes(c) ? "shelf" : ""}"><h2>${title} <span>${shown.length}</span></h2><div class="hang">${shown.map(i => `
      <button class="piece ${i.status === "ready" ? "" : "away"}" data-act="item" data-id="${i.id}"><span class="sway">${HOOK}<img src="${media(i.cutout)}" alt="" loading="lazy"></span>
      <span class="name">${esc(i.name)}</span>${tag(i.status)}</button>`).join("")}</div></section>`;
  }).join("");
  return `<div class="head"><div><h1>${ready} of ${plural(db.items.length, "piece")} ready</h1></div>
    <div class="row"><button class="chip" data-act="onlyReady" aria-pressed="${ui.onlyReady}">Ready only</button>${fileButton("items", "Add pieces", "main", "multiple")}</div></div>
    ${rails || '<div class="empty"><p>Nothing is ready right now. Start a wash, or mark pieces as clean.</p><a class="btn main" href="#laundry">Open laundry</a></div>'}`;
}
async function addItems(files) {
  const added = [], failed = [];
  for (const [n, f] of files.entries()) {
    toast(`Adding ${n + 1} of ${files.length}…`);
    const body = new FormData(); body.append("photo", f);
    try { const i = await api("/items", "POST", body); merge([i]); added.push(i.id); } catch (e) { failed.push(`${f.name}: ${e.message}`); }
  }
  render();
  toast(failed.length ? failed[0] + (failed.length > 1 ? ` (${failed.length} photos not added)` : "") : `${plural(added.length, "piece")} added`);
  if (!added.length) return;
  openSheet(`<div class="top"><h2>Is each one in the right place?</h2></div><div class="newbies">${added.map(id => `
    <div><img src="${media(item(id).cutout)}" alt="${esc(item(id).name)}"><select data-change="category" data-id="${id}" aria-label="Type of ${esc(item(id).name)}">${catOptions(item(id).category)}</select></div>`).join("")}</div>
    <button class="btn main" data-act="close">Done</button>`);
}
function openSheet(html) { sheet.innerHTML = html; if (!sheet.open) sheet.showModal(); }
function itemSheet(id) {
  const i = item(id);
  const worn = i.last_worn ? `Last worn ${new Date(i.last_worn + "T12:00").toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${plural(i.wears, "wear")} since the last wash.` : "Not worn yet.";
  openSheet(`<div class="top"><div><h2>${esc(i.name)}</h2><p class="soft">${worn}</p></div><button class="btn" data-act="close">Close</button></div>
    <img class="big" src="${media(i.cutout)}" alt="${esc(i.name)}">
    <fieldset><legend>Status</legend><div class="seg">${Object.entries(STATUS).map(([s, t]) => `<button data-act="sheetStatus" data-id="${id}" data-status="${s}" aria-pressed="${i.status === s}">${t}</button>`).join("")}</div></fieldset>
    <label class="field"><span>Name</span><input type="text" maxlength="60" value="${esc(i.name)}" data-change="name" data-id="${id}"></label>
    <label class="field"><span>Type</span><select data-change="category" data-id="${id}">${catOptions(i.category)}</select></label>
    <label class="field"><span>Wash after how many wears? (0 = never remind)</span><input type="number" min="0" max="100" value="${i.wash_after}" data-change="wash_after" data-id="${id}"></label>
    <fieldset><legend>Cut-out</legend><div class="seg"><button data-act="recut" data-mode="object" data-id="${id}">Whole object</button><button data-act="recut" data-mode="garment" data-id="${id}">Garment only</button><button data-act="recut" data-mode="none" data-id="${id}">Full photo</button></div>
    <p class="soft">Use “Garment only” if someone is wearing it in the photo.</p></fieldset>
    <div class="row"><button class="btn main" data-act="tryItem" data-id="${id}">Try it on</button><button class="btn" data-act="wearOne" data-id="${id}">Worn today</button><button class="btn danger" data-act="deleteItem" data-id="${id}">Delete</button></div>`);
}

// ---------- dressing room ----------
const LAYER = ["bottom", "shoes", "top", "dress", "outerwear", "bag", "accessory"];
const SLOT = { // centre x, centre y, max width, max height, as shares of the stage
  top: [.4, .27, .46, .4], outerwear: [.42, .3, .54, .48], bottom: [.4, .7, .4, .52], dress: [.4, .45, .5, .78],
  shoes: [.79, .87, .32, .2], bag: [.81, .55, .3, .28], accessory: [.81, .18, .28, .24],
};
const aspect = () => room.onPhoto && db.profile ? db.profile.aspect : .75;
const loadImg = src => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error("A picture didn't load. Try again.")); im.src = src; });

async function place(id) {
  const i = item(id), im = await loadImg(media(i.cutout));
  const shape = im.naturalWidth / im.naturalHeight, A = aspect();
  let [x, y, w, h] = SLOT[i.category];
  const byHeight = hh => hh / A * shape;
  let width = Math.min(w, byHeight(h));
  if (room.onPhoto && db.profile) { // sit pieces where your clothes are in the photo
    const r = db.profile.regions, body = r.dress || (r.top && r.bottom ? [Math.min(r.top[0], r.bottom[0]), r.top[1], Math.max(r.top[2], r.bottom[2]), r.bottom[3]] : null);
    const box = { top: r.top, outerwear: r.top, bottom: r.bottom, dress: body }[i.category];
    if (box) {
      [x, y] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
      const bw = box[2] - box[0], bh = box[3] - box[1];
      width = i.category === "bottom" || i.category === "dress" ? byHeight(bh * 1.03) : Math.max(bw * 1.06, byHeight(bh * 1.03));
      if (i.category === "outerwear") width *= 1.08;
    } else if (i.category === "shoes" && r.bottom) {
      [x, y, width] = [(r.bottom[0] + r.bottom[2]) / 2, Math.min(.97, r.bottom[3] + .02), (r.bottom[2] - r.bottom[0]) * .9];
    }
  }
  if (!["bag", "accessory"].includes(i.category)) room.pieces = room.pieces.filter(p => item(p.item_id)?.category !== i.category);
  if (i.category === "dress") room.pieces = room.pieces.filter(p => !["top", "bottom"].includes(item(p.item_id)?.category));
  if (["top", "bottom"].includes(i.category)) room.pieces = room.pieces.filter(p => item(p.item_id)?.category !== "dress");
  const rank = LAYER.indexOf(i.category), at = room.pieces.findIndex(p => LAYER.indexOf(item(p.item_id).category) > rank);
  room.pieces.splice(at < 0 ? room.pieces.length : at, 0, { item_id: id, x, y, w: width, r: 0 });
  room.sel = id;
}
async function wearLook(ids) { room.pieces = []; for (const id of ids) await place(id); room.sel = null; }
const pieceStyle = p => `width:${p.w * 100}%;left:${p.x * 100}%;top:${p.y * 100}%;transform:translate(-50%,-50%) rotate(${p.r}deg)`;
const stageStyle = l => `--aspect:${l.aspect}${l.on_photo && db.profile ? `;background-image:url(${media(db.profile.photo)})` : ""}`;

function dressView() {
  if (!db.items.length) return `<div class="head"><h1>Dressing room</h1></div><div class="empty"><p>Add pieces to your closet first, then put outfits together here.</p><a class="btn main" href="#closet">Open closet</a></div>`;
  const on = room.pieces.map(p => p.item_id);
  const tray = db.items.filter(i => i.category === ui.tray && (!ui.trayReady || i.status === "ready"));
  const away = room.pieces.filter(p => item(p.item_id).status !== "ready").length;
  return `<div class="head"><h1>Dressing room</h1><div class="row">${db.profile
      ? `<button class="chip" data-act="togglePhoto" aria-pressed="${room.onPhoto}">On my photo</button><button class="btn danger" data-act="deletePhoto">Remove my photo</button>`
      : fileButton("profile", "Use my photo")}</div></div>
  <div class="room"><div class="stagebox"><div class="stage" id="stage" style="${stageStyle({ aspect: aspect(), on_photo: room.onPhoto })}">
      ${room.pieces.map(p => `<button class="worn" data-worn="${p.item_id}" style="${pieceStyle(p)}" aria-pressed="${room.sel === p.item_id}" aria-label="${esc(item(p.item_id).name)}. Arrow keys move it."><img src="${media(item(p.item_id).cutout)}" alt=""></button>`).join("")}
      ${room.pieces.length || room.onPhoto ? "" : '<p class="hint">Pick pieces to put them here. Drag to move, pinch to resize.</p>'}</div>
    <div class="tools">${room.sel ? [["smaller", "−", "Smaller"], ["bigger", "+", "Bigger"], ["left", "↺", "Turn left"], ["right", "↻", "Turn right"], ["front", "⇧", "Bring to front"], ["off", "×", "Take off"]].map(([t, s, l]) => `<button data-act="tool" data-tool="${t}" aria-label="${l}" title="${l}">${s}</button>`).join("") : ""}</div></div>
  <div><div class="chips">${Object.entries(CATS).filter(([c]) => db.items.some(i => i.category === c)).map(([c, [t]]) => `<button class="chip" data-act="tray" data-cat="${c}" aria-pressed="${ui.tray === c}">${t}</button>`).join("")}<button class="chip" data-act="trayReady" aria-pressed="${ui.trayReady}">Ready only</button></div>
    <div class="tray">${tray.map(i => `<button class="pick ${i.status === "ready" ? "" : "away"}" data-act="pick" data-id="${i.id}" aria-pressed="${on.includes(i.id)}" aria-label="${esc(i.name)}, ${STATUS[i.status]}" title="${esc(i.name)}"><img src="${media(i.cutout)}" alt="">${i.status === "ready" ? "" : `<span class="tag ${i.status}">${ICON[i.status]}</span>`}</button>`).join("") || '<p class="soft">Nothing here is ready.</p>'}</div>
    <ul class="tips" id="tips" style="margin:16px 0"></ul>
    <div class="row"><button class="btn main" data-act="wearLook" ${on.length ? "" : "disabled"}>Wear today</button><button class="btn" data-act="saveLook" ${on.length ? "" : "disabled"}>Save outfit</button>${on.length ? '<button class="btn danger" data-act="clearLook">Clear</button>' : ""}</div>
    ${away ? `<p class="soft" style="margin-top:8px">${plural(away, "piece")} here ${away === 1 ? "isn't" : "aren't"} clean yet.</p>` : ""}</div></div>
  ${db.outfits.length ? `<section class="block"><h2>Saved outfits</h2><div class="looks">${db.outfits.map(savedLook).join("")}</div></section>` : ""}`;
}
function savedLook(o) {
  const wait = o.layout.pieces.map(p => item(p.item_id)).filter(i => i.status !== "ready");
  return `<div class="look"><button class="stage" data-act="openLook" data-id="${o.id}" aria-label="Open ${esc(o.name)}" style="${stageStyle(o.layout)}">${o.layout.pieces.map(p => `<span class="worn" style="${pieceStyle(p)}"><img src="${media(item(p.item_id).cutout)}" alt=""></span>`).join("")}</button>
    <strong>${esc(o.name)}</strong><span class="${wait.length ? "soft" : ""}">${wait.length ? `Waiting for ${esc(wait.map(i => i.name).join(", "))}` : tag("ready")}</span>
    <div><button class="btn danger" style="padding-left:0" data-act="deleteLook" data-id="${o.id}">Delete</button></div></div>`;
}
let tipsFor = 0;
async function showTips() {
  const turn = ++tipsFor, box = $("#tips");
  if (!box || !room.pieces.length) return;
  const tips = await run(() => api("/advice", "POST", { ids: room.pieces.map(p => p.item_id) }));
  if (!tips || turn !== tipsFor || !$("#tips")) return;
  $("#tips").innerHTML = tips.map(t => `<li class="${t.kind}"><span>${esc(t.text)}</span>${t.add ? `<button class="btn" data-act="pick" data-id="${t.add}">Swap</button>` : ""}</li>`).join("");
}

// drag, pinch and keyboard on the stage
const touches = new Map(); let grip = null;
const styleWorn = p => { const el = $(`[data-worn="${p.item_id}"]`); if (el) el.style.cssText = pieceStyle(p); };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const selected = () => room.pieces.find(p => p.item_id === room.sel);
function startGrip() {
  const p = selected(); if (!p) return;
  const [a, b] = [...touches.values()];
  grip = { p, a, b, from: { ...p }, moved: grip?.moved };
}
view.addEventListener("pointerdown", e => {
  if (marking && e.target.closest(".photo")) return startMark(e);
  const stage = e.target.closest("#stage"); if (!stage) return;
  const el = e.target.closest("[data-worn]");
  if (el && !touches.size) room.sel = +el.dataset.worn;
  else if (!el && !touches.size) { if (room.sel) { room.sel = null; render(); } return; }
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  stage.setPointerCapture(e.pointerId);
  startGrip();
});
view.addEventListener("pointermove", e => {
  if (!touches.has(e.pointerId) || !grip) return;
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const [a, b] = [...touches.values()], box = $("#stage").getBoundingClientRect(), { p, from } = grip;
  if (Math.hypot(a.x - grip.a.x, a.y - grip.a.y) > 3) grip.moved = true;
  const mid = (u, v, k) => v ? (u[k] + v[k]) / 2 : u[k];
  p.x = clamp(from.x + (mid(a, b, "x") - mid(grip.a, grip.b, "x")) / box.width, 0, 1);
  p.y = clamp(from.y + (mid(a, b, "y") - mid(grip.a, grip.b, "y")) / box.height, 0, 1);
  if (b && grip.b) {
    const span = (u, v) => Math.hypot(u.x - v.x, u.y - v.y), turn = (u, v) => Math.atan2(v.y - u.y, v.x - u.x) * 180 / Math.PI;
    p.w = clamp(from.w * span(a, b) / Math.max(span(grip.a, grip.b), 1), .05, 2);
    p.r = from.r + turn(a, b) - turn(grip.a, grip.b);
  }
  styleWorn(p);
});
for (const type of ["pointerup", "pointercancel"]) view.addEventListener(type, e => {
  if (!touches.delete(e.pointerId)) return;
  if (touches.size) startGrip(); else { grip = null; render(); }
});
view.addEventListener("keydown", e => {
  if (!e.target.dataset.worn) return;
  room.sel = +e.target.dataset.worn; const p = selected();
  const move = { ArrowLeft: ["x", -.02], ArrowRight: ["x", .02], ArrowUp: ["y", -.02], ArrowDown: ["y", .02] }[e.key];
  if (move) { p[move[0]] = clamp(p[move[0]] + move[1], 0, 1); styleWorn(p); e.preventDefault(); }
  else if (e.key === "Delete" || e.key === "Backspace") { useTool("off"); e.preventDefault(); }
});
function useTool(t) {
  const p = selected(); if (!p) return;
  if (t === "smaller") p.w = Math.max(.05, p.w / 1.08);
  if (t === "bigger") p.w = Math.min(2, p.w * 1.08);
  if (t === "left") p.r -= 5;
  if (t === "right") p.r += 5;
  if (t === "front") { room.pieces = room.pieces.filter(x => x !== p); room.pieces.push(p); }
  if (t === "off") { room.pieces = room.pieces.filter(x => x !== p); room.sel = null; }
  render();
}

// ---------- inspiration ----------
function inspireView() {
  if (look) return lookView();
  return `<div class="head"><div><h1>Rebuild a look from your closet</h1><p class="soft">Add a picture you like. You'll see which of your pieces come closest.</p></div></div>
  <div class="adder">${fileButton("inspire", "Upload a picture", "main")}<form data-form="pin"><input type="url" name="url" required placeholder="Pinterest link" aria-label="Pinterest link"><button class="btn">Add</button></form></div>
  <p class="soft" style="margin-top:8px">You can also paste a copied picture anywhere on this page.</p>
  ${db.models_ready ? "" : '<p class="soft" style="margin-top:8px">Garments aren\'t found automatically yet. Run <code>python -m closet.download_models</code>, or mark pieces by hand.</p>'}
  <div class="pins">${db.inspirations.map(l => `<button data-act="openInspo" data-id="${l.id}"><img src="${media(l.photo)}" alt="Saved look" loading="lazy">${l.note ? `<span>${esc(l.note)}</span>` : ""}</button>`).join("")}</div>`;
}
function lookView() {
  const r = look.result;
  const title = !look.pieces.length ? "Mark the pieces you like" : r.matched === r.total ? "You can rebuild this look" : r.matched ? `You have ${r.matched} of ${r.total} pieces` : "Nothing close in your closet yet";
  return `<div class="head"><div><button class="btn danger" style="color:inherit;padding-left:0" data-act="backInspo">Back to all looks</button><h1>${title}</h1></div>
    <button class="btn main" data-act="tryInspo" ${r.picks.length ? "" : "disabled"}>Try it in the dressing room</button></div>
  <div class="split"><div><div class="photo ${marking ? "marking" : ""}" id="photo"><img src="${media(look.photo)}" alt="The look you saved" draggable="false">${look.pieces.map(p => mark(p.box, CATS[p.category][1])).join("")}</div>
      <div class="row" style="margin-top:12px"><button class="btn" data-act="mark" aria-pressed="${marking}">${marking ? "Cancel" : "Mark a piece"}</button><button class="btn danger" data-act="deleteInspo">Delete look</button></div>
      <p class="soft" style="margin-top:8px">${marking ? "Drag a box around one piece in the picture." : look.pieces.length ? "Shoes, bags and accessories need to be marked by hand." : "No garments were found automatically. Mark each piece with a box."}</p></div>
    <div>${look.pieces.map((p, n) => { const m = r.pieces[n]; return `<section class="match"><header><div class="dots" aria-hidden="true">${p.colors.map(c => `<span style="background:${esc(c.hex)}"></span>`).join("")}</div>
        <select data-change="pieceCat" data-piece="${p.id}" aria-label="Type of piece">${catOptions(p.category)}</select><button class="btn danger" data-act="dropPiece" data-piece="${p.id}">Remove</button></header>
        <p>${esc(m.comment)}</p><div class="tray">${m.matches.map(x => { const i = item(x.item_id); return `<button class="pick ${x.ready ? "" : "away"}" data-act="item" data-id="${i.id}" aria-pressed="${m.pick === i.id}" title="${esc(i.name)}: ${x.closeness}" aria-label="${esc(i.name)}, ${x.closeness} colour, ${STATUS[i.status]}"><img src="${media(i.cutout)}" alt="">${x.ready ? "" : `<span class="tag ${i.status}">${ICON[i.status]}</span>`}</button>`; }).join("")}</div></section>`; }).join("")}
      <label class="field" style="margin-top:14px"><span>Your notes</span><textarea maxlength="2000" data-change="note" placeholder="What do you like about this look?">${esc(look.note)}</textarea></label></div></div>`;
}
const mark = (b, text) => `<div class="mark" style="left:${b[0] * 100}%;top:${b[1] * 100}%;width:${(b[2] - b[0]) * 100}%;height:${(b[3] - b[1]) * 100}%">${text ? `<i>${text}</i>` : ""}</div>`;
function startMark(e) {
  e.preventDefault();
  const photo = $("#photo"), r = photo.getBoundingClientRect();
  const at = ev => [clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)];
  const [x, y] = at(e); let box = null;
  photo.setPointerCapture(e.pointerId);
  photo.insertAdjacentHTML("beforeend", mark([x, y, x, y])); const el = photo.lastElementChild;
  photo.onpointermove = ev => { const [u, v] = at(ev); box = [Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)]; Object.assign(el.style, { left: box[0] * 100 + "%", top: box[1] * 100 + "%", width: (box[2] - box[0]) * 100 + "%", height: (box[3] - box[1]) * 100 + "%" }); };
  photo.onpointercancel = () => render();
  photo.onpointerup = () => {
    photo.onpointermove = photo.onpointerup = null;
    if (!box || box[2] - box[0] < .02 || box[3] - box[1] < .02) return render();
    openSheet(`<div class="top"><h2>What is this piece?</h2></div><div class="row">${Object.entries(CATS).map(([c, v]) => `<button class="chip" data-act="markAs" data-cat="${c}" data-box="${box.join()}">${v[1]}</button>`).join("")}</div>`);
  };
}
async function addLook(source) {
  toast("Looking for garments…");
  const body = new FormData(); body.append(typeof source === "string" ? "url" : "photo", source);
  setLook(await api("/inspirations", "POST", body)); toastEl.classList.remove("on");
  location.hash = "inspire"; render();
}
function setLook(l) { look = l; const at = db.inspirations.findIndex(x => x.id === l.id); if (at < 0) db.inspirations.unshift(l); else db.inspirations[at] = l; }

// ---------- laundry ----------
function laundryView() {
  const of = s => db.items.filter(i => i.status === s), dirty = of("dirty"), washing = of("washing");
  const soon = of("ready").filter(i => i.wash_after && i.wears > 0);
  const pile = (s, title, list, all, next, nextText, none) => `<section class="pile ${s}"><header><h2>${ICON[s]}${title}</h2>${all && list.length ? `<button class="btn main" data-act="all" data-from="${s}" data-status="${next}">${all}</button>` : ""}</header>
    ${list.length ? `<ul>${list.map(i => `<li><img src="${media(i.cutout)}" alt=""><div>${esc(i.name)}${s === "ready" ? `<br><span class="soft">${i.wears} of ${i.wash_after} wears</span>` : ""}</div><button class="btn" data-act="status" data-id="${i.id}" data-status="${next}" aria-label="${nextText}: ${esc(i.name)}">${nextText}</button></li>`).join("")}</ul>` : `<p class="soft">${none}</p>`}</section>`;
  return `<div class="head"><h1>${dirty.length ? `${plural(dirty.length, "piece")} to wash` : washing.length ? `${plural(washing.length, "piece")} in the wash` : "Everything is clean"}</h1></div><div class="piles">
    ${pile("dirty", "Needs wash", dirty, "Wash all", "washing", "Wash", "Pieces land here once they reach their number of wears.")}
    ${pile("washing", "In the wash", washing, "All clean", "ready", "Clean", "Nothing is being washed.")}
    ${pile("ready", "Worn, still fine", soon, "", "dirty", "To wash", "Pieces you've worn but can wear again show here.")}</div>`;
}

// ---------- routing and events ----------
const TABS = { closet: ["Closet", closetView], dress: ["Dress", dressView], inspire: ["Inspire", inspireView], laundry: ["Laundry", laundryView] };
const current = () => TABS[location.hash.slice(1)] ? location.hash.slice(1) : "closet";
function render() {
  const tab = current(), dirty = db.items.filter(i => i.status === "dirty").length;
  const scrolls = [...view.querySelectorAll(".hang, .tray, .chips")].map(e => e.scrollLeft), same = view.dataset.tab === tab;
  const focus = view.contains(document.activeElement) && document.activeElement.dataset;
  const key = focus && Object.entries(focus).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, c => "-" + c.toLowerCase())}="${CSS.escape(v)}"]`).join("");
  $("#nav").innerHTML = Object.entries(TABS).map(([k, [t]]) => `<a href="#${k}"${k === tab ? ' aria-current="page"' : ""}>${ICON[k]}${t}${k === "laundry" && dirty ? `<b aria-label="${dirty} to wash">${dirty}</b>` : ""}</a>`).join("");
  view.innerHTML = TABS[tab][1]();
  view.dataset.tab = tab;
  if (same) { view.querySelectorAll(".hang, .tray, .chips").forEach((e, n) => { e.scrollLeft = scrolls[n] || 0; }); if (key) $(key, view)?.focus({ preventScroll: true }); }
  if (tab === "dress") showTips();
}
addEventListener("hashchange", () => run(async () => {
  marking = false; toastEl.classList.remove("on");
  if (current() === "inspire" && look) setLook(await api(`/inspirations/${look.id}`)); // closet may have changed
  render(); scrollTo(0, 0); view.focus({ preventScroll: true });
}));
const refreshLook = async () => { if (look && current() === "inspire") setLook(await api(`/inspirations/${look.id}`)); };
const goto = tab => { if (current() === tab) render(); else location.hash = tab; };

const ACTS = {
  item: d => itemSheet(+d.id),
  onlyReady() { ui.onlyReady = !ui.onlyReady; render(); },
  close: () => sheet.close(),
  async sheetStatus(d) { await setStatus([+d.id], d.status); await refreshLook(); render(); sheet.close(); },
  async recut(d) { toast("Cutting out…"); merge([await api(`/items/${d.id}/cutout`, "POST", { mode: d.mode })]); await refreshLook(); render(); itemSheet(+d.id); toast("Cut-out updated"); },
  async tryItem(d) { await place(+d.id); ui.tray = item(+d.id).category; sheet.close(); goto("dress"); },
  async wearOne(d) { sheet.close(); await wear([+d.id]); },
  async deleteItem(d) {
    const i = item(+d.id); if (!confirm(`Delete ${i.name}? It also leaves your saved outfits.`)) return;
    await api(`/items/${d.id}`, "DELETE"); room.pieces = room.pieces.filter(p => p.item_id !== i.id); room.sel = null;
    Object.assign(db, await api("")); await refreshLook(); sheet.close(); render(); toast(`${i.name} deleted`);
  },
  tray(d) { ui.tray = d.cat; render(); },
  trayReady() { ui.trayReady = !ui.trayReady; render(); },
  async pick(d) { const id = +d.id; if (room.pieces.some(p => p.item_id === id)) { room.pieces = room.pieces.filter(p => p.item_id !== id); room.sel = null; } else await place(id); render(); },
  tool: d => useTool(d.tool),
  async togglePhoto() { room.onPhoto = !room.onPhoto; await wearLook(room.pieces.map(p => p.item_id)); render(); },
  async deletePhoto() { if (!confirm("Remove your photo from the dressing room?")) return; await api("/profile", "DELETE"); db.profile = null; room.onPhoto = false; await wearLook(room.pieces.map(p => p.item_id)); render(); },
  wearLook: () => wear(room.pieces.map(p => p.item_id)),
  saveLook() { openSheet(`<form data-form="outfit"><div class="top"><h2>Save outfit</h2></div><label class="field"><span>Name</span><input type="text" name="name" maxlength="60" required placeholder="Friday dinner"></label><div class="row"><button class="btn main">Save outfit</button><button type="button" class="btn" data-act="close">Cancel</button></div></form>`); },
  clearLook() { room.pieces = []; room.sel = null; render(); },
  openLook(d) { const o = db.outfits.find(o => o.id === +d.id); room.pieces = structuredClone(o.layout.pieces); room.onPhoto = o.layout.on_photo && !!db.profile; room.sel = null; render(); scrollTo({ top: 0 }); },
  async deleteLook(d) { const o = db.outfits.find(o => o.id === +d.id); if (!confirm(`Delete ${o.name}?`)) return; await api(`/outfits/${o.id}`, "DELETE"); db.outfits = db.outfits.filter(x => x !== o); render(); },
  async openInspo(d) { setLook(await api(`/inspirations/${d.id}`)); render(); scrollTo(0, 0); },
  backInspo() { look = null; marking = false; render(); },
  mark() { marking = !marking; render(); },
  async markAs(d) { sheet.close(); marking = false; setLook(await api(`/inspirations/${look.id}/pieces`, "POST", { category: d.cat, box: d.box.split(",").map(Number) })); render(); },
  async dropPiece(d) { setLook(await api(`/inspirations/${look.id}/pieces/${d.piece}`, "DELETE")); render(); },
  async deleteInspo() { if (!confirm("Delete this look?")) return; await api(`/inspirations/${look.id}`, "DELETE"); db.inspirations = db.inspirations.filter(l => l.id !== look.id); look = null; render(); },
  async tryInspo() { await wearLook(look.result.picks); goto("dress"); },
  status: d => setStatus([+d.id], d.status),
  all: d => setStatus(db.items.filter(i => i.status === d.from).map(i => i.id), d.status),
};
document.addEventListener("click", e => { const b = e.target.closest("[data-act]"); if (b && ACTS[b.dataset.act]) run(() => ACTS[b.dataset.act](b.dataset)); });
sheet.addEventListener("click", e => { if (e.target === sheet) sheet.close(); });
sheet.addEventListener("close", () => { if (marking) render(); });

document.addEventListener("change", e => {
  const el = e.target, d = el.dataset;
  if (d.file) { const files = [...el.files]; el.value = ""; if (files.length) run(() => FILES[d.file](files)); return; }
  if (!d.change) return;
  run(async () => {
    if (d.change === "note") { await api(`/inspirations/${look.id}/note`, "PUT", { note: el.value }); look.note = el.value; toast("Note saved"); return; }
    if (d.change === "pieceCat") { setLook(await api(`/inspirations/${look.id}/pieces/${d.piece}?category=${el.value}`, "PATCH")); return render(); }
    const value = d.change === "wash_after" ? parseInt(el.value, 10) : el.value.trim();
    if (value === "" || Number.isNaN(value)) { el.value = item(+d.id)[d.change]; return; }
    merge([await api(`/items/${d.id}`, "PATCH", { [d.change]: value })]);
    await refreshLook(); render();
  });
});
const FILES = {
  items: addItems,
  inspire: f => addLook(f[0]),
  async profile(f) { toast("Reading your photo…"); const b = new FormData(); b.append("photo", f[0]); db.profile = await api("/profile", "POST", b); room.onPhoto = true; await wearLook(room.pieces.map(p => p.item_id)); render(); toast("Photo added"); },
};
document.addEventListener("submit", e => {
  e.preventDefault(); const f = e.target;
  run(async () => {
    if (f.dataset.form === "pin") return addLook(f.url.value);
    const name = f.elements.name.value.trim(); if (!name) return;
    db.outfits.unshift(await api("/outfits", "POST", { name, layout: { aspect: aspect(), on_photo: room.onPhoto, pieces: room.pieces } }));
    sheet.close(); render(); toast(`${name} saved`);
  });
});
document.addEventListener("paste", e => {
  if (current() !== "inspire") return;
  const file = [...e.clipboardData.files].find(f => f.type.startsWith("image/"));
  if (file) { e.preventDefault(); run(() => addLook(file)); }
});

run(async () => { Object.assign(db, await api("")); render(); });
