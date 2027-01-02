// Build the app from closet/static into www/ (phones) or dist-web/ (--web, installable).
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url)), src = join(here, "../closet/static"), lib = join(here, "node_modules"), web = process.argv.includes("--web"), check = process.argv.includes("--check"), out = join(here, web ? "dist-web" : "www");
if (!existsSync(join(here, "models/pose.task"))) throw new Error("Run `npm run models` first.");
rmSync(out, { recursive: true, force: true }); mkdirSync(join(out, "models"), { recursive: true });

await build({
  entryPoints: [check ? { in: join(here, "check/self-check.js"), out: "app" } : { in: join(src, "app.js"), out: "app" }, { in: join(src, "device/vision.worker.js"), out: "vision.worker" }], outdir: out, bundle: true, format: "esm", minify: true, target: ["es2022", "safari16.4"], nodePaths: [lib], legalComments: "linked",
  plugins: [{ name: "on-device", setup: b => b.onResolve({ filter: /^\.\/server\.js$/ }, () => ({ path: join(src, "device/index.js") })) }],
});
for (const f of ["style.css", "avatar.bin", "icon.svg"]) cpSync(join(src, f), join(out, f));
cpSync(join(src, "vendor"), join(out, "vendor"), { recursive: true, filter: f => !f.endsWith("three.js") });
cpSync(join(here, "models"), join(out, "models"), { recursive: true });
for (const f of ["vision_wasm_module_internal.js", "vision_wasm_module_internal.wasm"]) cpSync(join(lib, "@mediapipe/tasks-vision/wasm", f), join(out, "models", f));
// Renamed, because iPhones only run scripts served as .js
cpSync(join(lib, "onnxruntime-web/dist/ort-wasm-simd-threaded.mjs"), join(out, "models/ort.js"));
cpSync(join(lib, "onnxruntime-web/dist/ort-wasm-simd-threaded.wasm"), join(out, "models/ort.wasm"));
cpSync(join(here, "NOTICES.txt"), join(out, "NOTICES.txt"));

let page = readFileSync(join(src, "index.html"), "utf8");
if (!web) page = page.replace(/<link rel="manifest".*\n/, "");
else {
  for (const f of ["icon-192.png", "icon-512.png", "icon-maskable.png", "apple-touch-icon.png"]) cpSync(join(here, "icons", f), join(out, f));
  page = page.replace("<title>", `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; connect-src 'self' blob: data: https:; object-src 'none'; base-uri 'none'; form-action 'none'">\n<link rel="apple-touch-icon" href="apple-touch-icon.png">\n<meta name="description" content="Your clothes, a figure that wears them, and what's clean. Kept on your own device.">\n<title>`);
  writeFileSync(join(out, "manifest.json"), JSON.stringify({
    id: "./", name: "My closet", short_name: "Closet", description: "Your clothes, a figure that wears them, and what's clean.", start_url: "./", scope: "./", display: "standalone", background_color: "#eceae8", theme_color: "#eceae8", categories: ["lifestyle"],
    icons: [{ src: "icon-192.png", sizes: "192x192", type: "image/png" }, { src: "icon-512.png", sizes: "512x512", type: "image/png" }, { src: "icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" }, { src: "icon.svg", sizes: "any", type: "image/svg+xml" }],
  }, null, 1));
}
writeFileSync(join(out, "index.html"), page);
if (web) {
  const all = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? all(join(d, e.name)) : [join(d, e.name).slice(out.length + 1)]), mark = list => createHash("sha256").update(list.map(f => f + createHash("sha256").update(readFileSync(join(out, f))).digest("hex")).join()).digest("hex").slice(0, 12);
  const files = all(out).filter(f => !/LICENSE|LEGAL|NOTICES/.test(f)), big = files.filter(f => f.startsWith("models/")), shell = files.filter(f => !f.startsWith("models/"));
  writeFileSync(join(out, "sw.js"), readFileSync(join(here, "sw.js"), "utf8").replace("__SHELL__", JSON.stringify(["./", ...shell.filter(f => f !== "index.html")])).replace("__MODELS__", JSON.stringify(big)).replace("__SHELL_ID__", mark(shell)).replace("__MODELS_ID__", mark(big)));
}
const size = d => readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? size(join(d, e.name)) : statSync(join(d, e.name)).size), 0);
console.log(`${web ? "dist-web" : "www"}: ${(size(out) / 1e6).toFixed(1)} MB`);
