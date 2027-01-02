import { existsSync, readFileSync } from "node:fs";
const text = existsSync("check/out/check.json") ? readFileSync("check/out/check.json", "utf8") : "", { done, steps = [], agent } = text ? JSON.parse(text) : {};
console.log(agent ?? "The app never reported back."); for (const s of steps) console.log(s.ok ? "ok  " : "FAIL", s.name, s.ms ?? "", JSON.stringify(s.out ?? ""));
if (!done || steps.some(s => !s.ok)) { if (existsSync("check/out/log.txt")) console.log(readFileSync("check/out/log.txt", "utf8").slice(-6000)); process.exit(1); }
