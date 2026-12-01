/**
 * handle static bus routes
 */
import fs from "fs";
import path from "path";
import readline from "readline";
import { fileURLToPath } from "url";

const TOLERANCE_M = 5;
const SCALE = 1e5; // 1e-5 degrees ~ 1 m
const dirs = process.argv.slice(2);
if (!dirs.length) { console.error("usage: node tools/build-nyc-bus-static.mjs <gtfs folder> [...]"); process.exit(1); }
const M_PER_UNIT = 111320 / SCALE;

const routes = new Map(); 
const shapes = new Map(); 
const stops = new Map();

function readCsv(file) {
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  const rows = []; let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0]);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

async function eachStopTime(file, onRow) {
  let trip = -1, stop = -1;
  for await (const line of readline.createInterface({ input: fs.createReadStream(file) })) {
    const f = line.replace(/^﻿/, "").split(",");
    if (trip < 0) {
      trip = f.findIndex((h) => h.trim() === "trip_id");
      stop = f.findIndex((h) => h.trim() === "stop_id");
      continue;
    }
    if (f.length > Math.max(trip, stop)) onRow(f[trip].trim(), f[stop].trim());
  }
}

for (const dir of dirs) {
  for (const r of readCsv(path.join(dir, "routes.txt")))
    if (!routes.has(r.route_id))
      routes.set(r.route_id, { name: r.route_short_name || r.route_id, color: r.route_color ? "#" + r.route_color.toUpperCase() : "", shapes: new Set(), stops: [new Set(), new Set()] });
  const tripStops = new Map(); 
  for (const t of readCsv(path.join(dir, "trips.txt"))) {
    const r = routes.get(t.route_id);
    if (!r) continue;
    if (t.shape_id) r.shapes.add(t.shape_id);
    tripStops.set(t.trip_id, r.stops[t.direction_id === "1" ? 1 : 0]);
  }
  await eachStopTime(path.join(dir, "stop_times.txt"), (trip, stop) => tripStops.get(trip)?.add(stop));
  for (const s of readCsv(path.join(dir, "stops.txt")))
    if (s.stop_lat && !stops.has(s.stop_id)) stops.set(s.stop_id, [Math.round(Number(s.stop_lat) * SCALE), Math.round(Number(s.stop_lon) * SCALE)]);
  for (const p of readCsv(path.join(dir, "shapes.txt"))) {
    let list = shapes.get(p.shape_id);
    if (!list) shapes.set(p.shape_id, (list = []));
    list.push([Number(p.shape_pt_sequence), Math.round(Number(p.shape_pt_lat) * SCALE), Math.round(Number(p.shape_pt_lon) * SCALE)]);
  }
}
for (const list of shapes.values()) list.sort((a, b) => a[0] - b[0]);

function distM(p, a, b) {
  const k = Math.cos((a[0] / SCALE) * Math.PI / 180);
  const ax = a[1] * k, ay = a[0], bx = b[1] * k - ax, by = b[0] - ay, px = p[1] * k - ax, py = p[0] - ay;
  const len2 = bx * bx + by * by;
  const t = len2 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
  return Math.hypot(px - t * bx, py - t * by) * M_PER_UNIT;
}

function simplify(pts) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let max = 0, at = -1;
    for (let i = s + 1; i < e; i++) { const d = distM(pts[i], pts[s], pts[e]); if (d > max) { max = d; at = i; } }
    if (max > TOLERANCE_M) { keep[at] = 1; stack.push([s, at], [at, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function routeLines(shapeIds) {
  const pt = new Map();
  const adj = new Map(); 
  const key = (p) => `${p[1]},${p[2]}`;
  for (const id of shapeIds) {
    const list = shapes.get(id) ?? [];
    for (let i = 1; i < list.length; i++) {
      const a = key(list[i - 1]), b = key(list[i]);
      if (a === b) continue;
      pt.set(a, [list[i - 1][1], list[i - 1][2]]);
      pt.set(b, [list[i][1], list[i][2]]);
      if (!adj.has(a)) adj.set(a, new Set());
      if (!adj.has(b)) adj.set(b, new Set());
      adj.get(a).add(b);
      adj.get(b).add(a);
    }
  }
  const used = new Set();
  const edge = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const lines = [];
  const walk = (start, first) => {
    const chain = [start];
    let prev = start, cur = first;
    used.add(edge(prev, cur));
    while (adj.get(cur).size === 2) {
      const next = [...adj.get(cur)].find((n) => n !== prev);
      if (used.has(edge(cur, next))) break;
      chain.push(cur);
      used.add(edge(cur, next));
      prev = cur;
      cur = next;
    }
    chain.push(cur);
    lines.push(simplify(chain.map((k) => pt.get(k))));
  };
  for (const [k, ns] of adj) if (ns.size !== 2) for (const n of ns) if (!used.has(edge(k, n))) walk(k, n);
  for (const [k, ns] of adj) for (const n of ns) if (!used.has(edge(k, n))) walk(k, n); // loops
  return lines;
}

const out = {};
let points = 0, polylines = 0;
for (const [id, r] of [...routes].sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }))) {
  const lines = routeLines(r.shapes);
  if (!lines.length) continue;
  out[id] = [r.name, r.color, lines.map((line) => {
    const enc = [line[0][0], line[0][1]];
    for (let i = 1; i < line.length; i++) enc.push(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    points += line.length;
    return enc;
  })];
  polylines += lines.length;
}

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "data", "nyc-bus-static.json");
const stopIds = [...stops.keys()].sort((a, b) => stops.get(a)[0] - stops.get(b)[0] || stops.get(a)[1] - stops.get(b)[1]);
const stopPts = stopIds.map((id) => stops.get(id));
const stopEnc = [];
stopPts.forEach((p, i) => stopEnc.push(i ? p[0] - stopPts[i - 1][0] : p[0], i ? p[1] - stopPts[i - 1][1] : p[1]));

const stopIndex = new Map(stopIds.map((id, i) => [id, i]));
const routeStops = {};
let served = 0;
for (const id of Object.keys(out)) {
  routeStops[id] = routes.get(id).stops.map((set) => {
    const idx = [...set].map((s) => stopIndex.get(s)).filter((i) => i !== undefined).sort((a, b) => a - b);
    served += idx.length;
    return idx.map((v, i) => (i ? v - idx[i - 1] : v));
  });
}

fs.writeFileSync(file, JSON.stringify({ source: "MTA bus GTFS", scale: SCALE, routes: out, stops: stopEnc, routeStops }));
console.log(`wrote ${file}: ${Object.keys(out).length} routes, ${polylines} polylines, ${points} points (from ${[...shapes.values()].reduce((n, s) => n + s.length, 0)}), ${stopPts.length} stops (${served} route-direction stops), ${fs.statSync(file).size} bytes`);
