/**
 * gets bus and plane data
 */

namespace NycBus {
  export const LIVE_URL = "https://data.jackblazes.net/nyc-bus";
  export const SAMPLE_URL = "/assets/data/nyc-bus-sample.json";
  export const STALE_SECONDS = 10 * 60;
  const SAMPLE_GONE_SECONDS = 5 * 60;
  export const FLIGHT_SAMPLE_URL = "/assets/data/nyc-flights-sample.json";
  export const FLIGHTS_STALE_SECONDS = 10 * 60;
  export const FLIGHT_SAMPLE_LOOKAHEAD_SECONDS = 4 * 60;

  export interface Bus {
    id: string;
    routeId: string;
    lat: number;
    lon: number;
    bearing: number | null;
    timestamp: number;
    prev?: { lat: number; lon: number; timestamp: number };
  }

  export interface Snapshot {
    fetchedAt: number;
    buses: Bus[];
    sampled?: boolean;
    flights?: Flights;
    flightsSampled?: boolean;
  }

  export interface FlightFix {
    t: number;
    lat: number;
    lon: number;
    ground: boolean;
    altFt: number;
    track: number | null;
    gsKt: number | null;
  }

  export interface Flight {
    hex: string;
    callsign: string;
    type: string;
    trail: FlightFix[];
  }

  export interface Flights {
    t: number;
    bbox: [number, number, number, number];
    planes: Flight[];
    loop?: number;
  }

  export interface BusSample {
    recordedFrom: number;
    recordedTo: number;
    buses: [id: string, routeId: string, fixes: number[]][];
  }

  export interface FlightSample {
    recordedFrom: number;
    recordedTo: number;
    bbox: [number, number, number, number];
    planes: [hex: string, callsign: string, type: string, points: number[]][];
    snapshots: [t: number, trails: number[]][];
  }

  type RawBus = [string, string, number, number, number, number, number?, number?, number?];
  type RawPlane = [hex: string, callsign: string, type: string, trail: number[]];
  type RawFlights = { t: number; bbox: [number, number, number, number]; planes: RawPlane[] };
  type Raw = { fetchedAt: number; data: { t: number; buses: RawBus[]; flights?: RawFlights } };

  let sampleData: Promise<{ sample: BusSample; tracks: { id: string; routeId: string; fixes: [number, number, number][] }[] }> | null = null;
  let flightSampleData: Promise<FlightSample> | null = null;

  function decodeFlights(raw: RawFlights): Flights {
    return {
      t: raw.t,
      bbox: raw.bbox,
      planes: raw.planes.map(([hex, callsign, type, enc]) => {
        const trail: FlightFix[] = [];
        for (let k = 0; k + 5 < enc.length; k += 6) {
          trail.push({
            t: enc[k],
            lat: enc[k + 1] / 1e4,
            lon: enc[k + 2] / 1e4,
            ground: enc[k + 3] < 0,
            altFt: Math.max(0, enc[k + 3]) * 100,
            track: enc[k + 4] < 0 ? null : enc[k + 4],
            gsKt: enc[k + 5] < 0 ? null : enc[k + 5],
          });
        }
        return { hex, callsign, type, trail };
      }),
    };
  }

  export async function fetchBuses(url = LIVE_URL, signal?: AbortSignal): Promise<Snapshot> {
    const r = await fetch(url, { signal, cache: "no-store" });
    if (!r.ok) throw new Error(`buses HTTP ${r.status}`);
    const body = (await r.json()) as Raw;
    return {
      fetchedAt: body.fetchedAt,
      buses: body.data.buses.map(([id, routeId, lat, lon, bearing, timestamp, pLat, pLon, pTs]) => ({
        id,
        routeId,
        lat: lat / 1e5,
        lon: lon / 1e5,
        bearing: bearing < 0 ? null : bearing,
        timestamp,
        prev: pTs ? { lat: pLat! / 1e5, lon: pLon! / 1e5, timestamp: pTs } : undefined,
      })),
      flights: body.data.flights ? decodeFlights(body.data.flights) : undefined,
    };
  }

  function loadSample(url = SAMPLE_URL) {
    sampleData ??= fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`bus sample HTTP ${r.status}`);
        return r.json() as Promise<BusSample>;
      })
      .then((sample) => ({
        sample,
        tracks: sample.buses.map(([id, routeId, enc]) => {
          const fixes: [number, number, number][] = [];
          let t = 0, lat = 0, lon = 0;
          for (let k = 0; k < enc.length; k += 3) fixes.push([(t += enc[k]), (lat += enc[k + 1]), (lon += enc[k + 2])]);
          return { id, routeId, fixes };
        }),
      }));
    sampleData.catch(() => (sampleData = null));
    return sampleData;
  }

  export async function sampleBuses(nowSec: number, url = SAMPLE_URL): Promise<Snapshot> {
    const { sample, tracks } = await loadSample(url);
    const span = sample.recordedTo - sample.recordedFrom;
    const t = sample.recordedFrom + (span > 0 ? (((nowSec - sample.recordedFrom) % span) + span) % span : 0);
    const shift = nowSec - t;
    const loop = span > 0 ? Math.round(shift / span) : 0;
    // Per vehicle, the route entry it was on at t (the latest one started by then)
    const current = new Map<string, Bus>();
    for (const tr of tracks) {
      let i = tr.fixes.length - 1;
      while (i >= 0 && tr.fixes[i][0] > t) i--;
      if (i < 0 || t - tr.fixes[i][0] > SAMPLE_GONE_SECONDS) continue; // not on the road at t
      const [ts, lat, lon] = tr.fixes[i];
      const prev = tr.fixes[i - 1];
      const id = `${tr.id}~${loop}`;
      const old = current.get(id);
      if (old && old.timestamp >= ts + shift) continue;
      current.set(id, {
        id,
        routeId: tr.routeId,
        lat: lat / 1e5,
        lon: lon / 1e5,
        bearing: null,
        timestamp: ts + shift,
        prev: prev ? { lat: prev[1] / 1e5, lon: prev[2] / 1e5, timestamp: prev[0] + shift } : undefined,
      });
    }
    return { fetchedAt: Math.round(nowSec), buses: [...current.values()], sampled: true };
  }

  function loadFlightSample(url = FLIGHT_SAMPLE_URL): Promise<FlightSample> {
    flightSampleData ??= fetch(url).then((r) => {
      if (!r.ok) throw new Error(`flight sample HTTP ${r.status}`);
      return r.json() as Promise<FlightSample>;
    });
    flightSampleData.catch(() => (flightSampleData = null)); // allow a retry next round
    return flightSampleData;
  }

  export async function sampleFlights(nowSec: number, url = FLIGHT_SAMPLE_URL): Promise<Flights> {
    const sample = await loadFlightSample(url);
    const span = sample.recordedTo - sample.recordedFrom;
    const t = sample.recordedFrom + (span > 0 ? (((nowSec - sample.recordedFrom) % span) + span) % span : 0);
    const shift = Math.round(nowSec - t);
    const loop = span > 0 ? Math.round(shift / span) : 0;
    let snap: [number, number[]] | undefined;
    for (const s of sample.snapshots) if (s[0] <= t + FLIGHT_SAMPLE_LOOKAHEAD_SECONDS) snap = s;
    if (!snap) return { t: Math.round(nowSec), bbox: sample.bbox, planes: [], loop };
    const planes: RawPlane[] = [];
    const trails = snap[1];
    for (let k = 0; k + 2 < trails.length; k += 3) {
      const [hex, callsign, type, points] = sample.planes[trails[k]];
      const trail = points.slice(trails[k + 1] * 6, (trails[k + 1] + trails[k + 2]) * 6);
      for (let i = 0; i < trail.length; i += 6) trail[i] += shift;
      planes.push([hex, callsign, type, trail]);
    }
    const flights = decodeFlights({ t: snap[0] + shift, bbox: sample.bbox, planes });
    flights.loop = loop;
    return flights;
  }

  export async function fetchBusesOrSample(url = LIVE_URL, signal?: AbortSignal, sampleUrl = SAMPLE_URL, flightSampleUrl = FLIGHT_SAMPLE_URL): Promise<Snapshot> {
    const now = Date.now() / 1000;
    let snap: Snapshot | undefined;
    try {
      snap = await fetchBuses(url, signal);
      if (now - snap.fetchedAt > STALE_SECONDS) {
        console.warn(`NycBus: proxy data is ${Math.round(now - snap.fetchedAt)} s old; using the recording`);
        snap = undefined;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      console.warn("NycBus: proxy unavailable; using the recording:", err);
    }
    snap ??= await sampleBuses(now, sampleUrl);
    if (!snap.flights || now - snap.flights.t > FLIGHTS_STALE_SECONDS) {
      try {
        snap.flights = await sampleFlights(now, flightSampleUrl);
        snap.flightsSampled = true;
      } catch (err) {
        console.warn("NycBus: no live or recorded flights:", err);
      }
    }
    return snap;
  }

  export async function sampleSnapshot(nowSec: number, sampleUrl = SAMPLE_URL, flightSampleUrl = FLIGHT_SAMPLE_URL): Promise<Snapshot> {
    const snap = await sampleBuses(nowSec, sampleUrl);
    try {
      snap.flights = await sampleFlights(nowSec, flightSampleUrl);
      snap.flightsSampled = true;
    } catch (err) {
      console.warn("NycBus: no recorded flights:", err);
    }
    return snap;
  }

  export function poll(onUpdate: (snap: Snapshot) => void, url = LIVE_URL, intervalMs = 60_000): () => void {
    return NycSubway.pollEvery((signal) => fetchBusesOrSample(url, signal), onUpdate, intervalMs, "NycBus");
  }
}
