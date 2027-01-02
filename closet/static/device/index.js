// The phone and web builds use this in place of server.js.
import { App } from "@capacitor/app";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { makeBackup, restoreBackup } from "./backend.js";
import { native, toBase64 } from "./files.js";
export { api, media } from "./backend.js";

let prompt = null;
const installed = () => native || matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const apple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
addEventListener("beforeinstallprompt", e => { e.preventDefault(); prompt = e; });

async function backup() {
  const name = `closet-${new Date().toISOString().slice(0, 10)}.closet`, blob = await makeBackup();
  if (!native) {
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true;
  }
  const at = { directory: Directory.Cache, path: name }, step = 3 * 1024 * 1024; // in parts, so large closets fit in memory
  for (let n = 0; n < blob.size; n += step) await Filesystem[n ? "appendFile" : "writeFile"]({ ...at, data: await toBase64(blob.slice(n, n + step)) });
  try { await Share.share({ title: name, files: [(await Filesystem.getUri(at)).uri] }); return true; } catch (e) { if (/cancel/i.test(e.message)) return false; throw e; }
}

export const device = {
  backup, restore: restoreBackup,
  // "button" when the browser can install it, words when the person has to, or nothing to do.
  install: () => installed() ? null : prompt ? "button" : apple ? "Tap Share in Safari, then Add to Home Screen." : "Open your browser's menu and choose Install app, or Add to Home screen.",
  async askInstall() { await prompt.prompt(); prompt = null; },
  start({ back }) {
    if (native) { App.addListener("backButton", ({ canGoBack }) => { if (!back()) canGoBack ? history.back() : App.exitApp(); }); return; }
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
  },
};
