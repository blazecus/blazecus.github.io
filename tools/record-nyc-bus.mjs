/**
 * save live bus and plane data for playing a recording
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const LIVE_URL = "https://data.jackblazes.net/nyc-bus";
const minutes = Number(process.argv[2] ?? 60);
const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "data");
const busDest = path.join(dataDir, "nyc-bus-sample.json");
const flightDest = path.join(dataDir, "nyc-flights-sample.json");

const tracks = new Map();
let recordedFrom = Infinity, recordedTo = -Infinity, polls = 0;

function addFix(id, route, t, lat, lon) {
  const key = `${id}|${route}`;
  let fixes = tracks.get(key);
  if (!fixes) tracks.set(key, (fixes = new Map()));
  fixes.set(t, [lat, lon]);
}

function writeJson(dest, value) {
  const text = JSON.stringify(value);
  fs.writeFileSync(dest + ".tmp", text);
  let swapped = false;
  for (let attempt = 0; attempt < 10 && !swapped; attempt++) {
    try {
      fs.renameSync(dest + ".tmp", dest);
      swapped = true;
    } catch (err) {
      if (err.code !== "EPERM" && err.code !== "EBUSY" && err.code !== "EACCES") throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
  if (!swapped) {
    fs.writeFileSync(dest, text);
    fs.rmSync(dest + ".tmp", { force: true });
  }
  return fs.statSync(dest).size;
}

function writeBuses() {
  const buses = [];
  for (const [key, fixes] of tracks) {
    const [id, route] = key.split("|");
    const enc = [];
    let pt = 0, plat = 0, plon = 0;
    for (const [t, [lat, lon]] of [...fixes].sort((a, b) => a[0] - b[0])) {
      // The replay only uses fixes inside the recorded span
      if (t < recordedFrom - 600) continue;
      enc.push(t - pt, lat - plat, lon - plon);
      (pt = t), (plat = lat), (plon = lon);
    }
    if (enc.length) buses.push([id, route, enc]);
  }
  const bytes = writeJson(busDest, { source: "MTA Bus Time via data.jackblazes.net", recordedFrom, recordedTo, buses });
  return { buses: buses.length, bytes };
}

const FIX = 6; 
const planes = new Map();
const flightSnaps = [];
let bbox = null;

function addFlights(flights) {
  if (!flights || flightSnaps.some(([t]) => t === flights.t)) return; 
  bbox = flights.bbox;
  const trails = [];
  for (const [hex, callsign, type, trail] of flights.planes) {
    const key = `${hex}|${callsign}`;
    let p = planes.get(key);
    if (!p) planes.set(key, (p = { type, points: new Map() }));
    for (let i = 0; i < trail.length; i += FIX) p.points.set(trail[i], trail.slice(i, i + FIX));
    trails.push([key, trail[0], trail[trail.length - FIX]]);
  }
  flightSnaps.push([flights.t, trails]);
}

function writeFlights() {
  const keys = [...planes.keys()];
  const index = new Map(keys.map((k, i) => [k, i]));
  const times = new Map(); 
  const out = keys.map((key) => {
    const p = planes.get(key);
    const pts = [...p.points.values()].sort((a, b) => a[0] - b[0]);
    times.set(key, pts.map((f) => f[0]));
    const [hex, callsign] = key.split("|");
    return [hex, callsign, p.type, pts.flat()];
  });
  const snapshots = flightSnaps
    .sort((a, b) => a[0] - b[0])
    .map(([t, trails]) => [
      t,
      trails.flatMap(([key, first, last]) => {
        const ts = times.get(key);
        const from = ts.indexOf(first);
        return [index.get(key), from, ts.indexOf(last) - from + 1];
      }),
    ]);
  const bytes = writeJson(flightDest, { source: "adsb.lol via data.jackblazes.net", recordedFrom, recordedTo, bbox, planes: out, snapshots });
  return { snapshots: snapshots.length, planes: out.length, bytes };
}

const end = Date.now() + minutes * 60_000;
for (;;) {
  try {
    const r = await fetch(LIVE_URL, { headers: { "User-Agent": "nyc-bus-recorder" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { fetchedAt, data } = await r.json();
    for (const [id, route, lat, lon, , t, pLat, pLon, pT] of data.buses) {
      addFix(id, route, t, lat, lon);
      if (pT) addFix(id, route, pT, pLat, pLon);
    }
    addFlights(data.flights);
    recordedFrom = Math.min(recordedFrom, fetchedAt);
    recordedTo = Math.max(recordedTo, fetchedAt);
    polls++;
    const b = writeBuses();
    const f = writeFlights();
    console.log(
      `[${new Date().toLocaleTimeString()}] poll ${polls}: ${data.buses.length} buses now, ${b.buses} tracks, ` +
        `${(recordedTo - recordedFrom) / 60} min recorded, ${(b.bytes / 1024).toFixed(0)} KB; ` +
        `flights: ${data.flights?.planes.length ?? 0} now, ${f.snapshots} snapshots, ${f.planes} planes, ${(f.bytes / 1024).toFixed(0)} KB`,
    );
  } catch (err) {
    console.warn(`[${new Date().toLocaleTimeString()}] poll failed:`, err.message);
  }
  if (Date.now() >= end) break;
  await new Promise((r) => setTimeout(r, Math.min(60_000, Math.max(0, end - Date.now()))));
}
console.log(`done: ${busDest}, ${flightDest}`);
