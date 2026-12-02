/**
 * unpack HYG star catalog 
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const MAG_LIMIT = 8.5;
const URL = "https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv";
const SPECTRAL_BV = { O: -0.32, B: -0.16, A: 0.05, F: 0.42, G: 0.66, K: 1.1, M: 1.55 };

const file = process.argv[2];
const text = file ? fs.readFileSync(file, "utf8") : await (await fetch(URL)).text();

function split(line) {
  const out = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const lines = text.split(/\r?\n/).filter(Boolean);
const head = split(lines[0]);
const col = Object.fromEntries(head.map((h, i) => [h, i]));
const stars = [];
let guessed = 0;
for (const line of lines.slice(1)) {
  const f = split(line);
  if (f[col.id] === "0" || f[col.mag] === "") continue;
  const mag = +f[col.mag];
  if (mag > MAG_LIMIT) continue;
  let bv = f[col.ci] === "" ? NaN : +f[col.ci];
  if (!Number.isFinite(bv)) {
    bv = SPECTRAL_BV[f[col.spect]?.[0]] ?? 0.65;
    guessed++;
  }
  stars.push({ ra: +f[col.rarad], dec: +f[col.decrad], mag, bv: Math.min(Math.max(bv, -0.5), 3) });
}
stars.sort((a, b) => a.mag - b.mag);

const buf = Buffer.alloc(stars.length * 12);
stars.forEach((s, i) => {
  buf.writeFloatLE(s.ra, i * 12);
  buf.writeFloatLE(s.dec, i * 12 + 4);
  buf.writeInt16LE(Math.round(s.mag * 1000), i * 12 + 8);
  buf.writeInt16LE(Math.round(s.bv * 1000), i * 12 + 10);
});
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "data", "stars.bin");
fs.writeFileSync(out, buf);
console.log(`${stars.length} stars down to mag ${MAG_LIMIT} (${guessed} colours from spectral type) -> ${out} (${(buf.length / 1024).toFixed(0)} KB)`);
