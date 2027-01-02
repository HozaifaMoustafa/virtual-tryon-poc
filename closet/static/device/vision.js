// Runs the photo work in its own thread, one photo at a time.
let worker, last = 0; const waiting = new Map();
function start() {
  worker = new Worker("vision.worker.js", { type: "module" });
  worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); data.error ? w.no(new Error(data.error)) : w.ok(data.result); };
  worker.onerror = () => { worker.terminate(); worker = null; for (const w of waiting.values()) w.no(new Error("The photo tools stopped. Try again with a smaller photo.")); waiting.clear(); };
}
export function look(task, key, blob, options) {
  if (!worker) start();
  return new Promise((ok, no) => { const id = ++last; waiting.set(id, { ok, no }); worker.postMessage({ id, task, key, blob, options }); });
}
