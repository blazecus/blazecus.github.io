/**
 * static subway routes and data
 */
import fs from "fs";
import path from "path";

const dir = process.argv[2];
if (!dir) { console.error("usage: node tools/build-nyc-subway-static.mjs <gtfs folder>"); process.exit(1); }

function readCsv(file) {
  const text = fs.readFileSync(path.join(dir, file), "utf8").replace(/^\uFEFF/, "");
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

const round = (x) => Math.round(Number(x) * 1e5) / 1e5;
const hex = (c) => (c ? "#" + c.replace(/^#/, "").toUpperCase() : "");

const stations = {};
for (const s of readCsv("stops.txt"))
  if (s.location_type === "1") stations[s.stop_id] = [s.stop_name, round(s.stop_lat), round(s.stop_lon)];

const routes = {};
for (const r of readCsv("routes.txt"))
  routes[r.route_id] = [r.route_short_name || r.route_id, hex(r.route_color), hex(r.route_text_color)];

const tripRoute = new Map(readCsv("trips.txt").map((t) => [t.trip_id, t.route_id]));
const secs = (hms) => { const [h, m, s] = hms.split(":").map(Number); return h * 3600 + m * 60 + s; };
const byTrip = new Map();
for (const st of readCsv("stop_times.txt")) {
  let list = byTrip.get(st.trip_id);
  if (!list) byTrip.set(st.trip_id, (list = []));
  list.push([Number(st.stop_sequence), st.stop_id, secs(st.arrival_time || st.departure_time)]);
}
const hops = new Map(); // "route|from|to" -> [seconds...]
for (const [trip, list] of byTrip) {
  const route = tripRoute.get(trip);
  if (!route) continue;
  list.sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < list.length; i++) {
    const key = `${route}|${list[i - 1][1]}|${list[i][1]}`;
    let v = hops.get(key);
    if (!v) hops.set(key, (v = []));
    v.push(list[i][2] - list[i - 1][2]);
  }
}
const edges = {};
for (const [key, times] of hops) {
  const [route, from, to] = key.split("|");
  times.sort((x, y) => x - y);
  (edges[route] ??= []).push([from, to, times[times.length >> 1], times.length]);
}

const out = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "assets", "data", "nyc-subway-static.json");
fs.writeFileSync(out, JSON.stringify({ source: "MTA gtfs_subway.zip", stations, routes, edges }));
console.log(`wrote ${out}: ${Object.keys(stations).length} stations, ${Object.keys(routes).length} routes, ${Object.values(edges).flat().length} edges, ${fs.statSync(out).size} bytes`);
