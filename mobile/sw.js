// Makes the web app open offline. Your closet isn't in here: it's in the browser's own storage.
const SHELL = "shell-__SHELL_ID__", MODELS = "models-__MODELS_ID__", shell = __SHELL__, models = __MODELS__;
const at = f => new URL(f, self.registration.scope).href, known = new Set([...shell, ...models].map(at));
self.addEventListener("install", e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(shell.map(f => new Request(at(f), { cache: "no-cache" }))))));
self.addEventListener("activate", e => {
  e.waitUntil((async () => { for (const k of await caches.keys()) if (/^(shell|models)-/.test(k) && k !== SHELL && k !== MODELS) await caches.delete(k); await self.clients.claim(); })());
});
self.addEventListener("fetch", e => {
  const url = e.request.url.split(/[?#]/)[0];
  if (e.request.method !== "GET" || !known.has(url)) return;
  e.respondWith((async () => {
    const hit = await caches.match(url); if (hit) return hit;
    const r = await fetch(e.request); if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(models.some(m => at(m) === url) ? MODELS : SHELL).then(c => c.put(url, copy))); } return r;
  })());
});
