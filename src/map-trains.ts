namespace SubwayMap { 
  export const TRAIN_SIZE = 11;

  export const BLEND_SECONDS = 3;
  export const BLEND_MAX_SECONDS = 120;
  const MAX_SHIFT_SECONDS = 600;
  const SHIFT_MATCH_KM = 0.05;
  const GLIDE_KMS = 0.012;
  const MAX_RUN_SECONDS = 15 * 60;
  export const TRAIN_DWELL_SECONDS = 20;
  export type Departure = [stopId: string, time: number];

  interface Tracked {
    train: NycSubway.Train;
    departed?: Departure;
    shift?: number;
    offset?: [number, number];
    blend: number;
    updatedAt: number;
    bornAt?: number;
    goneAt?: number;
  }

  function dwellTimes(stops: NycSubway.Stop[], i: number): [arrive: number, depart: number] {
    const [, arr, dep] = stops[i];
    const half = (TRAIN_DWELL_SECONDS - (dep - arr)) / 2;
    if (half <= 0) return [arr, dep];
    const before = i > 0 ? (arr - stops[i - 1][2]) / 3 : half;
    const after = i + 1 < stops.length ? (stops[i + 1][1] - dep) / 3 : half;
    return [arr - clamp(half, 0, Math.max(0, before)), dep + clamp(half, 0, Math.max(0, after))];
  }

  export function trainPosition(geo: Geometry, train: NycSubway.Train, now: number, departed?: Departure): [number, number] | null {
    const pos = (stopId: string): [number, number] | null => {
      const i = geo.stationIndex.get(stationOf(stopId));
      return i === undefined ? null : [geo.stations[i * 2], geo.stations[i * 2 + 1]];
    };
    const lerp = (a: [number, number], b: [number, number], t: number): [number, number] => {
      t = Math.min(1, Math.max(0, t));
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };

    const stops = train.stops;
    if (!stops.length) return null;

    // Skip stops the train has already left
    let i = 0;
    while (i < stops.length && dwellTimes(stops, i)[1] <= now) i++;
    if (i === stops.length) return pos(stops[i - 1][0]); // predictions ran out: hold at the last stop

    const nextId = stops[i][0];
    const [arrive] = dwellTimes(stops, i);
    const next = pos(nextId);
    if (!next) return null;
    if (arrive <= now) return next; // dwelling at this stop

    // Where and when the current run started
    let from: Departure | undefined;
    if (i > 0) {
      from = [stops[i - 1][0], dwellTimes(stops, i - 1)[1]];
    } else if (train.status?.status === "STOPPED_AT" && train.status.stopId === nextId) {
      return next; // waiting at its first stop
    } else if (departed && departed[0] !== nextId && departed[1] < arrive && arrive - departed[1] < MAX_RUN_SECONDS) {
      from = departed;
    } else {
      const hop = geo.prevStop.get(`${train.routeId}|${nextId}`) ?? geo.prevStop.get(`*|${nextId}`);
      if (hop && hop[1] > 0) from = [hop[0], arrive - hop[1]];
    }

    const start = from && pos(from[0]);
    if (!from || !start) return next;
    const run = arrive - from[1];
    return lerp(start, next, run > 0 ? smoothstep(clamp((now - from[1]) / run, 0, 1)) : 1);
  }

  /**
   * guess the best shift in estimated time for a match to train position
   */
  function matchShift(geo: Geometry, train: NycSubway.Train, departed: Departure | undefined, now: number, target: [number, number]) {
    const best = { shift: 0, dist: Infinity };
    const test = (s: number) => {
      const p = trainPosition(geo, train, now + s, departed);
      if (!p) return;
      const d = Math.hypot(p[0] - target[0], p[1] - target[1]);
      if (d < best.dist - 1e-6) (best.shift = s), (best.dist = d);
    };
    // Coarse search outwards from no shift, then refine around the best
    for (let s = 0; s <= MAX_SHIFT_SECONDS; s += 5) {
      test(s);
      if (s) test(-s);
    }
    const coarse = best.shift;
    for (let s = 0.5; s < 5; s += 0.5) {
      test(coarse + s);
      test(coarse - s);
    }
    return best.dist < Infinity ? best : null;
  }

  /** 
   * smooth train positions
   */
  export class TrainTracker {
    private tracked = new Map<string, Tracked>();
    private leaving = new Map<string, Tracked>();
    private primed = false;

    get size(): number {
      return this.tracked.size;
    }

    /** Swaps in a new snapshot's trains. */
    update(geo: Geometry, trains: NycSubway.Train[], now: number): void {
      const next = new Map<string, Tracked>();
      for (const train of trains) {
        let old = this.tracked.get(train.tripId);
        let bornAt = old ? old.bornAt : this.primed ? now : undefined;
        if (!old && (old = this.leaving.get(train.tripId))) {
          bornAt = fadeBack(old.goneAt!, now);
          this.leaving.delete(train.tripId);
        }
        let departed = old?.departed;
        const t: Tracked = { train, departed, blend: BLEND_SECONDS, updatedAt: now, bornAt };

        if (old) {
          const still = new Set(train.stops.map((s) => s[0]));
          for (const s of old.train.stops) if (!still.has(s[0])) departed = [s[0], Math.min(s[2], now)];
          t.departed = departed;

          const before = this.displayed(geo, old, now);
          const fit = before && matchShift(geo, train, departed, now, before);
          if (fit && fit.dist <= SHIFT_MATCH_KM) {
            if (Math.abs(fit.shift) >= 0.5) {
              t.shift = fit.shift;
              t.blend = clamp(Math.abs(fit.shift) * 1.5, BLEND_SECONDS, BLEND_MAX_SECONDS);
            }
          } else if (before) {
            const after = trainPosition(geo, train, now, departed);
            if (after) {
              t.offset = [before[0] - after[0], before[1] - after[1]];
              t.blend = clamp(Math.hypot(...t.offset) / GLIDE_KMS, BLEND_SECONDS, BLEND_MAX_SECONDS);
            }
          }
        }
        next.set(train.tripId, t);
      }
      for (const [id, t] of this.tracked) if (!next.has(id)) this.leaving.set(id, { ...t, goneAt: now });
      for (const [id, t] of this.leaving) if (fadeOut(t.goneAt!, now) <= 0) this.leaving.delete(id);
      this.tracked = next;
      if (trains.length) this.primed = true;
    }

    /** Where a tracked train is drawn at now */
    private displayed(geo: Geometry, t: Tracked, now: number): [number, number] | null {
      const k = 1 - (now - t.updatedAt) / t.blend;
      if (k <= 0) t.shift = t.offset = undefined;
      const e = k > 0 ? smoothstep(k) : 0;
      const p = trainPosition(geo, t.train, now + (t.shift ?? 0) * e, t.departed);
      if (!p || !t.offset) return p;
      return [p[0] + t.offset[0] * e, p[1] + t.offset[1] * e];
    }

    /** Fills `buf` with every placeable train at time `now`. */
    fill(buf: TrainBuffer, geo: Geometry, now: number): void {
      buf.ensure(this.tracked.size + this.leaving.size);
      buf.tripIds.length = 0;
      let n = 0;
      for (const group of [this.tracked, this.leaving]) {
        for (const t of group.values()) {
          const alpha = t.goneAt === undefined ? fadeIn(t.bornAt, now) : fadeOut(t.goneAt, now);
          if (alpha <= 0) continue;
          const p = this.displayed(geo, t, now);
          if (!p) continue;
          const color = geo.routeColors.get(t.train.routeId) ?? UNKNOWN_COLOR;
          buf.positions[n * 2] = p[0];
          buf.positions[n * 2 + 1] = p[1];
          buf.colors.set(color, n * 4);
          buf.colors[n * 4 + 3] = Math.round(color[3] * alpha);
          buf.tripIds.push(t.train.tripId);
          n++;
        }
      }
      buf.count = n;
    }
  }
}
