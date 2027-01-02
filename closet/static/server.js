// Talks to the Python server. The phone and web apps use device/index.js instead.
const API = "/api/closet";
export const device = null;
export const media = name => `${API}/media/${name}`;
export async function api(path, method = "GET", body) {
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
