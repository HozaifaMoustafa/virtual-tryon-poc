// Where the closet lives on this device. Installed apps use private app storage;
// browsers use IndexedDB. Nothing here talks to the network.
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";

const directory = Directory.Data;
export const native = Capacitor.isNativePlatform();

export const toBase64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(",") + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
export const fromBase64 = (text, type = "") => { const raw = atob(text), a = new Uint8Array(raw.length); for (let i = 0; i < a.length; i++) a[i] = raw.charCodeAt(i); return new Blob([a], { type }); };

function phone() {
  let base = "";
  return {
    async open() {
      await Filesystem.mkdir({ directory, path: "media", recursive: true }).catch(() => {}); // already there
      base = Capacitor.convertFileSrc((await Filesystem.getUri({ directory, path: "media" })).uri);
      // The new copy is complete before the old one is replaced, so one of them is always whole.
      for (const path of ["closet.json", "closet.new.json"]) {
        try { return JSON.parse((await Filesystem.readFile({ directory, path, encoding: Encoding.UTF8 })).data); } catch { /* try the next copy */ }
      }
      const { files } = await Filesystem.readdir({ directory, path: "" });
      if (files.some(f => f.name.startsWith("closet"))) throw new Error("Your closet file couldn't be read. Restore a backup, or contact the app's maker before adding anything.");
      return null;
    },
    async save(state) {
      await Filesystem.writeFile({ directory, path: "closet.new.json", data: JSON.stringify(state), encoding: Encoding.UTF8 });
      await Filesystem.deleteFile({ directory, path: "closet.json" }).catch(() => {});
      await Filesystem.rename({ directory, toDirectory: directory, from: "closet.new.json", to: "closet.json" });
    },
    put: async (name, blob) => { await Filesystem.writeFile({ directory, path: `media/${name}`, data: await toBase64(blob) }); },
    get: async name => { const r = await fetch(`${base}/${name}`); if (!r.ok) throw new Error("A picture is missing."); return r.blob(); },
    drop: name => Filesystem.deleteFile({ directory, path: `media/${name}` }).catch(() => {}),
    url: name => `${base}/${name}`,
  };
}

function browser() {
  let db; const urls = new Map();
  const ask = (store, mode, run) => new Promise((ok, no) => { const t = db.transaction(store, mode), r = run(t.objectStore(store)); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error?.name === "QuotaExceededError" ? new Error("This device is out of space for the closet.") : t.error); });
  const show = (name, blob) => { URL.revokeObjectURL(urls.get(name)); urls.set(name, URL.createObjectURL(blob)); };
  return {
    async open() {
      db = await new Promise((ok, no) => { const r = indexedDB.open("closet", 1); r.onupgradeneeded = () => { r.result.createObjectStore("media"); r.result.createObjectStore("state"); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(new Error("This browser can't store your closet. Private browsing usually blocks it.")); });
      const names = await ask("media", "readonly", s => s.getAllKeys()), blobs = await ask("media", "readonly", s => s.getAll());
      names.forEach((n, i) => show(n, blobs[i]));
      return await ask("state", "readonly", s => s.get("closet")) ?? null;
    },
    async save(state) { await ask("state", "readwrite", s => s.put(state, "closet")); navigator.storage?.persist?.(); },
    async put(name, blob) { await ask("media", "readwrite", s => s.put(blob, name)); show(name, blob); },
    get: name => ask("media", "readonly", s => s.get(name)),
    async drop(name) { await ask("media", "readwrite", s => s.delete(name)); URL.revokeObjectURL(urls.get(name)); urls.delete(name); },
    url: name => urls.get(name) ?? "",
  };
}
export const files = native ? phone() : browser();
