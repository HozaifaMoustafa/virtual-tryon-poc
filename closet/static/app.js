import { DEFAULT_BODY, Figure } from "./figure.js";
import { api, device, media } from "./server.js"; // the phone and web builds swap this for device/index.js

const $ = (s, el = document) => el.querySelector(s);
const view = $("#view"), sheet = $("#sheet"), toastEl = $("#toast");
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const CATS = {
  top: ["Tops", "Top"], bottom: ["Bottoms", "Bottom"], dress: ["Dresses", "Dress"],
  outerwear: ["Jackets", "Jacket"], shoes: ["Shoes", "Shoes"], bag: ["Bags", "Bag"], accessory: ["Accessories", "Accessory"],
};
const STATUS = { ready: "Ready", dirty: "Needs wash", washing: "In the wash" };
const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const TUB = '<path d="M3 7l2 13h14l2-13"/><path d="M4 11c2-2 4-2 6 0s4 2 6 0 3-1.500 4-1"/>';
const ICON = {
  ready: svg('<circle cx="12" cy="12" r="9"/><path d="M8 12.500l3 3 5.500-6.500"/>'), dirty: svg(TUB),
  washing: svg('<rect x="4" y="3" width="16" height="18" rx="3"/><circle cx="12" cy="13" r="4.500"/><path d="M8 6.500h.01M11 6.500h.01"/>'),
  closet: svg('<path d="M10 7a2 2 0 1 1 2.600 1.900c-.4.200-.6.500-.6 1.100L21 16.500a1 1 0 0 1-.6 1.800H3.600a1 1 0 0 1-.6-1.800L12 10"/>'),
  tryon: svg('<circle cx="12" cy="5" r="2.500"/><path d="M7 11.500c1.500-1.500 3-2 5-2s3.500.5 5 2M9 10.500V21M15 10.500V21M9 16h6"/>'),
  ideas: svg('<path d="M12 3l2 5.500L20 10l-6 2-2 6-2-6-6-2 6-1.500z"/><path d="M19 16v4M17 18h4"/>'),
  laundry: svg(TUB), plus: svg('<path d="M12 5v14M5 12h14"/>'), x: svg('<path d="M6 6l12 12M18 6L6 18" stroke-width="3"/>'), close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  heart: svg('<path d="M12 20S4 15 4 9.200A4.200 4.200 0 0 1 12 7a4.200 4.200 0 0 1 8 2.200C20 15 12 20 12 20z"/>'),
  search: svg('<circle cx="11" cy="11" r="6.500"/><path d="M16 16l4 4"/>'), person: svg('<circle cx="12" cy="8" r="4"/><path d="M4.500 20c1-4 4-5.500 7.500-5.500s6.500 1.500 7.500 5.500"/>'),
  walk: svg('<circle cx="13" cy="4.500" r="1.800"/><path d="M12.500 8.500L11 14l3.500 3 .5 4M11 14l-1.500 4L7 21M12.500 8.500L9 10l-1.500 3M12.500 8.500l2 3 3 1"/>'),
  turn: svg('<path d="M4 12c0-2.200 3.600-4 8-4s8 1.800 8 4-3.600 4-8 4"/><path d="M14.500 13L12 16l3 2.500"/>'),
  device: svg('<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 17.500h2"/>'),
  near: svg('<circle cx="11" cy="11" r="6.500"/><path d="M16 16l4 4M11 8.500v5M8.500 11h5"/>'),
};

const db = { items: [], outfits: [], inspirations: [], models_ready: true };
const item = id => db.items.find(i => i.id === id);
const ui = { tab: "clothes", query: "", only: "", cat: "", tray: "top", seed: 0 };
let worn = []; // ids on the figure. Survives switching tabs.
let ideas = null, look = null, marking = false, product = null;

// ---------- plumbing ----------
let toastTimer;
function toast(text, undo) {
  (sheet.open ? sheet : document.body).append(toastEl); // stay above an open sheet
  toastEl.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button">Undo</button>' : ""}`;
  if (undo) $("button", toastEl).onclick = () => { toastEl.classList.remove("on"); run(undo); };
  toastEl.classList.add("on"); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("on"), undo ? 8000 : 5000);
}
const run = async fn => { try { return await fn(); } catch (e) { toast(e.message); } };
const merge = items => { ideas = null; for (const i of items) { const at = db.items.findIndex(x => x.id === i.id); if (at < 0) db.items.unshift(i); else db.items[at] = i; } };
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
const memory = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private browsing */ } } };

async function setStatus(ids, status) {
  const r = await api("/status", "POST", { ids, status }); merge(r.items); render();
  const what = r.items.length === 1 ? r.items[0].name : plural(r.items.length, "piece");
  toast({ ready: `${what} ready to wear`, dirty: `${what} added to the wash pile`, washing: `${what} in the wash` }[status], () => restore(r.undo));
}
async function wearToday(ids) {
  const r = await api("/wear", "POST", { ids }); merge(r.items); render();
  const wash = r.items.filter(i => i.status === "dirty").length;
  toast(wash ? `Worn today. ${plural(wash, "piece")} to wash after.` : "Worn today", () => restore(r.undo));
}
async function restore(before) { merge((await api("/undo", "POST", before)).items); render(); }

const tag = s => `<span class="tag ${s}">${ICON[s]}${STATUS[s]}</span>`;
const catOptions = c => Object.entries(CATS).map(([k, v]) => `<option value="${k}"${k === c ? " selected" : ""}>${v[1]}</option>`).join("");
const fileButton = (act, text, cls = "", extra = "") => `<label class="btn ${cls}">${text}<input class="file" type="file" accept="image/jpeg,image/png,image/webp" data-file="${act}" ${extra}></label>`;
const heart = (i, cls = "") => `<button class="round heart ${cls}" data-act="heart" data-id="${i.id}" aria-pressed="${!!i.favourite}" aria-label="Favourite ${esc(i.name)}">${ICON.heart}</button>`;
const flat = ids => `<span class="flat">${ids.map(item).filter(Boolean).map(i => `<img class="${i.category}" src="${media(i.cutout)}" alt="" loading="lazy">`).join("")}</span>`;

// ---------- the figure ----------
const stage = document.createElement("div"), canvas = document.createElement("canvas");
stage.className = "stage"; canvas.tabIndex = 0; canvas.setAttribute("role", "img"); stage.append(canvas);
let figure, starting, body = { ...DEFAULT_BODY, ...memory.get("figure") };
let quick = true; // no turn the first time something goes on
async function dressFigure() {
  canvas.setAttribute("aria-label", `Your figure${worn.length ? ` wearing ${worn.map(id => item(id).name).join(", ")}` : ""}. Arrow keys turn it.`);
  try {
    figure = await (starting ??= Figure.create(canvas).then(f => { f.setBody(body); return f; }));
  } catch { starting = null; const box = $(".msg", stage); if (box) box.textContent = "Your browser can't show the 3D figure. Turn on WebGL or try another browser."; return; }
  await figure.wear(worn.map(item).filter(i => i.category !== "accessory").map(i => ({ id: `${i.cutout}/${i.back}`, kind: i.category, src: media(i.cutout), back: i.back && media(i.back) })), { turn: !quick });
  quick = false;
}
function putOn(id) {
  const kind = item(id).category, clash = { dress: ["top", "bottom"], top: ["dress"], bottom: ["dress"] }[kind] ?? [];
  worn = worn.filter(w => { const c = item(w).category; return (c !== kind || kind === "accessory") && !clash.includes(c); }); worn.push(id);
  const order = Object.keys(CATS); worn.sort((a, b) => order.indexOf(item(a).category) - order.indexOf(item(b).category));
}
function wearIds(ids) { worn = []; ids.filter(item).forEach(putOn); goto("tryon"); }

// ---------- closet ----------
const filtered = () => { const q = ui.query.trim().toLowerCase(); return db.items.filter(i => (!ui.cat || i.category === ui.cat) && (ui.only !== "fav" || i.favourite) && (ui.only !== "ready" || i.status === "ready") && (!q || `${i.name} ${i.brand} ${CATS[i.category].join(" ")}`.toLowerCase().includes(q))); };
const cards = () => filtered().map(i => `<article class="card ${i.status === "ready" ? "" : "away"}"><div class="picwrap"><button class="pic" data-act="item" data-id="${i.id}" aria-label="${esc(i.name)}, ${STATUS[i.status]}"><img src="${media(i.cutout)}" alt="" loading="lazy"></button>
    ${i.status === "ready" ? "" : tag(i.status)}${heart(i)}<button class="round pop" data-act="tryItem" data-id="${i.id}" aria-label="Try on ${esc(i.name)}" title="Try it on">${ICON.tryon}</button></div>
    <strong>${esc(i.name)}</strong><span class="soft">${esc([i.brand, i.price].filter(Boolean).join(", ") || CATS[i.category][1])}</span></article>`).join("") || '<p class="soft">Nothing matches. Try another word or filter.</p>';
function closetView() {
  if (!db.items.length) return `<div class="head"><h1>Closet</h1></div><div class="empty"><h2>Add your first pieces</h2><p>Use photos from your phone, one piece in each, or paste the link of something you bought online.</p><button class="btn main" data-act="add">Add pieces</button>${device ? `<button class="btn plain" data-act="device">${device.install() ? "Install or restore a backup" : "Restore a backup"}</button>` : ""}</div>`;
  const ready = db.items.filter(i => i.status === "ready").length, chip = (k, v, text) => `<button class="chip" data-act="filter" data-key="${k}" data-value="${v}" aria-pressed="${ui[k] === v}">${text}</button>`;
  return `<div class="head"><div><h1>Closet</h1><p class="soft">${ready} of ${db.items.length} ready</p></div>
      <div class="seg"><button data-act="tab" data-tab="clothes" aria-pressed="${ui.tab === "clothes"}">Clothes</button><button data-act="tab" data-tab="outfits" aria-pressed="${ui.tab === "outfits"}">Outfits</button></div>${deviceButton()}</div>
    ${ui.tab === "outfits" ? outfitsView() : `<div class="bar"><div class="search">${ICON.search}<input type="search" id="search" placeholder="Search your closet" aria-label="Search your closet" value="${esc(ui.query)}"></div></div>
    <div class="chips">${chip("only", "fav", "Favourites")}${chip("only", "ready", "Ready")}${Object.entries(CATS).filter(([c]) => db.items.some(i => i.category === c)).map(([c, [t]]) => chip("cat", c, t)).join("")}</div><div class="grid" id="cards">${cards()}</div>`}`;
}
const pieces = o => o.layout.pieces.map(p => p.item_id);
function outfitsView() {
  if (!db.outfits.length) return `<div class="empty"><h2>No saved outfits yet</h2><p>Dress your figure and save the looks you like.</p><a class="btn main" href="#tryon">Open try on</a></div>`;
  return `<div class="grid">${db.outfits.map(o => { const wait = pieces(o).map(item).filter(i => i && i.status !== "ready"); return `<article class="card"><div class="picwrap"><button style="display:block;width:100%" data-act="openOutfit" data-id="${o.id}" aria-label="Try on ${esc(o.name)}">${flat(pieces(o))}</button></div>
    <strong>${esc(o.name)}</strong><span class="soft">${wait.length ? `Waiting for ${esc(wait.map(i => i.name).join(", "))}` : "Ready to wear"}</span><button class="btn danger" style="padding-left:0" data-act="deleteOutfit" data-id="${o.id}">Delete</button></article>`; }).join("")}</div>`;
}

// ---------- this device (phone and web apps only) ----------
const deviceButton = () => device ? `<button class="round" data-act="device" aria-label="Backup and app" title="Backup and app">${ICON.device}</button>` : "";
function deviceSheet() {
  const how = device.install();
  openSheet(`${title("Kept on this device", "The app never sends your clothes, photos or figure anywhere. Nobody else has a copy, so keep a backup.")}
    ${how ? `<div class="field"><h2>Install the app</h2><p>${how === "button" ? "Opens from your home screen, works offline, and stops the browser clearing your closet." : esc(how)}</p>${how === "button" ? '<button class="btn main" data-act="install">Install app</button>' : ""}</div>` : ""}
    <div class="field"><h2>Backup</h2><p>One file with every piece, picture, outfit and idea. Use it to move to a new phone.</p><div class="row"><button class="btn ${how ? "" : "main"}" data-act="backup">Save a backup</button><label class="btn">Restore a backup<input class="file" type="file" data-file="restore"></label></div></div>`);
}

// ---------- adding ----------
function openSheet(html) { sheet.innerHTML = html; sheet.scrollTop = 0; if (!sheet.open) sheet.showModal(); }
const title = (text, sub = "") => `<div class="title"><div><h2>${text}</h2>${sub ? `<p class="soft">${sub}</p>` : ""}</div><button class="round" data-act="close" aria-label="Close">${ICON.close}</button></div>`;
const addSheet = () => openSheet(`${title("Add pieces")}
  <div class="field"><p>From your photos. One piece in each picture, and the background is removed for you.</p>${fileButton("items", "Choose photos", "main", "multiple")}</div>
  <form class="field" data-form="store"><p>From the shop. Paste the product page and pick the pictures you want.</p><div class="row" style="flex-wrap:nowrap"><input type="url" name="url" required placeholder="https://" aria-label="Link to the product page"><button class="btn">Find pictures</button></div></form>`);
function storeSheet() {
  const p = product;
  openSheet(`${title("Pictures from the shop", "The first one you tick is worn by your figure. A picture of the piece alone works best.")}<form class="field" style="gap:18px" data-form="storeItem">
    <div class="choose">${p.images.map((u, n) => `<label><img src="${esc(u)}" alt="Picture ${n + 1}" referrerpolicy="no-referrer"><input type="checkbox" name="image" value="${n}" aria-label="Use picture ${n + 1}"></label>`).join("")}</div>
    <label class="field"><span>Name</span><input type="text" name="name" maxlength="60" value="${esc(p.name)}"></label>
    <div class="two"><label class="field"><span>Brand</span><input type="text" name="brand" maxlength="60" value="${esc(p.brand)}"></label><label class="field"><span>Price</span><input type="text" name="price" maxlength="60" value="${esc(p.price)}"></label></div>
    <label class="field"><span>Type</span><select name="category"><option value="">Work it out from the picture</option>${catOptions(p.category)}</select></label><button class="btn main">Add to closet</button></form>`);
  product.order = [];
}
async function addItems(files) {
  const added = [], failed = []; if (sheet.open) sheet.close();
  for (const [n, f] of files.entries()) {
    toast(`Adding ${n + 1} of ${files.length}`);
    const form = new FormData(); form.append("photo", f);
    try { const i = await api("/items", "POST", form); merge([i]); added.push(i.id); } catch (e) { failed.push(`${f.name}: ${e.message}`); }
  }
  render();
  if (added.length) openSheet(`${title("Is each one in the right place?")}<div class="shots">${added.map(id => `<div class="shot"><img src="${media(item(id).cutout)}" alt="${esc(item(id).name)}" style="object-fit:contain;padding:10px"><select data-change="category" data-id="${id}" aria-label="Type of ${esc(item(id).name)}">${catOptions(item(id).category)}</select></div>`).join("")}</div><button class="btn main" data-act="close">Done</button>`);
  toast(failed.length ? failed[0] + (failed.length > 1 ? ` (${failed.length} photos not added)` : "") : `${plural(added.length, "piece")} added`);
}

// ---------- one piece ----------
function itemSheet(id) {
  const i = item(id), all = [i.photo, ...i.photos], shown = i.last_worn ? `Last worn ${new Date(i.last_worn + "T12:00").toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${plural(i.wears, "wear")} since the last wash.` : "Not worn yet.";
  openSheet(`<div class="title"><div><h2>${esc(i.name)}</h2><p class="soft">${esc([i.brand, i.price].filter(Boolean).join(", "))}</p></div><div class="row" style="flex-wrap:nowrap">${heart(i)}<button class="round" data-act="close" aria-label="Close">${ICON.close}</button></div></div>
    <div class="gallery" tabindex="0" aria-label="Pictures"><img class="cut" src="${media(i.cutout)}" alt="${esc(i.name)}">${all.map((p, n) => `<img src="${media(p)}" alt="Picture ${n + 1}" loading="lazy">`).join("")}</div>
    <div class="row"><button class="btn main" data-act="tryItem" data-id="${id}">Try it on</button><button class="btn" data-act="wearOne" data-id="${id}">Worn today</button>${i.store_url ? `<a class="btn" href="${esc(i.store_url)}" target="_blank" rel="noopener noreferrer">Shop page</a>` : ""}</div>
    <fieldset><legend>${shown}</legend><div class="seg wide">${Object.entries(STATUS).map(([s, t]) => `<button data-act="sheetStatus" data-id="${id}" data-status="${s}" aria-pressed="${i.status === s}">${t}</button>`).join("")}</div></fieldset>
    <fieldset><legend>Pictures</legend><div class="shots">${all.map((p, n) => `<div class="shot"><img src="${media(p)}" alt="Picture ${n + 1}" loading="lazy">${n ? `<button class="btn" data-act="mainPhoto" data-id="${id}" data-photo="${p}">Wear this one</button>` : '<span class="soft">Worn by your figure</span>'}
      ${CATS[i.category] && ["top", "dress", "outerwear"].includes(i.category) && n ? `<button class="btn" data-act="backPhoto" data-id="${id}" data-photo="${p}" aria-pressed="${i.back_photo === p}">${i.back_photo === p ? "Shown on the back. Undo" : "Use for the back"}</button>` : ""}${n ? `<button class="btn danger" data-act="dropPhoto" data-id="${id}" data-photo="${p}">Remove</button>` : ""}</div>`).join("")}</div>
      <div class="row" style="margin-top:12px">${fileButton("photos", "Add pictures", "", `multiple data-id="${id}"`)}</div></fieldset>
    <label class="field"><span>Name</span><input type="text" maxlength="60" value="${esc(i.name)}" data-change="name" data-id="${id}"></label>
    <div class="two"><label class="field"><span>Brand</span><input type="text" maxlength="60" value="${esc(i.brand)}" data-change="brand" data-id="${id}"></label><label class="field"><span>Price</span><input type="text" maxlength="60" value="${esc(i.price)}" data-change="price" data-id="${id}"></label>
      <label class="field"><span>Type</span><select data-change="category" data-id="${id}">${catOptions(i.category)}</select></label><label class="field"><span>Wash after wears (0 = never)</span><input type="number" min="0" max="100" value="${i.wash_after}" data-change="wash_after" data-id="${id}"></label></div>
    <label class="field"><span>Shop link</span><input type="url" value="${esc(i.store_url)}" placeholder="https://" data-change="store_url" data-id="${id}"></label>
    <fieldset><legend>If the cut-out looks wrong, cut it out again as</legend><div class="seg wide"><button data-act="recut" data-mode="object" data-id="${id}">A piece alone</button><button data-act="recut" data-mode="garment" data-id="${id}">Worn by someone</button><button data-act="recut" data-mode="none" data-id="${id}">Full photo</button></div></fieldset>
    <div><button class="btn danger" data-act="deleteItem" data-id="${id}">Delete piece</button></div>`);
}

// ---------- try on ----------
function tryView() {
  const cats = Object.entries(CATS).filter(([c]) => db.items.some(i => i.category === c)); if (!cats.some(([c]) => c === ui.tray) && cats[0]) ui.tray = cats[0][0];
  const tray = db.items.filter(i => i.category === ui.tray).sort((a, b) => (a.status !== "ready") - (b.status !== "ready"));
  return `<div class="tryon"><div id="stagehere"></div><div class="controls">
    ${db.items.length ? `<div class="chips">${cats.map(([c, [t]]) => `<button class="chip" data-act="tray" data-cat="${c}" aria-pressed="${ui.tray === c}">${t}</button>`).join("")}</div>
    <div class="tray">${tray.map(i => `<button class="pick ${i.status === "ready" ? "" : "away"}" data-act="pick" data-id="${i.id}" aria-pressed="${worn.includes(i.id)}" aria-label="${esc(i.name)}, ${STATUS[i.status]}" title="${esc(i.name)}"><img src="${media(i.cutout)}" alt="" loading="lazy">${i.status === "ready" ? "" : `<span class="tag ${i.status}">${ICON[i.status]}</span>`}</button>`).join("")}</div>
    <ul class="tips" id="tips"></ul><div class="acts"><button class="btn" data-act="saveOutfit" ${worn.length ? "" : "disabled"}>Save outfit</button><button class="btn main" data-act="wearLook" ${worn.length ? "" : "disabled"}>Wear today</button></div>`
    : `<div class="empty"><h2>Nothing to wear yet</h2><p>Add a few pieces and tap them to dress your figure.</p><button class="btn main" data-act="add">Add pieces</button></div>`}</div></div>`;
}
function mountStage() {
  stage.querySelectorAll(".left, .right, .msg").forEach(e => e.remove());
  stage.insertAdjacentHTML("beforeend", `<div class="left">${worn.map(item).map(i => `<div class="on"><button data-act="item" data-id="${i.id}" aria-label="${esc(i.name)}, ${STATUS[i.status]}" title="${esc(i.name)}"><img src="${media(i.cutout)}" alt=""></button><button class="off" data-act="takeOff" data-id="${i.id}" aria-label="Take off ${esc(i.name)}"><span>${ICON.x}</span></button>${i.status === "ready" ? "" : `<i class="dot ${i.status}"></i>`}</div>`).join("")}</div>
    <div class="right"><button class="round" data-act="figure" aria-label="Edit your figure" title="Edit your figure">${ICON.person}</button><button class="round" data-act="walk" aria-pressed="${figure?.mode === "walk"}" aria-label="Walk" title="Walk">${ICON.walk}</button><button class="round" data-act="turn" aria-label="Turn around" title="Turn around">${ICON.turn}</button><button class="round" data-act="near" aria-pressed="${figure?.zoom > 1}" aria-label="Look closer" title="Look closer">${ICON.near}</button></div>
    <p class="msg soft">${worn.length || !db.items.length ? "" : "Tap a piece to put it on. Drag to turn."}</p>`);
  $("#stagehere").replaceWith(stage); figure?.resize();
}
let tipsFor = 0;
async function showTips() {
  const turn = ++tipsFor; if (!$("#tips") || !worn.length) return;
  const tips = await run(() => api("/advice", "POST", { ids: worn })); if (!tips || turn !== tipsFor || !$("#tips")) return;
  $("#tips").innerHTML = tips.slice(0, 2).map(t => `<li><span>${esc(t.text)}</span>${t.add ? `<button class="btn" data-act="pick" data-id="${t.add}">Swap</button>` : ""}</li>`).join("");
}

// The figure's settings, and any photo used to pick colours, never leave this device.
const SKINS = ["#f3d3bf", "#e5b899", "#d09a75", "#b57b55", "#8f5b3b", "#6b4129", "#472b1d"], HAIRS = ["#17120f", "#2b1d16", "#5a3a25", "#8d5a34", "#c49a62", "#a5a09b", "#7c2f1e", "#35465e", "#e8e0d6"];
const STYLES = { long: "Long", bob: "Bob", short: "Short", scarf: "Headscarf", none: "None" };
let sampling = null;
function figureSheet() {
  const sw = (key, list) => `<div class="swatches">${[...new Set([...list, body[key]])].map(c => `<button data-act="colour" data-key="${key}" data-value="${c}" style="background:${esc(c)}" aria-pressed="${body[key] === c}" aria-label="${key === "skin" ? "Skin" : "Hair"} colour ${esc(c)}"></button>`).join("")}</div>`;
  const range = (key, text, lo, hi, step) => `<label class="field"><span>${text}</span><input type="range" min="${lo}" max="${hi}" step="${step}" value="${body[key]}" data-body="${key}"></label>`;
  const keep = sheet.open && $("[data-body]", sheet) ? sheet.scrollTop : 0;
  openSheet(`${title("Your figure", "Saved on this device only.")}
    ${range("masc", "Shape: feminine to masculine", 0, 1, .02)}${range("build", "Build: slim to full", -1, 1, .05)}${range("height", `Height: <b id="cm">${body.height}</b> cm`, 145, 200, 1)}
    <fieldset><legend>Skin</legend>${sw("skin", SKINS)}</fieldset>
    <fieldset><legend>Hair</legend><div class="chips" style="margin:0 -20px 8px;padding:3px 20px">${Object.entries(STYLES).map(([k, t]) => `<button class="chip" data-act="hairstyle" data-value="${k}" aria-pressed="${body.style === k}">${t}</button>`).join("")}</div>${sw("hair", HAIRS)}</fieldset>
    <fieldset><legend>Match colours from your own photo. It stays on this device and is never uploaded.</legend>${sampling ? `<div class="seg" style="margin-bottom:10px"><button data-act="sampleFor" data-value="skin" aria-pressed="${sampling.key === "skin"}">Tap your skin</button><button data-act="sampleFor" data-value="hair" aria-pressed="${sampling.key === "hair"}">Tap your hair</button></div><div class="sample"></div>` : fileButton("sample", "Choose my photo")}</fieldset>
    <button class="btn main" data-act="close">Done</button>`);
  if (sampling) $(".sample", sheet).append(sampling.canvas);
  sheet.scrollTop = keep;
}
function setBody(change) { body = { ...body, ...change }; memory.set("figure", body); if (figure) { figure.setBody(body); figure.dress(); } }
async function loadSample(file) {
  const im = await createImageBitmap(file).catch(() => { throw new Error("That file isn't a photo we can read. Use JPG, PNG or WebP."); });
  const c = document.createElement("canvas"), k = Math.min(1, 700 / Math.max(im.width, im.height)); c.width = im.width * k; c.height = im.height * k;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(im, 0, 0, c.width, c.height); im.close();
  c.addEventListener("click", e => {
    const r = c.getBoundingClientRect(), u = (e.clientX - r.left) / r.width * c.width, v = (e.clientY - r.top) / r.height * c.height, d = x.getImageData(clamp(u - 5, 0, c.width - 11), clamp(v - 5, 0, c.height - 11), 11, 11).data, mid = k => [...d].filter((_, i) => i % 4 === k).sort((a, b) => a - b)[60];
    setBody({ [sampling.key]: `#${[0, 1, 2].map(k => mid(k).toString(16).padStart(2, "0")).join("")}` }); if (sampling.key === "skin") sampling.key = "hair"; figureSheet();
  });
  sampling = { canvas: c, key: "skin" }; figureSheet();
}

// ---------- ideas ----------
function ideasView() {
  if (look) return lookView();
  return `<div class="head"><div><h1>Ideas</h1><p class="soft">Looks from pieces that are clean right now.</p></div>${ideas?.length ? '<button class="btn" data-act="shuffle">Show others</button>' : ""}</div>
  ${!ideas ? '<p class="soft">Putting looks together.</p>' : ideas.length ? `<div class="grid">${ideas.map((l, n) => `<article class="card"><button style="display:block;width:100%" data-act="openIdea" data-n="${n}" aria-label="Try on this look: ${esc(l.ids.map(id => item(id).name).join(", "))}">${flat(l.ids)}</button><p style="margin-top:8px;font-size:15px;line-height:1.35">${esc(l.reason)}</p></article>`).join("")}</div>` : '<div class="empty"><p>Looks appear here once a top and a bottom, or a dress, are clean.</p></div>'}
  <section class="block"><div class="head"><div><h2>Rebuild a look you like</h2><p class="soft">Add a picture and see which of your own pieces come closest.</p></div></div>
  <div class="adder">${fileButton("inspire", "Upload a picture", "main")}<form data-form="pin"><input type="url" name="url" required placeholder="Pinterest link" aria-label="Pinterest link"><button class="btn">Add</button></form></div>
  ${db.models_ready ? "" : '<p class="soft" style="margin-top:8px">Garments aren\'t found automatically yet. Run <code>python -m closet.download_models</code>, or mark pieces by hand.</p>'}
  <div class="pins">${db.inspirations.map(l => `<button data-act="openInspo" data-id="${l.id}"><img src="${media(l.photo)}" alt="Saved look" loading="lazy"></button>`).join("")}</div></section>`;
}
function lookView() {
  const r = look.result, heading = !look.pieces.length ? "Mark the pieces you like" : r.matched === r.total ? "You can rebuild this look" : r.matched ? `You have ${r.matched} of ${r.total} pieces` : "Nothing close in your closet yet";
  return `<button class="btn plain" style="padding-left:0" data-act="backInspo">Back to ideas</button><div class="head"><h1>${heading}</h1></div>
  <div class="split"><div><div class="photo ${marking ? "marking" : ""}" id="photo"><img src="${media(look.photo)}" alt="The look you saved" draggable="false">${look.pieces.map(p => mark(p.box, CATS[p.category][1])).join("")}</div>
      <div class="row" style="margin-top:12px"><button class="btn" data-act="mark" aria-pressed="${marking}">${marking ? "Cancel" : "Mark a piece"}</button><button class="btn danger" data-act="deleteInspo">Delete look</button></div>
      <p class="soft" style="margin-top:8px">${marking ? "Drag a box around one piece in the picture." : look.pieces.length ? `${device ? "Bags" : "Shoes, bags"} and accessories need to be marked by hand.` : "No garments were found automatically. Mark each piece with a box."}</p></div>
    <div>${look.pieces.map((p, n) => { const m = r.pieces[n]; return `<section class="match"><header><div class="dots" aria-hidden="true">${p.colors.map(c => `<span style="background:${esc(c.hex)}"></span>`).join("")}</div>
        <select data-change="pieceCat" data-piece="${p.id}" aria-label="Type of piece">${catOptions(p.category)}</select><button class="btn danger" data-act="dropPiece" data-piece="${p.id}">Remove</button></header>
        <p>${esc(m.comment)}</p><div class="tray">${m.matches.map(x => { const i = item(x.item_id); return `<button class="pick ${x.ready ? "" : "away"}" data-act="item" data-id="${i.id}" aria-pressed="${m.pick === i.id}" title="${esc(i.name)}: ${x.closeness}" aria-label="${esc(i.name)}, ${x.closeness} colour, ${STATUS[i.status]}"><img src="${media(i.cutout)}" alt="">${x.ready ? "" : `<span class="tag ${i.status}">${ICON[i.status]}</span>`}</button>`; }).join("")}</div></section>`; }).join("")}
      <button class="btn main" data-act="tryInspo" ${r.picks.length ? "" : "disabled"}>Try it on with my pieces</button>
      <label class="field" style="margin-top:18px"><span>Your notes</span><textarea maxlength="2000" data-change="note" placeholder="What do you like about this look?">${esc(look.note)}</textarea></label></div></div>`;
}
const mark = (b, text) => `<div class="mark" style="left:${b[0] * 100}%;top:${b[1] * 100}%;width:${(b[2] - b[0]) * 100}%;height:${(b[3] - b[1]) * 100}%">${text ? `<i>${text}</i>` : ""}</div>`;
view.addEventListener("pointerdown", e => {
  if (!marking || !e.target.closest(".photo")) return; e.preventDefault();
  const photo = $("#photo"), r = photo.getBoundingClientRect(), at = ev => [clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)], [x, y] = at(e); let box = null;
  photo.setPointerCapture(e.pointerId); photo.insertAdjacentHTML("beforeend", mark([x, y, x, y])); const el = photo.lastElementChild;
  photo.onpointermove = ev => { const [u, v] = at(ev); box = [Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)]; Object.assign(el.style, { left: box[0] * 100 + "%", top: box[1] * 100 + "%", width: (box[2] - box[0]) * 100 + "%", height: (box[3] - box[1]) * 100 + "%" }); };
  photo.onpointercancel = () => render();
  photo.onpointerup = () => {
    photo.onpointermove = photo.onpointerup = null; if (!box || box[2] - box[0] < .02 || box[3] - box[1] < .02) return render();
    openSheet(`${title("What is this piece?")}<div class="row">${Object.entries(CATS).map(([c, v]) => `<button class="btn" data-act="markAs" data-cat="${c}" data-box="${box.join()}">${v[1]}</button>`).join("")}</div>`);
  };
});
async function addLook(source) {
  toast("Looking for garments"); const form = new FormData(); form.append(typeof source === "string" ? "url" : "photo", source);
  setLook(await api("/inspirations", "POST", form)); toastEl.classList.remove("on"); goto("ideas"); scrollTo(0, 0);
}
function setLook(l) { look = l; const at = db.inspirations.findIndex(x => x.id === l.id); if (at < 0) db.inspirations.unshift(l); else db.inspirations[at] = l; }

// ---------- laundry ----------
function laundryView() {
  const of = s => db.items.filter(i => i.status === s), dirty = of("dirty"), washing = of("washing"), soon = of("ready").filter(i => i.wash_after && i.wears > 0);
  const pile = (s, name, list, all, next, nextText, none) => `<section class="pile ${s}"><header><h2>${ICON[s]}${name}</h2>${all && list.length ? `<button class="btn main" data-act="all" data-from="${s}" data-status="${next}">${all}</button>` : ""}</header>
    ${list.length ? `<ul>${list.map(i => `<li><img src="${media(i.cutout)}" alt=""><div>${esc(i.name)}${s === "ready" ? `<br><span class="soft">${i.wears} of ${i.wash_after} wears</span>` : ""}</div><button class="btn" data-act="status" data-id="${i.id}" data-status="${next}" aria-label="${nextText}: ${esc(i.name)}">${nextText}</button></li>`).join("")}</ul>` : `<p class="soft">${none}</p>`}</section>`;
  return `<div class="head"><div><h1>Laundry</h1><p class="soft">${dirty.length ? `${plural(dirty.length, "piece")} to wash` : washing.length ? `${plural(washing.length, "piece")} in the wash` : "Everything is clean"}</p></div></div><div class="piles">
    ${pile("dirty", "Needs wash", dirty, "Wash all", "washing", "Wash", "Pieces land here once they reach their number of wears.")}${pile("washing", "In the wash", washing, "All clean", "ready", "Clean", "Nothing is being washed.")}${pile("ready", "Worn, still fine", soon, "", "dirty", "To wash", "Pieces you've worn but can wear again show here.")}</div>`;
}

// ---------- routing and events ----------
const TABS = { closet: ["Closet", closetView], tryon: ["Try on", tryView], ideas: ["Ideas", ideasView], laundry: ["Laundry", laundryView] };
const current = () => TABS[location.hash.slice(1)] ? location.hash.slice(1) : "closet";
function render() {
  const tab = current(), dirty = db.items.filter(i => i.status === "dirty").length; worn = worn.filter(item);
  const scrolls = [...view.querySelectorAll(".tray, .chips")].map(e => e.scrollLeft), same = view.dataset.tab === tab, focus = view.contains(document.activeElement) && document.activeElement.dataset;
  const key = focus && Object.entries(focus).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, c => "-" + c.toLowerCase())}="${CSS.escape(v)}"]`).join("");
  const link = k => `<a href="#${k}"${k === tab ? ' aria-current="page"' : ""}>${ICON[k]}${TABS[k][0]}${k === "laundry" && dirty ? `<b aria-label="${dirty} to wash">${dirty}</b>` : ""}</a>`;
  $("#nav").innerHTML = `${link("closet")}${link("tryon")}<button data-act="add" aria-label="Add pieces" title="Add pieces">${ICON.plus}</button>${link("ideas")}${link("laundry")}`;
  view.innerHTML = TABS[tab][1](); view.dataset.tab = tab;
  if (tab === "tryon") { mountStage(); run(dressFigure); showTips(); }
  if (tab === "ideas" && !look && !ideas) run(loadIdeas);
  if (same) { view.querySelectorAll(".tray, .chips").forEach((e, n) => { e.scrollLeft = scrolls[n] || 0; }); if (key) $(key, view)?.focus({ preventScroll: true }); }
}
async function loadIdeas() { ideas = await api(`/suggestions?seed=${ui.seed}`); if (current() === "ideas" && !look) render(); }
addEventListener("hashchange", () => run(async () => { marking = false; toastEl.classList.remove("on"); await refreshLook(); render(); scrollTo(0, 0); view.focus({ preventScroll: true }); }));
const refreshLook = async () => { if (look && current() === "ideas") setLook(await api(`/inspirations/${look.id}`)); };
const goto = tab => { if (current() === tab) render(); else location.hash = tab; };
async function changed(items, id) { merge(items); await refreshLook(); render(); if (id) { const at = sheet.scrollTop; itemSheet(id); sheet.scrollTop = at; } }

const ACTS = {
  add: addSheet, device: deviceSheet, async install() { await device.askInstall(); sheet.close(); },
  async backup() { toast("Preparing your backup"); if (await device.backup()) toast("Backup ready. Keep the file somewhere safe."); else toastEl.classList.remove("on"); },
  item: d => itemSheet(+d.id), close: () => sheet.close(),
  tab(d) { ui.tab = d.tab; render(); },
  filter(d) { ui[d.key] = ui[d.key] === d.value ? "" : d.value; render(); },
  async heart(d, el) { const i = item(+d.id); merge([await api(`/items/${i.id}`, "PATCH", { favourite: !i.favourite })]); el.setAttribute("aria-pressed", !i.favourite); if (ui.only === "fav" || sheet.open) render(); },
  async sheetStatus(d) { sheet.close(); await setStatus([+d.id], d.status); if (look) { await refreshLook(); render(); } },
  async recut(d) { toast("Cutting out"); await changed([await api(`/items/${d.id}/cutout`, "POST", { mode: d.mode })], +d.id); sheet.scrollTop = 0; toast("Cut-out updated"); },
  async mainPhoto(d) { toast("Cutting out"); await changed([await api(`/items/${d.id}/main`, "POST", { photo: d.photo })], +d.id); toast("Your figure wears this picture now"); },
  async backPhoto(d) { const on = item(+d.id).back_photo === d.photo; toast("Updating the back"); await changed([await api(`/items/${d.id}/back`, "POST", { photo: on ? null : d.photo })], +d.id); toast(on ? "Back picture cleared" : "Shown when your figure turns around"); },
  async dropPhoto(d) { if (confirm("Remove this picture?")) await changed([await api(`/items/${d.id}/photos/${d.photo}`, "DELETE")], +d.id); },
  tryItem(d) { putOn(+d.id); ui.tray = item(+d.id).category; if (sheet.open) sheet.close(); goto("tryon"); },
  async wearOne(d) { sheet.close(); await wearToday([+d.id]); },
  async deleteItem(d) {
    const i = item(+d.id); if (!confirm(`Delete ${i.name}? It also leaves your saved outfits.`)) return;
    await api(`/items/${d.id}`, "DELETE"); ideas = null; Object.assign(db, await api("")); await refreshLook(); sheet.close(); render(); toast(`${i.name} deleted`);
  },
  tray(d) { ui.tray = d.cat; render(); },
  pick(d) { const id = +d.id; if (worn.includes(id)) worn = worn.filter(w => w !== id); else putOn(id); render(); },
  takeOff(d) { worn = worn.filter(w => w !== +d.id); render(); },
  walk(d, el) { if (!figure) return; figure.mode = figure.mode === "walk" ? "stand" : "walk"; el.setAttribute("aria-pressed", figure.mode === "walk"); },
  turn() { if (figure) { figure.yaw += Math.PI; } },
  near(d, el) { if (!figure) return; figure.zoom = figure.zoom > 1 ? 1 : 1.9; figure.aim(); el.setAttribute("aria-pressed", figure.zoom > 1); },
  figure: figureSheet, colour(d) { setBody({ [d.key]: d.value }); figureSheet(); }, hairstyle(d) { setBody({ style: d.value }); figureSheet(); }, sampleFor(d) { sampling.key = d.value; figureSheet(); },
  wearLook: () => wearToday(worn),
  saveOutfit() { openSheet(`${title("Save outfit")}<form class="field" style="gap:18px" data-form="outfit"><label class="field"><span>Name</span><input type="text" name="name" maxlength="60" required placeholder="Friday dinner"></label><button class="btn main">Save outfit</button></form>`); },
  openOutfit: d => wearIds(pieces(db.outfits.find(o => o.id === +d.id))), openIdea: d => wearIds(ideas[d.n].ids),
  async deleteOutfit(d) { const o = db.outfits.find(o => o.id === +d.id); if (!confirm(`Delete ${o.name}?`)) return; await api(`/outfits/${o.id}`, "DELETE"); db.outfits = db.outfits.filter(x => x !== o); render(); },
  async shuffle() { ui.seed++; await loadIdeas(); },
  async openInspo(d) { setLook(await api(`/inspirations/${d.id}`)); render(); scrollTo(0, 0); },
  backInspo() { look = null; marking = false; render(); }, mark() { marking = !marking; render(); },
  async markAs(d) { marking = false; sheet.close(); setLook(await api(`/inspirations/${look.id}/pieces`, "POST", { category: d.cat, box: d.box.split(",").map(Number) })); render(); },
  async dropPiece(d) { setLook(await api(`/inspirations/${look.id}/pieces/${d.piece}`, "DELETE")); render(); },
  async deleteInspo() { if (!confirm("Delete this look?")) return; await api(`/inspirations/${look.id}`, "DELETE"); db.inspirations = db.inspirations.filter(l => l.id !== look.id); look = null; render(); },
  tryInspo: () => wearIds(look.result.picks),
  status: d => setStatus([+d.id], d.status), all: d => setStatus(db.items.filter(i => i.status === d.from).map(i => i.id), d.status),
};
document.addEventListener("click", e => { const b = e.target.closest("[data-act]"); if (b && ACTS[b.dataset.act]) run(() => ACTS[b.dataset.act](b.dataset, b)); });
sheet.addEventListener("click", e => { if (e.target === sheet) sheet.close(); });
sheet.addEventListener("close", () => { sampling = null; document.body.append(toastEl); if (marking) render(); });
let bodyTimer;
document.addEventListener("input", e => {
  if (e.target.id === "search") { ui.query = e.target.value; $("#cards").innerHTML = cards(); }
  const k = e.target.dataset.body; if (!k) return;
  const v = +e.target.value; if (k === "height") $("#cm").textContent = v;
  clearTimeout(bodyTimer); bodyTimer = setTimeout(() => setBody({ [k]: v }), 120);
});
const FILES = {
  async restore([f]) {
    if (db.items.length && !confirm("Replace everything in this closet with the backup?")) return;
    toast("Restoring your closet"); await device.restore(f); worn = []; look = ideas = null; Object.assign(db, await api("")); sheet.close(); render(); toast(`${plural(db.items.length, "piece")} restored`);
  },
  items: addItems, inspire: f => addLook(f[0]), sample: f => loadSample(f[0]),
  async photos(f, d) { toast("Adding pictures"); const form = new FormData(); f.slice(0, 10).forEach(x => form.append("photo", x)); await changed([await api(`/items/${d.id}/photos`, "POST", form)], +d.id); toast(f.length > 10 ? "Added the first 10 pictures" : `${plural(f.length, "picture")} added`); },
};
document.addEventListener("change", e => {
  const el = e.target, d = el.dataset;
  if (d.file) { const files = [...el.files]; el.value = ""; if (files.length) run(() => FILES[d.file](files, d)); return; }
  if (el.name === "image" && product) { const n = +el.value; product.order = el.checked ? [...product.order, n] : product.order.filter(x => x !== n); return; }
  if (!d.change) return;
  run(async () => {
    if (d.change === "note") { await api(`/inspirations/${look.id}/note`, "PUT", { note: el.value }); look.note = el.value; toast("Note saved"); return; }
    if (d.change === "pieceCat") { setLook(await api(`/inspirations/${look.id}/pieces/${d.piece}?category=${el.value}`, "PATCH")); return render(); }
    const value = d.change === "wash_after" ? parseInt(el.value, 10) : el.value.trim();
    if (Number.isNaN(value) || (d.change === "name" && !value)) { el.value = item(+d.id)[d.change]; return; }
    try { merge([await api(`/items/${d.id}`, "PATCH", { [d.change]: value })]); } catch (e) { el.value = item(+d.id)[d.change]; throw e; }
    await refreshLook(); render();
  });
});
document.addEventListener("submit", e => {
  e.preventDefault(); const f = e.target, button = $("button:not([type=button])", f); button.disabled = true;
  run(async () => {
    const kind = f.dataset.form;
    if (kind === "pin") await addLook(f.url.value);
    if (kind === "store") { toast("Reading the shop page"); product = await api("/store", "POST", { url: f.url.value.trim() }); toastEl.classList.remove("on"); storeSheet(); }
    if (kind === "storeItem") {
      if (!product.order.length) throw new Error("Tick at least one picture.");
      toast("Adding to your closet");
      const made = await api("/items/from-store", "POST", { url: product.url, name: f.elements.name.value.trim(), brand: f.brand.value.trim(), price: f.price.value.trim(), category: f.category.value || null, images: product.order.slice(0, 8).map(n => product.images[n]) });
      merge([made]); render(); itemSheet(made.id); toast(`${made.name} added`);
    }
    if (kind === "outfit") { const name = f.elements.name.value.trim(); if (!name) return; db.outfits.unshift(await api("/outfits", "POST", { name, ids: worn })); sheet.close(); render(); toast(`${name} saved`); }
  }).finally(() => { button.disabled = false; });
});
document.addEventListener("paste", e => {
  if (current() !== "ideas" || sheet.open) return; const file = [...e.clipboardData.files].find(f => f.type.startsWith("image/"));
  if (file) { e.preventDefault(); run(() => addLook(file)); }
});

device?.start({ back: () => sheet.open ? (sheet.close(), true) : look && current() === "ideas" ? (ACTS.backInspo(), true) : false });
run(async () => { Object.assign(db, await api("")); render(); });
