// Reading shop and Pinterest pages from the device itself. Installed apps can;
// browsers only can where the site allows it, so people are told to upload instead.
import { CapacitorHttp } from "@capacitor/core";
import { fromBase64, native } from "./files.js";

const WORDS = [ // first match wins, as in closet/store.py
  ["dress", "dress|gown|abaya|kaftan|caftan|jumpsuit|galabeya|jilbab"], ["outerwear", "jacket|coat|blazer|parka|trench|overshirt|gilet|puffer|bomber"],
  ["shoes", "shoes?|sneakers?|trainers?|boots?|heels?|sandals?|loafers?|flats|mules|slippers?|pumps"], ["bag", "bag|tote|backpack|clutch|purse|crossbody"],
  ["accessory", "scarf|hijab|belt|hat|cap|beanie|necklace|earrings?|bracelet|ring|watch|sunglasses|tie|gloves|socks"],
  ["bottom", "trousers?|pants?|jeans?|skirt|shorts|leggings?|joggers?|chinos?|culottes|sweatpants"], ["top", "shirt|t-?shirt|tee|top|blouse|sweater|jumper|hoodie|sweatshirt|cardigan|polo|tank|camisole|tunic|knit|pullover|turtleneck"],
];
export const categoryFromName = name => WORDS.find(([, w]) => new RegExp(`\\b(?:${w})\\b`, "i").test(name))?.[0] ?? null;

function checked(link, base) {
  let u; try { u = new URL(link.trim(), base); } catch { throw new Error("Paste the full https link of the product page."); }
  if (u.protocol !== "https:" || u.username) throw new Error("Paste the full https link of the product page.");
  return u.href;
}
const SAVE = "Save the picture and add it as a photo instead.";
async function get(link, picture) {
  const url = checked(link), headers = { Accept: picture ? "image/webp,image/jpeg,image/png" : "text/html,image/*" };
  if (!native) {
    let r; try { r = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", headers: { Accept: headers.Accept } }); } catch { throw new Error(`The web version can't open this site's pages. The phone app can. ${SAVE}`); }
    if (!r.ok) throw new Error(`This site doesn't let apps read its page. ${SAVE}`);
    return { url: r.url || url, blob: await r.blob(), type: r.headers.get("content-type") ?? "" };
  }
  let r; try { r = await CapacitorHttp.get({ url, headers: { ...headers, "User-Agent": navigator.userAgent }, responseType: "blob", connectTimeout: 15000, readTimeout: 20000 }); } catch { throw new Error(`Couldn't reach that site. Check the link, or: ${SAVE.toLowerCase()}`); }
  if (r.status >= 400) throw new Error(`This site doesn't let apps read its page. ${SAVE}`);
  const type = Object.entries(r.headers).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
  return { url: checked(r.url || url), blob: fromBase64(r.data, type.split(";")[0]), type };
}
export const fetchPicture = async link => (await get(link, true)).blob;

const first = v => Array.isArray(v) ? v[0] : v, text = v => { v = first(v); if (v && typeof v === "object") v = v.name; return String(v ?? "").replace(/\s+/g, " ").trim(); };
const pictures = v => Array.isArray(v) ? v.flatMap(pictures) : v && typeof v === "object" ? pictures(v.contentUrl || v.url) : typeof v === "string" ? [v] : [];
function findProduct(n) {
  if (Array.isArray(n)) { for (const x of n) { const p = findProduct(x); if (p) return p; } return null; }
  if (!n || typeof n !== "object") return null;
  return [n["@type"]].flat().some(t => t === "Product" || t === "ProductGroup") ? n : findProduct(Object.values(n));
}
export function readPage({ meta, blocks, title }, url) {
  let p = null; for (const b of blocks) { try { p = findProduct(JSON.parse(b)); } catch { /* broken block */ } if (p) break; }
  p ??= {}; const one = (...names) => { for (const n of names) { const m = meta.find(x => x[0] === n); if (m) return m[1]; } return ""; };
  const offer = first(p.offers ?? first(p.hasVariant)?.offers) ?? {}, amount = offer.price || offer.lowPrice || first(offer.priceSpecification)?.price || one("product:price:amount", "og:price:amount"), images = [];
  for (const link of [...pictures(p.image), ...meta.filter(m => ["og:image", "og:image:secure_url", "twitter:image"].includes(m[0])).map(m => m[1])]) {
    try { const u = new URL(link.trim(), url); if (u.protocol === "http:") u.protocol = "https:"; if (u.protocol === "https:" && !images.includes(u.href)) images.push(u.href); } catch { /* not a link */ }
  }
  const name = text(p.name) || one("og:title", "twitter:title") || title.trim();
  return { name: name.slice(0, 60).trim(), brand: (text(p.brand) || one("product:brand", "og:site_name")).slice(0, 60), price: amount ? `${amount} ${offer.priceCurrency || one("product:price:currency", "og:price:currency")}`.trim().slice(0, 30) : "", url, images: images.slice(0, 12), category: categoryFromName(name) };
}
async function parse(blob) {
  const doc = new DOMParser().parseFromString(await blob.text(), "text/html");
  return { title: doc.title, meta: [...doc.querySelectorAll("meta[content]")].map(m => [(m.getAttribute("property") || m.name || "").toLowerCase(), m.content.trim()]), blocks: [...doc.querySelectorAll('script[type="application/ld+json" i]')].map(s => s.textContent) };
}
export async function readProduct(link) {
  const r = await get(link.includes("://") ? link : `https://${link.trim()}`);
  if (r.type.startsWith("image/")) return { name: "", brand: "", price: "", url: r.url, images: [r.url], category: null };
  const p = readPage(await parse(r.blob), r.url);
  if (!p.images.length) throw new Error(`No product pictures found on that page. ${SAVE}`);
  return p;
}
const PIN = /^(pin\.it|i\.pinimg\.com|([a-z]{2,3}\.)?pinterest\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2}))$/;
export async function fetchPin(link) {
  const url = checked(link.includes("://") ? link : `https://${link.trim()}`);
  if (!PIN.test(new URL(url).hostname)) throw new Error("Paste a link from Pinterest, or save the picture and upload it.");
  const r = await get(url); if (r.type.startsWith("image/")) return r.blob;
  const image = (await parse(r.blob)).meta.find(m => m[0] === "og:image")?.[1];
  if (!image || new URL(image, r.url).hostname !== "i.pinimg.com") throw new Error("No picture found at that link. Save the picture and upload it instead.");
  return fetchPicture(image);
}
