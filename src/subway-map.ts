namespace SubwayMap {
  export const LINE_WIDTH = 5;
  export const STATION_SIZE = 7; 
  export const CIRCLE_OUTLINE = 1.5; 
  export const SHOW_LABELS = false;
  export const LABEL_HEIGHT = 18;
  export const LABEL_FONT = "12px sans-serif";
  export const LABEL_PADDING = 4; 
  export const LABEL_GAP = 4;

  export const VIEW_CENTER: [lat: number, lon: number] = [40.714, -73.874];
  export const VIEW_SPAN_KM = 10;
  export const MIN_SPAN_KM = 0.5;
  export const MAX_SPAN_KM = 80;

  export const stationOf = (stopId: string) => stopId.replace(/[NS]$/, "");
  export const LAND_DATA_URL = "/assets/data/nyc-land.json";
  export const FADE_SECONDS = 60;

  export const UNKNOWN_COLOR: Rgba = [128, 128, 128, 255];

  export type Rgba = [number, number, number, number];
  export type MeasureText = (text: string) => number;

  export interface Projection {
    lat0: number;
    lon0: number;
    kx: number;
    ky: number;
  }

  export interface Geometry {
    projection: Projection;
    bounds: [number, number, number, number];
    segments: Float32Array;
    segmentColors: Uint8Array;
    segmentCount: number;
    stations: Float32Array;
    stationIds: string[];
    stationCount: number;
    stationIndex: Map<string, number>;
    labels: Float32Array;
    labelText: string[];
    prevStop: Map<string, [string, number]>;
    routeColors: Map<string, Rgba>;
  }

  export function hexToRgba(hex: string): Rgba {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!m) return UNKNOWN_COLOR;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  }

  export function canvasMeasure(): MeasureText {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = LABEL_FONT;
    return (text) => ctx.measureText(text).width;
  }

  export interface LandData {
    scale: number;
    bbox: [number, number, number, number];
    rings: number[][];
  }

  export interface LandMesh {
    vertices: Float32Array;
    fanVertices: number;
  }

  export interface Running {
    renderer: Renderer;
    geometry: Geometry;
    clock: MapClock;
    setTime(live: boolean, speed?: number): void;
    stop(): void;
  }

  export interface StartOptions {
    onStatus?: (text: string) => void;
    busUrl?: string | null;
    interactive?: boolean;
    redrawMs?: number;
    center?: [lat: number, lon: number];
    spanKm?: number;
    dim?: { color: Rgba; amount: number };
    clock?: MapClock;
  }

  export const smoothstep = (k: number) => k * k * (3 - 2 * k);
  export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  export const fadeIn = (bornAt: number | undefined, now: number) => (bornAt === undefined ? 1 : clamp((now - bornAt) / FADE_SECONDS, 0, 1));
  export const fadeOut = (goneAt: number, now: number) => clamp(1 - (now - goneAt) / FADE_SECONDS, 0, 1);
  export const fadeBack = (goneAt: number, now: number) => now - FADE_SECONDS * fadeOut(goneAt, now);

  export function makeProjection(lat0: number, lon0: number): Projection {
    return { lat0, lon0, kx: 111.32 * Math.cos((lat0 * Math.PI) / 180), ky: 110.57 };
  }

  export function project(p: Projection, lat: number, lon: number): [number, number] {
    return [(lon - p.lon0) * p.kx, (lat - p.lat0) * p.ky];
  }

  export function buildGeometry(data: NycSubway.StaticData, measure: MeasureText): Geometry {
    const ids = Object.keys(data.stations);
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const id of ids) {
      const [, lat, lon] = data.stations[id];
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
      minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
    }
    const projection = makeProjection((minLat + maxLat) / 2, (minLon + maxLon) / 2);

    const stations = new Float32Array(ids.length * 2);
    const labels = new Float32Array(ids.length * 4);
    const labelText: string[] = [];
    const stationIndex = new Map<string, number>();
    const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];

    ids.forEach((id, i) => {
      const [name, lat, lon] = data.stations[id];
      const [x, y] = project(projection, lat, lon);
      stations[i * 2] = x;
      stations[i * 2 + 1] = y;
      stationIndex.set(id, i);
      bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);

      labels.set([x, y, Math.ceil(measure(name)) + LABEL_PADDING * 2, LABEL_HEIGHT], i * 4);
      labelText.push(name);
    });

    const routeColors = new Map<string, Rgba>();
    for (const [route, [, color]] of Object.entries(data.routes)) routeColors.set(route, hexToRgba(color));

    const seg: number[] = [];
    const segColor: number[] = [];
    const prevStop = new Map<string, [string, number]>();
    const prevCount = new Map<string, number>();

    for (const [route, edges] of Object.entries(data.edges)) {
      const color = routeColors.get(route) ?? UNKNOWN_COLOR;
      const seen = new Set<string>();
      for (const [from, to, sec, count] of edges) {
        for (const key of [`${route}|${to}`, `*|${to}`]) {
          if ((prevCount.get(key) ?? 0) < count) {
            prevCount.set(key, count);
            prevStop.set(key, [from, sec]);
          }
        }

        const a = stationIndex.get(stationOf(from));
        const b = stationIndex.get(stationOf(to));
        if (a === undefined || b === undefined || a === b) continue;
        const key = a < b ? `${a}-${b}` : `${b}-${a}`;
        if (seen.has(key)) continue;
        seen.add(key);
        seg.push(stations[a * 2], stations[a * 2 + 1], stations[b * 2], stations[b * 2 + 1]);
        segColor.push(...color);
      }
    }

    return {
      projection,
      bounds,
      segments: new Float32Array(seg),
      segmentColors: new Uint8Array(segColor),
      segmentCount: seg.length / 4,
      stations,
      stationIds: ids,
      stationCount: ids.length,
      stationIndex,
      labels,
      labelText,
      prevStop,
      routeColors,
    };
  }

  export async function loadLand(url = LAND_DATA_URL): Promise<LandData> {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`land data HTTP ${r.status}`);
    return r.json() as Promise<LandData>;
  }

  export function buildLand(data: LandData, projection: Projection): LandMesh {
    let n = 0;
    for (const r of data.rings) n += Math.max(0, r.length / 2 - 2) * 3;
    const v = new Float32Array((n + 6) * 2);
    let i = 0;
    for (const r of data.rings) {
      const pts: [number, number][] = [];
      let lat = 0, lon = 0;
      for (let k = 0; k < r.length; k += 2) {
        lat += r[k];
        lon += r[k + 1];
        pts.push(project(projection, lat / data.scale, lon / data.scale));
      }
      for (let k = 1; k + 1 < pts.length; k++) {
        v.set(pts[0], i);
        v.set(pts[k], i + 2);
        v.set(pts[k + 1], i + 4);
        i += 6;
      }
    }
    const [minLat, minLon, maxLat, maxLon] = data.bbox;
    const [x0, y0] = project(projection, minLat, minLon);
    const [x1, y1] = project(projection, maxLat, maxLon);
    v.set([x0, y0, x1, y0, x0, y1, x0, y1, x1, y0, x1, y1], i);
    return { vertices: v, fanVertices: n };
  }

  export class TrainBuffer {
    positions = new Float32Array(0);
    colors = new Uint8Array(0);
    count = 0;
    tripIds: string[] = [];

    ensure(n: number): void {
      if (this.positions.length >= n * 2) return;
      const cap = Math.max(64, 1 << Math.ceil(Math.log2(n)));
      this.positions = new Float32Array(cap * 2);
      this.colors = new Uint8Array(cap * 4);
    }
  }

  // start and draw
  export async function start(canvas: HTMLCanvasElement, options: StartOptions = {}): Promise<Running> {
    const { onStatus, busUrl = NycBus.LIVE_URL, interactive = true, redrawMs = 0, center = VIEW_CENTER, spanKm = VIEW_SPAN_KM } = options;
    const clock = options.clock ?? new MapClock();
    const renderer = new Renderer(canvas);
    renderer.dim = options.dim ?? null;
    const geometry = buildGeometry(await NycSubway.loadStatic(), canvasMeasure());
    renderer.setGeometry(geometry);

    loadLand()
      .then((land) => renderer.setLand(buildLand(land, geometry.projection)))
      .catch((err) => console.warn("SubwayMap: no land outlines:", err));

    let tracker = new TrainTracker();
    let busTracker = new BusTracker();
    let flightTracker = new FlightTracker(Math.floor(clock.now()));
    const buffer = new TrainBuffer();
    const busBuffer = new TrainBuffer();
    const planeBuffer = new PlaneBuffer();

    const busColors = new Map<string, Rgba>();
    let busNetworks: Map<string, RouteNet> | null = null;
    let busStops: BusStopIndex | null = null;
    loadBusStatic()
      .then((bus) => {
        const lines = decodeBusLines(bus, geometry.projection);
        renderer.setBusLines(buildBusLines(bus, lines));
        busNetworks = buildBusNetworks(lines);
        busTracker.setNetworks(busNetworks);
        const stops = buildBusStops(bus, geometry.projection);
        renderer.setBusStops(stops);
        busStops = new BusStopIndex(stops, bus.routeStops);
        busTracker.setStops(busStops);
        for (const [id, [, color]] of Object.entries(bus.routes)) busColors.set(id, hexToRgba(color));
      })
      .catch((err) => console.warn("SubwayMap: no bus routes:", err));

    loadPlaneIcon()
      .then((icon) => renderer.setPlaneIcon(icon))
      .catch((err) => console.warn("SubwayMap: no plane icon (drawing triangles):", err));

    // live data logic
    let stopData = () => {};
    const startData = () => {
      const live = clock.live;
      const speed = live ? 1 : clock.speed;

      let lastBusFetch = 0;
      const onBuses = (snap: NycBus.Snapshot) => {
        if (snap.fetchedAt === lastBusFetch) return;
        lastBusFetch = snap.fetchedAt;
        const now = clock.now();
        busTracker.update(geometry, snap.buses, now);
        flightTracker.update(geometry, snap.flights, now);
        renderer.setTrails(flightTracker.trails());
        renderer.flightBox = flightTracker.box;
      };
      const onTrains = (snap: NycSubway.Snapshot) => {
        tracker.update(geometry, snap.trains, clock.now());
        const kept = snap.keptFeeds.length ? `, ${snap.keptFeeds.length} feeds kept from earlier` : "";
        const source = live ? kept + (snap.sampledFeeds.length ? `, ${snap.sampledFeeds.length} feeds from sample` : "") : `, recording at ${speed.toFixed(1)}x`;
        onStatus?.(`${snap.trains.length} trains at ${new Date(snap.fetchedAt * 1000).toLocaleTimeString()}${source}`);
      };

      const stops = [
        live
          ? NycSubway.poll(onTrains)
          : NycSubway.pollEvery(() => NycSubway.sampleSnapshot(clock.now()), onTrains, Math.max(REPLAY_MIN_POLL_MS, 60_000 / speed), "NycSubway replay"),
        !busUrl
          ? () => {}
          : live
            ? NycBus.poll(onBuses, busUrl, BUS_POLL_MS)
            : NycSubway.pollEvery(() => NycBus.sampleSnapshot(clock.now()), onBuses, Math.max(REPLAY_MIN_POLL_MS, BUS_POLL_MS / speed), "NycBus replay"),
      ];
      stopData = () => stops.forEach((stop) => stop());
    };
    startData();

    let restartTimer: number | undefined;
    const setTime = (live: boolean, speed?: number) => {
      const switched = live !== clock.live;
      clock.set(live, speed);
      window.clearTimeout(restartTimer);
      if (!switched) {
        restartTimer = window.setTimeout(() => {
          stopData();
          startData();
        }, 300);
        return;
      }
      stopData();
      tracker = new TrainTracker();
      busTracker = new BusTracker();
      if (busNetworks) busTracker.setNetworks(busNetworks);
      if (busStops) busTracker.setStops(busStops);
      flightTracker = new FlightTracker(Math.floor(clock.now()));
      renderer.setTrails(flightTracker.trails());
      renderer.flightBox = null;
      startData();
    };

    const onVisibility = () => (document.hidden ? clock.pause() : clock.resume());
    document.addEventListener("visibilitychange", onVisibility);
    if (document.hidden) clock.pause();

    renderer.resize();
    renderer.focus(...project(geometry.projection, ...center), spanKm);
    const detach = interactive ? enableInteraction(renderer) : () => {};

    let frame = 0;
    let drawnAt = -Infinity;
    const loop = () => {
      frame = requestAnimationFrame(loop);
      if (renderer.resize()) drawnAt = -Infinity;
      if (performance.now() - drawnAt < redrawMs) return;
      drawnAt = performance.now();
      const now = clock.now();
      tracker.fill(buffer, geometry, now);
      renderer.setTrains(buffer);
      busTracker.fill(busBuffer, busColors, now);
      renderer.setBuses(busBuffer);
      flightTracker.fill(planeBuffer, now);
      renderer.setPlanes(planeBuffer);
      renderer.trailTime = flightTracker.trailTime(now);
      renderer.draw();
    };
    loop();

    return {
      renderer,
      geometry,
      clock,
      setTime,
      stop() {
        cancelAnimationFrame(frame);
        window.clearTimeout(restartTimer);
        document.removeEventListener("visibilitychange", onVisibility);
        stopData();
        detach();
      },
    };
  }

  export function enableInteraction(renderer: Renderer): () => void {
    const canvas = renderer.canvas;
    const pointers = new Map<number, [number, number]>();
    canvas.style.touchAction = "none"; 
    canvas.style.cursor = "grab";

    const local = (e: MouseEvent): [number, number] => {
      const r = canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      renderer.zoomAt(...local(e), Math.exp(-e.deltaY * unit * 0.0015));
    };

    const onDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      canvas.style.cursor = "grabbing";
    };

    const onMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const cur = local(e);
      if (pointers.size === 1) {
        renderer.panBy(cur[0] - prev[0], cur[1] - prev[1]);
      } else if (pointers.size === 2) {
        const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
        const mid0 = [(prev[0] + other[0]) / 2, (prev[1] + other[1]) / 2];
        const mid1: [number, number] = [(cur[0] + other[0]) / 2, (cur[1] + other[1]) / 2];
        const d0 = Math.hypot(prev[0] - other[0], prev[1] - other[1]);
        const d1 = Math.hypot(cur[0] - other[0], cur[1] - other[1]);
        renderer.panBy(mid1[0] - mid0[0], mid1[1] - mid0[1]);
        if (d0 > 0) renderer.zoomAt(...mid1, d1 / d0);
      }
      pointers.set(e.pointerId, cur);
    };

    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (!pointers.size) canvas.style.cursor = "grab";
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
    };
  }
}
