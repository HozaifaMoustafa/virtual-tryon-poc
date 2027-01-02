// Built with `npm run check` only, never into the released app. Runs the real app on a real
// device or simulator, uses its own drawn T-shirt, and writes what happened to check.json.
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { api, media } from "../../closet/static/device/index.js";
import { makeBackup, restoreBackup } from "../../closet/static/device/backend.js";

const steps = [], began = performance.now(), write = done => Filesystem.writeFile({ directory: Directory.Data, path: "check.json", encoding: Encoding.UTF8, data: JSON.stringify({ done, steps, agent: navigator.userAgent }) });
const step = async (name, fn) => { const t = performance.now(); let out; try { out = await fn(); steps.push({ name, ok: true, ms: Math.round(performance.now() - t), out }); } catch (e) { steps.push({ name, ok: false, out: String(e.message) }); } await write(false); return out; };
const size = name => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok([i.naturalWidth, i.naturalHeight]); i.onerror = () => no(new Error("picture didn't load")); i.src = media(name); });
function shirt() {
  const c = Object.assign(document.createElement("canvas"), { width: 900, height: 1000 }), x = c.getContext("2d"); x.fillStyle = "#f4f4f2"; x.fillRect(0, 0, 900, 1000);
  x.fillStyle = "#23407a"; x.beginPath(); [[340, 150], [450, 190], [560, 150], [690, 200], [830, 430], [720, 490], [660, 400], [660, 860], [240, 860], [240, 400], [180, 490], [70, 430], [210, 200]].forEach(p => x.lineTo(...p)); x.fill();
  return new Promise(ok => c.toBlob(ok, "image/jpeg", .9));
}
(async () => {
  const made = await step("add", async () => { const f = new FormData(); f.append("photo", await shirt()); const i = await api("/items", "POST", f); if (i.category !== "top" || !/blue|navy/i.test(i.name)) throw new Error(`${i.category} ${i.name}`); return i; });
  await step("pictures", async () => { const cut = await size(made.cutout), photo = await size(made.photo); if (cut[0] >= photo[0]) throw new Error("background is still there"); return [cut, photo]; });
  await step("canvas", async () => { const i = new Image(); i.src = media(made.cutout); await i.decode(); const x = Object.assign(document.createElement("canvas"), { width: 9, height: 9 }).getContext("2d"); x.drawImage(i, 0, 0, 9, 9); return [...x.getImageData(4, 4, 1, 1).data]; });
  await step("wear", async () => { const r = await api("/wear", "POST", { ids: [made.id] }); if (r.items[0].status !== "dirty") throw new Error(r.items[0].status); await api("/undo", "POST", r.undo); });
  await step("backup", async () => { const b = await makeBackup(); await restoreBackup(b); const { items } = await api(""); if (items.length !== 1) throw new Error(`${items.length} pieces`); await size(items[0].cutout); return b.size; });
  await step("idea", async () => { const f = new FormData(); f.append("photo", await shirt()); return (await api("/inspirations", "POST", f)).pieces.length; });
  await step("screens", async () => { await import("../../closet/static/app.js"); const until = async s => { for (let n = 0; n < 100; n++) { const e = document.querySelector(s); if (e) return e; await new Promise(r => setTimeout(r, 200)); } throw new Error(`no ${s}`); };
    (await until('.card [data-act="tryItem"]')).click(); await until(".stage canvas"); await new Promise(r => setTimeout(r, 6000)); return document.querySelector("#toast.on")?.textContent ?? "no message"; });
  steps.push({ name: "total", ok: true, ms: Math.round(performance.now() - began) }); await write(true);
})();
