namespace SubwayMap {

  export const PLANE_ICON_URL = "/assets/graphics/plane.svg";
  export const PLANE_SIZE = 18; 
  export const PLANE_COLOR: Rgba = [240, 238, 250, 255];
  export const FLIGHT_TRAIL_WIDTH = 1.5;
  export const FLIGHT_TRAIL_COLOR: Rgba = [118, 122, 156, 255];
  export const FLIGHT_DELAY_SECONDS = 360;
  export const FLIGHT_COAST_SECONDS = 120;
  export const FLIGHT_FADE_SECONDS = 20;
  export const FLIGHT_STALE_SECONDS = NycBus.FLIGHTS_STALE_SECONDS;

  const TANGENT_MAX = 1.5;
  const TRAIL_SAMPLE_SECONDS = 5;
  const FLIGHT_MIN_LEG_SECONDS = 20;
  const KT_TO_KMS = 1.852 / 3600;

  export interface TrailSet {
    segments: Float32Array;
    colors: Uint8Array;
    times: Float32Array;
    count: number;
  }

  interface PlaneFix {
    t: number;
    at: number;
    x: number;
    y: number;
    v: [number, number] | null;
    ground: boolean;
  }

  interface FlightTrack {
    fixes: PlaneFix[];
    lastT: number;
    end: number;
    heading: number;
    born?: number;
  }

  export class PlaneBuffer extends TrainBuffer {
    angles = new Float32Array(0);

    ensure(n: number): void {
      super.ensure(n);
      if (this.angles.length * 2 < this.positions.length) this.angles = new Float32Array(this.positions.length / 2);
    }
  }

  function hermite(a: PlaneFix, b: PlaneFix, s: number): [number, number] {
    const dt = b.at - a.at;
    const cx = b.x - a.x, cy = b.y - a.y;
    const lim = Math.hypot(cx, cy) * TANGENT_MAX;
    const tangent = (f: PlaneFix): [number, number] => {
      if (!f.v) return [cx, cy];
      const mx = f.v[0] * dt, my = f.v[1] * dt, m = Math.hypot(mx, my);
      return m > lim ? [(mx * lim) / m, (my * lim) / m] : [mx, my];
    };
    const [m0x, m0y] = tangent(a), [m1x, m1y] = tangent(b);
    const s2 = s * s, s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
    return [h00 * a.x + h10 * m0x + h01 * b.x + h11 * m1x, h00 * a.y + h10 * m0y + h01 * b.y + h11 * m1y];
  }

  /**
   * smooth plane positions
   */
  export class FlightTracker {
    private tracks = new Map<string, FlightTrack>();
    private primed = false;
    private loop: number | undefined;
    box: [number, number, number, number] | null = null;

    constructor(readonly base = Math.floor(Date.now() / 1000)) {}

    get size(): number {
      return this.tracks.size;
    }

    /** get plane data from snapshot */
    update(geo: Geometry, flights: NycBus.Flights | undefined, now: number): void {
      const shown = now - FLIGHT_DELAY_SECONDS;
      const fresh = flights && now - flights.t <= FLIGHT_STALE_SECONDS ? flights : undefined;
      if (fresh) {
        const [la0, lo0, la1, lo1] = fresh.bbox;
        this.box = [...project(geo.projection, la0, lo0), ...project(geo.projection, la1, lo1)];
      }
      if (fresh?.loop !== undefined) {
        if (this.loop !== undefined && fresh.loop !== this.loop) for (const tr of this.tracks.values()) tr.end = Math.min(tr.end, shown);
        this.loop = fresh.loop;
      }
      const seen = new Set<string>();
      for (const plane of fresh?.planes ?? []) {
        if (!plane.trail.length) continue;
        const key = `${plane.hex}:${plane.trail[0].t}`;
        seen.add(key);
        let tr = this.tracks.get(key);
        if (!tr) this.tracks.set(key, (tr = { fixes: [], lastT: -Infinity, end: Infinity, heading: 0, born: this.primed ? shown : undefined }));
        else if (tr.end <= shown) continue; 
        tr.end = Infinity;
        const added = plane.trail.filter((f) => f.t > tr!.lastT);
        if (!added.length) continue;
        tr.lastT = added[added.length - 1].t;

        // missing new data, estimate positions
        const last = tr.fixes[tr.fixes.length - 1];
        if (last && shown > last.at) {
          const [x, y] = this.position(tr, shown)!;
          tr.fixes.push({ t: NaN, at: shown, x, y, v: last.v, ground: last.ground });
        }
        for (const f of added) {
          const [x, y] = project(geo.projection, f.lat, f.lon);
          const r = ((f.track ?? 0) * Math.PI) / 180;
          const speed = (f.gsKt ?? 0) * KT_TO_KMS;
          const fix: PlaneFix = { t: f.t, at: f.t, x, y, v: f.track === null || f.gsKt === null ? null : [speed * Math.sin(r), speed * Math.cos(r)], ground: f.ground };
          const prev = tr.fixes[tr.fixes.length - 1];
          if (prev) fix.at = Math.max(fix.t, prev.at + FLIGHT_MIN_LEG_SECONDS);
          tr.fixes.push(fix);
        }
      }
      // Flights no longer in the data end at their last point; forget them once faded
      for (const [key, tr] of this.tracks) {
        if (!seen.has(key) && tr.end === Infinity) tr.end = tr.fixes[tr.fixes.length - 1].at;
        if (shown > tr.end + FLIGHT_FADE_SECONDS) this.tracks.delete(key);
      }
      if (fresh?.planes.length) this.primed = true;
    }

    /** Where a plane is drawn at display time t */
    private position(tr: FlightTrack, t: number): [number, number] | null {
      const f = tr.fixes;
      if (t < f[0].at) return null;
      for (let i = 1; i < f.length; i++) {
        if (t < f[i].at) return hermite(f[i - 1], f[i], (t - f[i - 1].at) / (f[i].at - f[i - 1].at));
      }
      // Past its newest point, fly on straight
      const last = f[f.length - 1];
      if (!last.v || last.ground || tr.end !== Infinity) return [last.x, last.y];
      const dt = Math.min(t - last.at, FLIGHT_COAST_SECONDS);
      return [last.x + last.v[0] * dt, last.y + last.v[1] * dt];
    }

    /** actually off the ground */
    private flying(tr: FlightTrack, t: number): boolean {
      const f = tr.fixes;
      const i = f.findIndex((x) => x.at > t);
      if (i === 0) return false;
      if (i > 0) return !(f[i - 1].ground && f[i].ground);
      // Past its newest point: still drawn if that's where it landed
      return !f[f.length - 1].ground || (f.length > 1 && !f[f.length - 2].ground);
    }

    private fadeFrom(tr: FlightTrack): number {
      return tr.end !== Infinity ? tr.end : tr.fixes[tr.fixes.length - 1].at + FLIGHT_COAST_SECONDS;
    }

    private inBox(x: number, y: number): boolean {
      const b = this.box;
      return !!b && x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
    }

    trails(): TrailSet {
      const seg: number[] = [];
      const times: number[] = [];
      const base = this.base;
      for (const tr of this.tracks.values()) {
        const end = this.fadeFrom(tr) - base;
        const f = tr.fixes;
        const add = (ax: number, ay: number, bx: number, by: number, t0: number, t1: number) => {
          seg.push(ax, ay, bx, by);
          times.push(t0 - base, t1 - base, end);
        };
        for (let i = 1; i < f.length; i++) {
          const a = f[i - 1], b = f[i];
          if (a.ground && b.ground) continue; // taxiing
          const dt = b.at - a.at;
          const n = Math.min(48, Math.max(1, Math.ceil(dt / TRAIL_SAMPLE_SECONDS)));
          let [px, py] = [a.x, a.y];
          for (let k = 1; k <= n; k++) {
            const [x, y] = hermite(a, b, k / n);
            add(px, py, x, y, a.at + ((k - 1) / n) * dt, a.at + (k / n) * dt);
            [px, py] = [x, y];
          }
        }
        // The straight stretch it flies on past its newest point, if data runs late
        const last = f[f.length - 1];
        if (last.v && !last.ground && tr.end === Infinity) {
          const T = FLIGHT_COAST_SECONDS;
          add(last.x, last.y, last.x + last.v[0] * T, last.y + last.v[1] * T, last.at, last.at + T);
        }
      }
      const count = seg.length / 4;
      const colors = new Uint8Array(count * 4);
      for (let i = 0; i < count; i++) colors.set(FLIGHT_TRAIL_COLOR, i * 4);
      return { segments: new Float32Array(seg), colors, times: new Float32Array(times), count };
    }

    trailTime(now: number): number {
      return now - FLIGHT_DELAY_SECONDS - this.base;
    }

    fill(buf: PlaneBuffer, now: number): void {
      const t = now - FLIGHT_DELAY_SECONDS;
      buf.ensure(this.tracks.size);
      buf.tripIds.length = 0;
      let n = 0;
      for (const [key, tr] of this.tracks) {
        let fade = clamp(1 - (t - this.fadeFrom(tr)) / FLIGHT_FADE_SECONDS, 0, 1);
        if (tr.born !== undefined) fade *= clamp((t - Math.max(tr.born, tr.fixes[0].at)) / FLIGHT_FADE_SECONDS, 0, 1);
        if (fade <= 0 || !this.flying(tr, t)) continue;
        const p = this.position(tr, t);
        if (!p || !this.inBox(p[0], p[1])) continue;
        const q = this.position(tr, t - 1);
        if (q && Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-5) tr.heading = Math.atan2(p[0] - q[0], p[1] - q[1]);
        else if (!q && tr.fixes[0].v) tr.heading = Math.atan2(tr.fixes[0].v[0], tr.fixes[0].v[1]);
        buf.positions[n * 2] = p[0];
        buf.positions[n * 2 + 1] = p[1];
        buf.colors.set(PLANE_COLOR, n * 4);
        buf.colors[n * 4 + 3] = Math.round(PLANE_COLOR[3] * fade);
        buf.angles[n] = tr.heading;
        buf.tripIds.push(key);
        n++;
      }
      buf.count = n;
    }
  }

  export async function loadPlaneIcon(url = PLANE_ICON_URL, px = 64): Promise<HTMLCanvasElement> {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = px;
    canvas.getContext("2d")!.drawImage(img, 0, 0, px, px);
    return canvas;
  }
}
