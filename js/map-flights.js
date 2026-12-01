"use strict";
var SubwayMap;
(function (SubwayMap) {
    SubwayMap.PLANE_ICON_URL = "/assets/graphics/plane.svg";
    SubwayMap.PLANE_SIZE = 18;
    SubwayMap.PLANE_COLOR = [240, 238, 250, 255];
    SubwayMap.FLIGHT_TRAIL_WIDTH = 1.5;
    SubwayMap.FLIGHT_TRAIL_COLOR = [118, 122, 156, 255];
    SubwayMap.FLIGHT_DELAY_SECONDS = 360;
    SubwayMap.FLIGHT_COAST_SECONDS = 120;
    SubwayMap.FLIGHT_FADE_SECONDS = 20;
    SubwayMap.FLIGHT_STALE_SECONDS = NycBus.FLIGHTS_STALE_SECONDS;
    const TANGENT_MAX = 1.5;
    const TRAIL_SAMPLE_SECONDS = 5;
    const FLIGHT_MIN_LEG_SECONDS = 20;
    const KT_TO_KMS = 1.852 / 3600;
    class PlaneBuffer extends SubwayMap.TrainBuffer {
        constructor() {
            super(...arguments);
            this.angles = new Float32Array(0);
        }
        ensure(n) {
            super.ensure(n);
            if (this.angles.length * 2 < this.positions.length)
                this.angles = new Float32Array(this.positions.length / 2);
        }
    }
    SubwayMap.PlaneBuffer = PlaneBuffer;
    function hermite(a, b, s) {
        const dt = b.at - a.at;
        const cx = b.x - a.x, cy = b.y - a.y;
        const lim = Math.hypot(cx, cy) * TANGENT_MAX;
        const tangent = (f) => {
            if (!f.v)
                return [cx, cy];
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
    class FlightTracker {
        constructor(base = Math.floor(Date.now() / 1000)) {
            this.base = base;
            this.tracks = new Map();
            this.primed = false;
            this.box = null;
        }
        get size() {
            return this.tracks.size;
        }
        /** get plane data from snapshot */
        update(geo, flights, now) {
            const shown = now - SubwayMap.FLIGHT_DELAY_SECONDS;
            const fresh = flights && now - flights.t <= SubwayMap.FLIGHT_STALE_SECONDS ? flights : undefined;
            if (fresh) {
                const [la0, lo0, la1, lo1] = fresh.bbox;
                this.box = [...SubwayMap.project(geo.projection, la0, lo0), ...SubwayMap.project(geo.projection, la1, lo1)];
            }
            if (fresh?.loop !== undefined) {
                if (this.loop !== undefined && fresh.loop !== this.loop)
                    for (const tr of this.tracks.values())
                        tr.end = Math.min(tr.end, shown);
                this.loop = fresh.loop;
            }
            const seen = new Set();
            for (const plane of fresh?.planes ?? []) {
                if (!plane.trail.length)
                    continue;
                const key = `${plane.hex}:${plane.trail[0].t}`;
                seen.add(key);
                let tr = this.tracks.get(key);
                if (!tr)
                    this.tracks.set(key, (tr = { fixes: [], lastT: -Infinity, end: Infinity, heading: 0, born: this.primed ? shown : undefined }));
                else if (tr.end <= shown)
                    continue;
                tr.end = Infinity;
                const added = plane.trail.filter((f) => f.t > tr.lastT);
                if (!added.length)
                    continue;
                tr.lastT = added[added.length - 1].t;
                // missing new data, estimate positions
                const last = tr.fixes[tr.fixes.length - 1];
                if (last && shown > last.at) {
                    const [x, y] = this.position(tr, shown);
                    tr.fixes.push({ t: NaN, at: shown, x, y, v: last.v, ground: last.ground });
                }
                for (const f of added) {
                    const [x, y] = SubwayMap.project(geo.projection, f.lat, f.lon);
                    const r = ((f.track ?? 0) * Math.PI) / 180;
                    const speed = (f.gsKt ?? 0) * KT_TO_KMS;
                    const fix = { t: f.t, at: f.t, x, y, v: f.track === null || f.gsKt === null ? null : [speed * Math.sin(r), speed * Math.cos(r)], ground: f.ground };
                    const prev = tr.fixes[tr.fixes.length - 1];
                    if (prev)
                        fix.at = Math.max(fix.t, prev.at + FLIGHT_MIN_LEG_SECONDS);
                    tr.fixes.push(fix);
                }
            }
            // Flights no longer in the data end at their last point; forget them once faded
            for (const [key, tr] of this.tracks) {
                if (!seen.has(key) && tr.end === Infinity)
                    tr.end = tr.fixes[tr.fixes.length - 1].at;
                if (shown > tr.end + SubwayMap.FLIGHT_FADE_SECONDS)
                    this.tracks.delete(key);
            }
            if (fresh?.planes.length)
                this.primed = true;
        }
        /** Where a plane is drawn at display time t */
        position(tr, t) {
            const f = tr.fixes;
            if (t < f[0].at)
                return null;
            for (let i = 1; i < f.length; i++) {
                if (t < f[i].at)
                    return hermite(f[i - 1], f[i], (t - f[i - 1].at) / (f[i].at - f[i - 1].at));
            }
            // Past its newest point, fly on straight
            const last = f[f.length - 1];
            if (!last.v || last.ground || tr.end !== Infinity)
                return [last.x, last.y];
            const dt = Math.min(t - last.at, SubwayMap.FLIGHT_COAST_SECONDS);
            return [last.x + last.v[0] * dt, last.y + last.v[1] * dt];
        }
        /** actually off the ground */
        flying(tr, t) {
            const f = tr.fixes;
            const i = f.findIndex((x) => x.at > t);
            if (i === 0)
                return false;
            if (i > 0)
                return !(f[i - 1].ground && f[i].ground);
            // Past its newest point: still drawn if that's where it landed
            return !f[f.length - 1].ground || (f.length > 1 && !f[f.length - 2].ground);
        }
        fadeFrom(tr) {
            return tr.end !== Infinity ? tr.end : tr.fixes[tr.fixes.length - 1].at + SubwayMap.FLIGHT_COAST_SECONDS;
        }
        inBox(x, y) {
            const b = this.box;
            return !!b && x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
        }
        trails() {
            const seg = [];
            const times = [];
            const base = this.base;
            for (const tr of this.tracks.values()) {
                const end = this.fadeFrom(tr) - base;
                const f = tr.fixes;
                const add = (ax, ay, bx, by, t0, t1) => {
                    seg.push(ax, ay, bx, by);
                    times.push(t0 - base, t1 - base, end);
                };
                for (let i = 1; i < f.length; i++) {
                    const a = f[i - 1], b = f[i];
                    if (a.ground && b.ground)
                        continue; // taxiing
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
                    const T = SubwayMap.FLIGHT_COAST_SECONDS;
                    add(last.x, last.y, last.x + last.v[0] * T, last.y + last.v[1] * T, last.at, last.at + T);
                }
            }
            const count = seg.length / 4;
            const colors = new Uint8Array(count * 4);
            for (let i = 0; i < count; i++)
                colors.set(SubwayMap.FLIGHT_TRAIL_COLOR, i * 4);
            return { segments: new Float32Array(seg), colors, times: new Float32Array(times), count };
        }
        trailTime(now) {
            return now - SubwayMap.FLIGHT_DELAY_SECONDS - this.base;
        }
        fill(buf, now) {
            const t = now - SubwayMap.FLIGHT_DELAY_SECONDS;
            buf.ensure(this.tracks.size);
            buf.tripIds.length = 0;
            let n = 0;
            for (const [key, tr] of this.tracks) {
                let fade = SubwayMap.clamp(1 - (t - this.fadeFrom(tr)) / SubwayMap.FLIGHT_FADE_SECONDS, 0, 1);
                if (tr.born !== undefined)
                    fade *= SubwayMap.clamp((t - Math.max(tr.born, tr.fixes[0].at)) / SubwayMap.FLIGHT_FADE_SECONDS, 0, 1);
                if (fade <= 0 || !this.flying(tr, t))
                    continue;
                const p = this.position(tr, t);
                if (!p || !this.inBox(p[0], p[1]))
                    continue;
                const q = this.position(tr, t - 1);
                if (q && Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-5)
                    tr.heading = Math.atan2(p[0] - q[0], p[1] - q[1]);
                else if (!q && tr.fixes[0].v)
                    tr.heading = Math.atan2(tr.fixes[0].v[0], tr.fixes[0].v[1]);
                buf.positions[n * 2] = p[0];
                buf.positions[n * 2 + 1] = p[1];
                buf.colors.set(SubwayMap.PLANE_COLOR, n * 4);
                buf.colors[n * 4 + 3] = Math.round(SubwayMap.PLANE_COLOR[3] * fade);
                buf.angles[n] = tr.heading;
                buf.tripIds.push(key);
                n++;
            }
            buf.count = n;
        }
    }
    SubwayMap.FlightTracker = FlightTracker;
    async function loadPlaneIcon(url = SubwayMap.PLANE_ICON_URL, px = 64) {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = px;
        canvas.getContext("2d").drawImage(img, 0, 0, px, px);
        return canvas;
    }
    SubwayMap.loadPlaneIcon = loadPlaneIcon;
})(SubwayMap || (SubwayMap = {}));
