/**
 * gets subway data
 */

namespace NycSubway {
  const BASE = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs";

  export const FEEDS: Record<string, string> = {
    "": "1 2 3 4 5 6 7 S",
    "-ace": "A C E H(Rockaway shuttle)",
    "-bdfm": "B D F M FS(Franklin shuttle)",
    "-g": "G",
    "-jz": "J Z",
    "-nqrw": "N Q R W",
    "-l": "L",
    "-si": "SIR (Staten Island Railway)",
  };

  export type Stop = [stopId: string, arrival: number, departure: number];

  export interface TrainStatus {
    stopId: string;
    status: "INCOMING_AT" | "STOPPED_AT" | "IN_TRANSIT_TO";
    timestamp: number;
  }

  export interface Train {
    tripId: string;
    routeId: string;
    feed: string;
    direction: "N" | "S" | "";
    stops: Stop[];
    status?: TrainStatus;
  }

  export interface Snapshot {
    fetchedAt: number;
    trains: Train[];
    errors: { feed: string; message: string }[];
    keptFeeds: string[];
    sampledFeeds: string[];
  }

  export interface Sample {
    recordedFrom: number;
    recordedTo: number;
    intervalSec: number;
    snapshots: number;
    trips: [string, string, string, "N" | "S" | "", number, ([string, number] | Stop)[]][];
  }

  export interface StaticData {
    stations: Record<string, [name: string, lat: number, lon: number]>;
    routes: Record<string, [shortName: string, color: string, textColor: string]>;
    edges: Record<string, [from: string, to: string, medianSec: number, tripCount: number][]>;
  }

  export const KEEP_FEED_SECONDS = 15 * 60;

  export type LastGood = Map<string, { trains: Train[]; fetchedAt: number }>;

  // ---------------------------------------------------------------------------
  // Minimal protobuf reader
  // ---------------------------------------------------------------------------

  const utf8 = new TextDecoder();

  class Reader {
    pos: number;
    constructor(readonly buf: Uint8Array, start = 0, readonly end = buf.length) {
      this.pos = start;
    }

    more(): boolean {
      return this.pos < this.end;
    }

    varint(): number {
      let result = 0, mul = 1, b: number;
      do {
        if (this.pos >= this.end) throw new Error("truncated varint");
        b = this.buf[this.pos++];
        result += (b & 0x7f) * mul;
        mul *= 128;
      } while (b & 0x80);
      return result;
    }

    key(): [number, number] {
      const k = this.varint();
      return [Math.floor(k / 8), k & 7];
    }

    bytes(): [number, number] {
      const len = this.varint();
      const start = this.pos;
      this.pos += len;
      if (this.pos > this.end) throw new Error("truncated field");
      return [start, this.pos];
    }

    string(): string {
      const [s, e] = this.bytes();
      return utf8.decode(this.buf.subarray(s, e));
    }

    sub(): Reader {
      const [s, e] = this.bytes();
      return new Reader(this.buf, s, e);
    }

    skip(wireType: number): void {
      switch (wireType) {
        case 0: this.varint(); break;
        case 1: this.pos += 8; break;
        case 2: this.bytes(); break;
        case 5: this.pos += 4; break;
        default: throw new Error(`unsupported wire type ${wireType}`);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // GTFS-Realtime messages (only the fields we need)
  // https://gtfs.org/documentation/realtime/proto/
  // ---------------------------------------------------------------------------

  interface Trip { tripId: string; routeId: string }

  function readTrip(r: Reader): Trip {
    const t: Trip = { tripId: "", routeId: "" };
    while (r.more()) {
      const [f, w] = r.key();
      if (f === 1 && w === 2) t.tripId = r.string();
      else if (f === 5 && w === 2) t.routeId = r.string();
      else r.skip(w);
    }
    return t;
  }

  function readEventTime(r: Reader): number {
    let time = 0;
    while (r.more()) {
      const [f, w] = r.key();
      if (f === 2 && w === 0) time = r.varint();
      else r.skip(w);
    }
    return time;
  }

  function readStopTimeUpdate(r: Reader): Stop | null {
    let stopId = "", arrival = 0, departure = 0;
    while (r.more()) {
      const [f, w] = r.key();
      if (f === 2 && w === 2) arrival = readEventTime(r.sub());
      else if (f === 3 && w === 2) departure = readEventTime(r.sub());
      else if (f === 4 && w === 2) stopId = r.string();
      else r.skip(w);
    }
    if (!stopId || !(arrival || departure)) return null;
    return [stopId, arrival || departure, departure || arrival];
  }

  function readTripUpdate(r: Reader): { trip: Trip; stops: Stop[] } {
    let trip: Trip = { tripId: "", routeId: "" };
    const stops: Stop[] = [];
    while (r.more()) {
      const [f, w] = r.key();
      if (f === 1 && w === 2) trip = readTrip(r.sub());
      else if (f === 2 && w === 2) {
        const s = readStopTimeUpdate(r.sub());
        if (s) stops.push(s);
      } else r.skip(w);
    }
    return { trip, stops };
  }

  const STATUS = ["INCOMING_AT", "STOPPED_AT", "IN_TRANSIT_TO"] as const;

  function readVehicle(r: Reader): { trip: Trip; status: TrainStatus } {
    let trip: Trip = { tripId: "", routeId: "" };
    const status: TrainStatus = { stopId: "", status: "IN_TRANSIT_TO", timestamp: 0 };
    while (r.more()) {
      const [f, w] = r.key();
      if (f === 1 && w === 2) trip = readTrip(r.sub());
      else if (f === 4 && w === 0) status.status = STATUS[r.varint()] ?? "IN_TRANSIT_TO";
      else if (f === 5 && w === 0) status.timestamp = r.varint();
      else if (f === 7 && w === 2) status.stopId = r.string();
      else r.skip(w);
    }
    return { trip, status };
  }

  export function decodeFeed(buf: Uint8Array, feed = ""): Train[] {
    const byTrip = new Map<string, Train>();
    const get = (trip: Trip): Train => {
      let t = byTrip.get(trip.tripId);
      if (!t) {
        t = { tripId: trip.tripId, routeId: trip.routeId, feed, direction: "", stops: [] };
        byTrip.set(trip.tripId, t);
      }
      if (!t.routeId) t.routeId = trip.routeId;
      return t;
    };

    const msg = new Reader(buf);
    while (msg.more()) {
      const [f, w] = msg.key();
      if (f !== 2 || w !== 2) { msg.skip(w); continue; } 
      const e = msg.sub();
      while (e.more()) {
        const [ef, ew] = e.key();
        if (ef === 3 && ew === 2) {
          const { trip, stops } = readTripUpdate(e.sub());
          if (trip.tripId) get(trip).stops = stops;
        } else if (ef === 4 && ew === 2) {
          const { trip, status } = readVehicle(e.sub());
          if (trip.tripId) get(trip).status = status;
        } else e.skip(ew);
      }
    }

    const trains: Train[] = [];
    for (const t of byTrip.values()) {
      const dirStop = t.stops[0]?.[0] ?? t.status?.stopId ?? "";
      const last = dirStop.slice(-1);
      t.direction = last === "N" || last === "S" ? last : "";
      if (t.stops.length) trains.push(t);
    }
    return trains;
  }

  async function fetchFeed(suffix: string, signal?: AbortSignal): Promise<Train[]> {
    const res = await fetch(BASE + suffix, { signal, cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return decodeFeed(new Uint8Array(await res.arrayBuffer()), suffix);
  }

  export async function fetchLive(signal?: AbortSignal): Promise<Snapshot> {
    const suffixes = Object.keys(FEEDS);
    const results = await Promise.allSettled(suffixes.map((s) => fetchFeed(s, signal)));
    const snap: Snapshot = { fetchedAt: Math.round(Date.now() / 1000), trains: [], errors: [], keptFeeds: [], sampledFeeds: [] };
    results.forEach((r, i) => {
      if (r.status === "fulfilled") snap.trains.push(...r.value);
      else snap.errors.push({ feed: suffixes[i], message: String((r.reason as Error)?.message ?? r.reason) });
    });
    return snap;
  }

  export async function fetchSnapshot(signal?: AbortSignal, lastGood: LastGood = new Map()): Promise<Snapshot> {
    const snap = await fetchLive(signal);
    const failed = new Set(snap.errors.map((e) => e.feed));
    for (const feed of Object.keys(FEEDS)) {
      if (!failed.has(feed)) {
        lastGood.set(feed, { trains: snap.trains.filter((t) => t.feed === feed), fetchedAt: snap.fetchedAt });
        continue;
      }
      const kept = lastGood.get(feed);
      if (kept && snap.fetchedAt - kept.fetchedAt <= KEEP_FEED_SECONDS) {
        snap.trains.push(...kept.trains);
        snap.keptFeeds.push(feed);
        failed.delete(feed);
      }
    }
    if (!failed.size) return snap;
    try {
      snap.trains.push(...sampleTrains(await loadSample(), snap.fetchedAt, failed));
      snap.sampledFeeds = [...failed];
    } catch (err) {
      console.warn("NycSubway: sample unavailable too:", err);
    }
    return snap;
  }

  let sampleData: Promise<Sample> | null = null;

  export function loadSample(url = "/assets/data/nyc-subway-sample.json"): Promise<Sample> {
    sampleData ??= fetch(url).then((r) => {
      if (!r.ok) throw new Error(`sample HTTP ${r.status}`);
      return r.json() as Promise<Sample>;
    });
    sampleData.catch(() => (sampleData = null)); // allow a retry next round
    return sampleData;
  }


  export function sampleTrains(sample: Sample, nowSec: number, feeds?: Set<string>): Train[] {
    const span = sample.recordedTo - sample.recordedFrom;
    const t = sample.recordedFrom + (span > 0 ? (((nowSec - sample.recordedFrom) % span) + span) % span : 0);
    const shift = nowSec - t;
    const loop = span > 0 ? Math.round(shift / span) : 0;
    const trains: Train[] = [];
    for (const [tripId, routeId, feed, direction, firstSeen, stops] of sample.trips) {
      if (feeds && !feeds.has(feed)) continue;
      if (firstSeen > t) continue; 
      const upcoming = stops.filter((s) => (s[2] ?? s[1]) >= t);
      if (!upcoming.length) continue; 
      trains.push({
        tripId: `${tripId}~${loop}`,
        routeId,
        feed,
        direction,
        stops: upcoming.map((s): Stop => [s[0], s[1] + shift, (s[2] ?? s[1]) + shift]),
        status: { stopId: upcoming[0][0], status: "IN_TRANSIT_TO", timestamp: nowSec },
      });
    }
    return trains;
  }

  export async function sampleSnapshot(nowSec: number): Promise<Snapshot> {
    const trains = sampleTrains(await loadSample(), nowSec);
    return { fetchedAt: Math.round(nowSec), trains, errors: [], keptFeeds: [], sampledFeeds: [...new Set(trains.map((t) => t.feed))] };
  }

  let staticData: Promise<StaticData> | null = null;

  export function loadStatic(url = "/assets/data/nyc-subway-static.json"): Promise<StaticData> {
    staticData ??= fetch(url).then((r) => {
      if (!r.ok) throw new Error(`static data HTTP ${r.status}`);
      return r.json() as Promise<StaticData>;
    });
    return staticData;
  }

  export function poll(onUpdate: (snap: Snapshot) => void, intervalMs = 60_000): () => void {
    const lastGood: LastGood = new Map();
    return pollEvery((signal) => fetchSnapshot(signal, lastGood), onUpdate, intervalMs, "NycSubway");
  }

  export function pollEvery<T>(
    load: (signal: AbortSignal) => Promise<T>,
    onUpdate: (value: T) => void,
    intervalMs: number,
    label = "poll",
  ): () => void {
    let timer: number | undefined;
    let controller: AbortController | undefined;
    let stopped = false;
    let inFlight = false;

    const tick = async () => {
      inFlight = true;
      controller = new AbortController();
      try {
        onUpdate(await load(controller.signal));
      } catch (err) {
        if (!stopped) console.warn(`${label}:`, err);
      }
      inFlight = false;
      if (!stopped && !document.hidden) timer = window.setTimeout(tick, intervalMs);
    };

    const onVisibility = () => {
      if (stopped || document.hidden || inFlight) return;
      window.clearTimeout(timer);
      tick();
    };

    document.addEventListener("visibilitychange", onVisibility);
    tick();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }
}
