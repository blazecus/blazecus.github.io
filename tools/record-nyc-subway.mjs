/**
 * save live nyc subway data for recordings
 */
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[3] ? path.resolve(process.argv[3]) : path.join(root, "assets", "data", "nyc-subway-sample.json");
const minutes = Number(process.argv[2] ?? 60);
const INTERVAL_SEC = 60;

const ctx = vm.createContext({ fetch, TextDecoder, AbortController, console, Date, Math, Promise, Map, Set, Uint8Array });
vm.runInContext(fs.readFileSync(path.join(root, "js", "nyc-subway.js"), "utf8") + "\nthis.NycSubway = NycSubway;", ctx);
const { NycSubway } = ctx;

const trips = new Map(); 
let recordedFrom = 0, recordedTo = 0, snapshots = 0;

function replaceFile(dest, text) {
  fs.writeFileSync(dest + ".tmp", text);
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      fs.renameSync(dest + ".tmp", dest);
      return;
    } catch (err) {
      if (err.code !== "EPERM" && err.code !== "EBUSY" && err.code !== "EACCES") throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
  fs.writeFileSync(dest, text);
  fs.rmSync(dest + ".tmp", { force: true });
}

function save() {
  const sample = {
    recordedFrom,
    recordedTo,
    intervalSec: INTERVAL_SEC,
    snapshots,
    trips: [...trips.entries()].map(([id, t]) => [
      id, t.routeId, t.feed, t.direction, t.firstSeen,
      [...t.stops.entries()].map(([id, [arr, dep]]) => [id, arr, dep]).sort((a, b) => a[1] - b[1]),
    ]),
  };
  replaceFile(out, JSON.stringify(sample));
  return fs.statSync(out).size;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = Date.now();

for (let i = 0; i <= minutes; i++) {
  const due = start + i * INTERVAL_SEC * 1000;
  if (Date.now() < due) await sleep(due - Date.now());

  const snap = await NycSubway.fetchLive();
  if (!recordedFrom) recordedFrom = snap.fetchedAt;
  recordedTo = snap.fetchedAt;
  snapshots++;

  for (const tr of snap.trains) {
    let t = trips.get(tr.tripId);
    if (!t) {
      t = { routeId: tr.routeId, feed: tr.feed, direction: tr.direction, firstSeen: snap.fetchedAt, stops: new Map() };
      trips.set(tr.tripId, t);
    }
    for (const [stop, arr, dep] of tr.stops) t.stops.set(stop, [arr, dep]); // latest prediction wins
  }

  const bytes = save();
  const errs = snap.errors.map((e) => `gtfs${e.feed}: ${e.message}`).join("; ");
  console.log(
    `[${new Date().toISOString()}] ${i}/${minutes} trains ${snap.trains.length}, trips so far ${trips.size}, ` +
      `file ${(bytes / 1024).toFixed(0)} KB${errs ? `, errors: ${errs}` : ""}`,
  );
}
console.log(`done: ${out}`);
