/**
 * handle nyc land mesh from openstreetmaps
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const BBOX = [40.35, -74.55, 41.1, -73.35]; 
const CORE = [40.48, -74.28, 40.93, -73.68];
const TOLERANCE_CORE_M = 8;
const TOLERANCE_OUTER_M = 40;
const SCALE = 1e5;
const QUERY = `[out:json][timeout:120];way["natural"="coastline"](${BBOX.join(",")});out geom;`;

const file = process.argv[2];
const osm = file
  ? JSON.parse(fs.readFileSync(file, "utf8"))
  : await (await fetch("https://overpass-api.de/api/interpreter", { method: "POST", body: new URLSearchParams({ data: QUERY }), headers: { "User-Agent": "nyc-land-builder" } })).json();

const ways = osm.elements.filter((e) => e.type === "way" && e.geometry);
console.log(`${ways.length} coastline ways`);

const byFirst = new Map(ways.map((w) => [w.nodes[0], w]));
const used = new Set();
const chains = []; 
for (const start of ways) {
  if (used.has(start.id)) continue;
  let first = start;
  const byLast = new Map(ways.filter((w) => !used.has(w.id)).map((w) => [w.nodes[w.nodes.length - 1], w]));
  for (let prev = byLast.get(first.nodes[0]); prev && prev !== start && !used.has(prev.id); prev = byLast.get(first.nodes[0])) first = prev;
  const pts = [];
  let w = first;
  while (w && !used.has(w.id)) {
    used.add(w.id);
    const g = w.geometry.map((p) => [p.lon, p.lat]);
    pts.push(...(pts.length ? g.slice(1) : g));
    w = byFirst.get(w.nodes[w.nodes.length - 1]);
  }
  const closed = w === first;
  chains.push({ pts, closed });
}
console.log(`${chains.length} chains (${chains.filter((c) => c.closed).length} closed)`);

const [minY, minX, maxY, maxX] = BBOX;
const W = maxX - minX, H = maxY - minY, PERIM = 2 * (W + H);
const inside = ([x, y]) => x > minX && x < maxX && y > minY && y < maxY;

function borderPos([x, y]) {
  const d = [Math.abs(y - minY), Math.abs(x - maxX), Math.abs(y - maxY), Math.abs(x - minX)];
  const edge = d.indexOf(Math.min(...d));
  return [x - minX, W + (y - minY), W + H + (maxX - x), 2 * W + H + (maxY - y)][edge];
}
const CORNERS = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]; // at 0, W, W+H, 2W+H
const cornerPos = [0, W, W + H, 2 * W + H];

function clipSegment(a, b) {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  for (const [p, q] of [[-dx, a[0] - minX], [dx, maxX - a[0]], [-dy, a[1] - minY], [dy, maxY - a[1]]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
    else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [t0, t1];
}
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

const rings = []; 
const pieces = []; 

function outward([x, y]) {
  const e = 1e-6;
  const options = [[x, minY - e], [maxX + e, y], [x, maxY + e], [minX - e, y]];
  return options.reduce((a, b) => (Math.hypot(a[0] - x, a[1] - y) <= Math.hypot(b[0] - x, b[1] - y) ? a : b));
}

for (const c of chains) {
  if (c.closed && c.pts.every(inside)) { rings.push(c.pts.slice(0, -1)); continue; }
  if (c.closed) {
    const k = c.pts.findIndex((p) => !inside(p));
    c.pts = [...c.pts.slice(k, -1), ...c.pts.slice(0, k + 1)];
  } else {
    const first = c.pts[0], last = c.pts[c.pts.length - 1];
    if (inside(first)) c.pts.unshift(outward(first));
    if (inside(last)) c.pts.push(outward(last));
  }
  let cur = null;
  for (let i = 1; i < c.pts.length; i++) {
    const a = c.pts[i - 1], b = c.pts[i];
    const t = clipSegment(a, b);
    if (!t) continue;
    if (!cur) cur = { pts: [lerp(a, b, t[0])], entry: borderPos(lerp(a, b, t[0])) };
    cur.pts.push(lerp(a, b, t[1]));
    if (t[1] < 1) { cur.exit = borderPos(cur.pts[cur.pts.length - 1]); pieces.push(cur); cur = null; }
  }
  if (cur) throw new Error("a coastline stretch ends inside the box");
}
console.log(`${rings.length} islands inside, ${pieces.length} stretches crossing the border`);

const ahead = (from, to) => (to - from + PERIM) % PERIM;
const open = new Set(pieces);
for (const startPiece of pieces) {
  if (!open.has(startPiece)) continue;
  const ring = [];
  let p = startPiece;
  for (;;) {
    open.delete(p);
    ring.push(...p.pts);
    let next = null, best = Infinity;
    for (const q of [...open, startPiece]) {
      const d = ahead(p.exit, q.entry);
      if (d < best) (best = d), (next = q);
    }
    const passed = [0, 1, 2, 3].filter((k) => ahead(p.exit, cornerPos[k]) > 0 && ahead(p.exit, cornerPos[k]) < best);
    passed.sort((u, v) => ahead(p.exit, cornerPos[u]) - ahead(p.exit, cornerPos[v]));
    for (const k of passed) ring.push(CORNERS[k]);
    if (next === startPiece) break;
    p = next;
  }
  rings.push(ring);
}

const KX = 111320 * Math.cos(((minY + maxY) / 2) * Math.PI / 180), KY = 110570;
function simplify(pts) {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = [pts[i][0] * KX, pts[i][1] * KY], [bx, by] = [pts[j][0] * KX, pts[j][1] * KY];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let worst = -1, at = -1;
    for (let k = i + 1; k < j; k++) {
      const px = pts[k][0] * KX, py = pts[k][1] * KY;
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const d = Math.hypot(ax + dx * t - px, ay + dy * t - py);
      if (d > worst) (worst = d), (at = k);
    }
    const [x, y] = at >= 0 ? pts[at] : pts[i];
    const core = y > CORE[0] && y < CORE[2] && x > CORE[1] && x < CORE[3];
    if (worst > (core ? TOLERANCE_CORE_M : TOLERANCE_OUTER_M)) { keep[at] = 1; stack.push([i, at], [at, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

const out = [];
let points = 0;
for (const r of rings) {
  let far = 0;
  for (let k = 1; k < r.length; k++) if (Math.hypot(r[k][0] - r[0][0], r[k][1] - r[0][1]) > Math.hypot(r[far][0] - r[0][0], r[far][1] - r[0][1])) far = k;
  const s = far > 0 ? [...simplify(r.slice(0, far + 1)), ...simplify([...r.slice(far), r[0]]).slice(1, -1)] : r;
  if (s.length < 3) continue;
  const enc = [];
  let pLat = 0, pLon = 0;
  for (const [x, y] of s) {
    const lat = Math.round(y * SCALE), lon = Math.round(x * SCALE);
    enc.push(lat - pLat, lon - pLon);
    (pLat = lat), (pLon = lon);
  }
  out.push(enc);
  points += s.length;
}

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "data");
const dest = path.join(dir, "nyc-land.json");
fs.writeFileSync(dest, JSON.stringify({ source: "© OpenStreetMap contributors (ODbL)", scale: SCALE, bbox: BBOX, rings: out }));
console.log(`wrote ${dest}: ${out.length} rings, ${points} points, ${fs.statSync(dest).size} bytes`);
