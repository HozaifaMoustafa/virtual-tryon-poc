// Download the photo models (27 MB) the apps ship with.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const MODELS = {
  "u2netp.onnx": ["https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx", "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"],
  "clothes.tflite": ["https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite", "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0"],
  "pose.task": ["https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task", "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a"],
};
const dir = new URL("models/", import.meta.url), sum = data => createHash("sha256").update(data).digest("hex");
mkdirSync(dir, { recursive: true });
for (const [name, [link, expected]] of Object.entries(MODELS)) {
  const file = new URL(name, dir);
  if (existsSync(file) && sum(readFileSync(file)) === expected) { console.log(`${name}: already here`); continue; }
  const r = await fetch(link); if (!r.ok) throw new Error(`${name}: download failed (${r.status})`);
  const data = Buffer.from(await r.arrayBuffer());
  if (sum(data) !== expected) throw new Error(`${name}: checksum mismatch`);
  writeFileSync(file, data); console.log(`${name}: ${(data.length / 1e6).toFixed(1)} MB`);
}
