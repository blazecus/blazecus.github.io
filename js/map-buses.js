"use strict";
var SubwayMap;
(function (SubwayMap) {
    SubwayMap.BUS_LINE_WIDTH = 2;
    SubwayMap.BUS_LINE_ALPHA = 0.5;
    SubwayMap.BUS_DATA_URL = "/assets/data/nyc-bus-static.json";
    SubwayMap.BUS_SIZE = 7;
    SubwayMap.BUS_STOP_SIZE = 3;
    SubwayMap.BUS_DELAY_SECONDS = 240;
    SubwayMap.BUS_POLL_MS = 30000;
    SubwayMap.BUS_COAST_SECONDS = 120;
    SubwayMap.BUS_MIN_LEG_SECONDS = 20;
    SubwayMap.BUS_CATCHUP_KMS = 0.025;
    SubwayMap.BUS_SNAP_KM = 0.08;
    SubwayMap.BUS_DETOUR_RATIO = 2;
    SubwayMap.BUS_DETOUR_KM = 0.3;
    SubwayMap.BUS_DASH = [2, 4];
    SubwayMap.BUS_CRUISE_KMS = 0.0075;
    SubwayMap.BUS_STOP_SECONDS = 20;
    const BUS_STOP_NEAR_KM = 0.03;
    const BUS_STOP_MERGE_KM = 0.06;
    const BUS_STOP_CELL_KM = 0.1;
    const lineLength = (net, line) => net.dist[line][net.dist[line].length - 1];
    async function loadBusStatic(url = SubwayMap.BUS_DATA_URL) {
        const r = await fetch(url);
        if (!r.ok)
            throw new Error(`bus data HTTP ${r.status}`);
        return r.json();
    }
    SubwayMap.loadBusStatic = loadBusStatic;
    function decodeBusLines(data, projection) {
        const out = new Map();
        for (const [id, [, , lines]] of Object.entries(data.routes)) {
            out.set(id, lines.map((l) => {
                const pts = new Float32Array(l.length);
                let lat = 0, lon = 0;
                for (let k = 0; k < l.length; k += 2) {
                    lat += l[k];
                    lon += l[k + 1];
                    pts.set(SubwayMap.project(projection, lat / data.scale, lon / data.scale), k);
                }
                return pts;
            }));
        }
        return out;
    }
    SubwayMap.decodeBusLines = decodeBusLines;
    function buildBusLines(data, decoded) {
        let n = 0;
        for (const lines of decoded.values())
            for (const l of lines)
                n += l.length / 2 - 1;
        const segments = new Float32Array(n * 4);
        const colors = new Uint8Array(n * 4);
        const starts = new Float32Array(n);
        const alpha = Math.round(SubwayMap.BUS_LINE_ALPHA * 255);
        let i = 0;
        for (const [id, lines] of decoded) {
            const rgba = SubwayMap.hexToRgba(data.routes[id][1]);
            rgba[3] = alpha;
            for (const l of lines) {
                let along = 0;
                for (let k = 2; k < l.length; k += 2) {
                    segments.set(l.subarray(k - 2, k + 2), i * 4);
                    colors.set(rgba, i * 4);
                    starts[i] = along;
                    along += Math.hypot(l[k] - l[k - 2], l[k + 1] - l[k - 1]);
                    i++;
                }
            }
        }
        return { segments, colors, starts, count: i };
    }
    SubwayMap.buildBusLines = buildBusLines;
    function buildBusNetworks(decoded) {
        const nets = new Map();
        for (const [id, lines] of decoded) {
            const nodeIds = new Map();
            const nodeLines = [];
            const node = (x, y, line) => {
                const key = `${x},${y}`;
                let n = nodeIds.get(key);
                if (n === undefined) {
                    nodeIds.set(key, (n = nodeLines.length));
                    nodeLines.push([]);
                }
                if (!nodeLines[n].includes(line))
                    nodeLines[n].push(line);
                return n;
            };
            const ends = new Int32Array(lines.length * 2);
            const dist = lines.map((l, i) => {
                const d = new Float32Array(l.length / 2);
                for (let k = 1; k < d.length; k++)
                    d[k] = d[k - 1] + Math.hypot(l[k * 2] - l[k * 2 - 2], l[k * 2 + 1] - l[k * 2 - 1]);
                ends[i * 2] = node(l[0], l[1], i);
                ends[i * 2 + 1] = node(l[l.length - 2], l[l.length - 1], i);
                return d;
            });
            nets.set(id, { lines, dist, ends, nodeLines });
        }
        return nets;
    }
    SubwayMap.buildBusNetworks = buildBusNetworks;
    function snapToRoute(net, x, y) {
        let best = SubwayMap.BUS_SNAP_KM * SubwayMap.BUS_SNAP_KM;
        let spot = null;
        net.lines.forEach((l, line) => {
            const d = net.dist[line];
            for (let k = 2; k < l.length; k += 2) {
                const ax = l[k - 2], ay = l[k - 1];
                const dx = l[k] - ax, dy = l[k + 1] - ay;
                const len2 = dx * dx + dy * dy;
                const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
                const px = ax + dx * t, py = ay + dy * t;
                const d2 = (px - x) ** 2 + (py - y) ** 2;
                if (d2 < best) {
                    best = d2;
                    spot = { line, at: d[k / 2 - 1] + (d[k / 2] - d[k / 2 - 1]) * t, x: px, y: py };
                }
            }
        });
        return spot;
    }
    function pathPush(p, x, y) {
        const n = p.pts.length;
        if (n === 0) {
            p.pts.push(x, y);
            p.dist.push(0);
        }
        else if (x !== p.pts[n - 2] || y !== p.pts[n - 1]) {
            p.dist.push(p.dist[p.dist.length - 1] + Math.hypot(x - p.pts[n - 2], y - p.pts[n - 1]));
            p.pts.push(x, y);
        }
    }
    /** get point on a line given a distance along that line */
    function pointOnLine(net, line, at) {
        const l = net.lines[line], d = net.dist[line];
        let k = 1;
        while (k < d.length - 1 && d[k] < at)
            k++;
        const t = d[k] > d[k - 1] ? Math.max(0, Math.min(1, (at - d[k - 1]) / (d[k] - d[k - 1]))) : 0;
        return [l[k * 2 - 2] + (l[k * 2] - l[k * 2 - 2]) * t, l[k * 2 - 1] + (l[k * 2 + 1] - l[k * 2 - 1]) * t];
    }
    /** adding part of a line to a path */
    function pathAddSlice(p, net, line, from, to) {
        const l = net.lines[line], d = net.dist[line];
        pathPush(p, ...pointOnLine(net, line, from));
        if (from < to) {
            for (let k = 0; k < d.length; k++)
                if (d[k] > from && d[k] < to)
                    pathPush(p, l[k * 2], l[k * 2 + 1]);
        }
        else {
            for (let k = d.length - 1; k >= 0; k--)
                if (d[k] < from && d[k] > to)
                    pathPush(p, l[k * 2], l[k * 2 + 1]);
        }
        pathPush(p, ...pointOnLine(net, line, to));
    }
    /** routing paths between gps positions for bus position interpolation */
    function routePath(net, a, b) {
        const path = { pts: [], dist: [] };
        if (a.line === b.line) {
            pathAddSlice(path, net, a.line, a.at, b.at);
            path.endDir = Math.sign(b.at - a.at);
            return path;
        }
        const n = net.nodeLines.length;
        const cost = new Float64Array(n).fill(Infinity);
        const via = new Int32Array(n).fill(-2);
        const heap = [];
        const reach = (node, c, line) => {
            if (c >= cost[node])
                return;
            cost[node] = c;
            via[node] = line;
            heapPush(heap, [c, node]);
        };
        const lenA = lineLength(net, a.line), lenB = lineLength(net, b.line);
        reach(net.ends[a.line * 2], a.at, -1);
        reach(net.ends[a.line * 2 + 1], lenA - a.at, -1);
        const bStart = net.ends[b.line * 2], bEnd = net.ends[b.line * 2 + 1];
        let best = Infinity, bestNode = -1;
        while (heap.length) {
            const [c, u] = heapPop(heap);
            if (c > cost[u])
                continue; // stale entry
            if (c >= best)
                break;
            if (u === bStart && c + b.at < best)
                (best = c + b.at), (bestNode = u);
            if (u === bEnd && c + lenB - b.at < best)
                (best = c + lenB - b.at), (bestNode = u);
            for (const line of net.nodeLines[u]) {
                if (line === a.line || line === b.line)
                    continue;
                const v = net.ends[line * 2] === u ? net.ends[line * 2 + 1] : net.ends[line * 2];
                reach(v, c + lineLength(net, line), line);
            }
        }
        if (bestNode < 0)
            return null;
        // Walk back from b's line to a's, then lay the pieces out in order
        const steps = [];
        let u = bestNode;
        while (via[u] >= 0) {
            const line = via[u];
            steps.push([line, u]);
            u = net.ends[line * 2] === u ? net.ends[line * 2 + 1] : net.ends[line * 2];
        }
        const aStart = net.ends[a.line * 2] === u && (net.ends[a.line * 2 + 1] !== u || a.at <= lenA - a.at);
        pathAddSlice(path, net, a.line, a.at, aStart ? 0 : lenA);
        for (let i = steps.length - 1; i >= 0; i--) {
            const [line, v] = steps[i];
            const forward = net.ends[line * 2 + 1] === v;
            pathAddSlice(path, net, line, forward ? 0 : lineLength(net, line), forward ? lineLength(net, line) : 0);
        }
        const bFrom = bestNode === bStart ? 0 : lenB;
        pathAddSlice(path, net, b.line, bFrom, b.at);
        path.endDir = Math.sign(b.at - bFrom);
        return path;
    }
    /**
     * if we run out of data and can't get new data, we just keep going along the route for the time being
     */
    function coastPath(net, s, dir, dist, heading) {
        const path = { pts: [], dist: [] };
        pathPush(path, s.x, s.y);
        let line = s.line, at = s.at, d = dir, left = dist;
        for (let hops = 0; hops < 50 && left > 1e-6; hops++) {
            const end = d > 0 ? lineLength(net, line) : 0;
            const step = Math.min(left, Math.abs(end - at));
            pathAddSlice(path, net, line, at, at + d * step);
            left -= step;
            if (left <= 1e-6)
                break;
            const n = path.pts.length;
            let [hx, hy] = n >= 4 ? [path.pts[n - 2] - path.pts[n - 4], path.pts[n - 1] - path.pts[n - 3]] : heading;
            const hl = Math.hypot(hx, hy) || 1;
            (hx /= hl), (hy /= hl);
            const node = net.ends[line * 2 + (d > 0 ? 1 : 0)];
            let best = -1, bestDot = -0.5, bestDir = 1; // allow turns up to 120 degrees
            for (const l of net.nodeLines[node]) {
                if (l === line)
                    continue;
                const pts = net.lines[l];
                const fromStart = net.ends[l * 2] === node;
                const k = fromStart ? 0 : pts.length - 2;
                const k2 = fromStart ? 2 : pts.length - 4;
                const vx = pts[k2] - pts[k], vy = pts[k2 + 1] - pts[k + 1];
                const dot = (vx * hx + vy * hy) / (Math.hypot(vx, vy) || 1);
                if (dot > bestDot)
                    (best = l), (bestDot = dot), (bestDir = fromStart ? 1 : -1);
            }
            if (best < 0)
                break;
            line = best;
            d = bestDir;
            at = d > 0 ? 0 : lineLength(net, line);
        }
        return path;
    }
    function heapPush(h, item) {
        h.push(item);
        let i = h.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (h[p][0] <= h[i][0])
                break;
            [h[p], h[i]] = [h[i], h[p]];
            i = p;
        }
    }
    function heapPop(h) {
        const top = h[0];
        const last = h.pop();
        if (h.length) {
            h[0] = last;
            let i = 0;
            for (;;) {
                const l = i * 2 + 1, r = l + 1;
                let m = i;
                if (l < h.length && h[l][0] < h[m][0])
                    m = l;
                if (r < h.length && h[r][0] < h[m][0])
                    m = r;
                if (m === i)
                    break;
                [h[m], h[i]] = [h[i], h[m]];
                i = m;
            }
        }
        return top;
    }
    /** point on path at a given distance */
    function pointOnPath(p, along) {
        const d = p.dist;
        if (d.length < 2)
            return [p.pts[0], p.pts[1]];
        let k = 1;
        while (k < d.length - 1 && d[k] < along)
            k++;
        const t = d[k] > d[k - 1] ? Math.max(0, Math.min(1, (along - d[k - 1]) / (d[k] - d[k - 1]))) : 0;
        return [p.pts[k * 2 - 2] + (p.pts[k * 2] - p.pts[k * 2 - 2]) * t, p.pts[k * 2 - 1] + (p.pts[k * 2 + 1] - p.pts[k * 2 - 1]) * t];
    }
    class BusStopIndex {
        constructor(xy, routeStops = {}) {
            this.xy = xy;
            this.cells = new Map();
            this.served = new Map();
            for (let s = 0; s < xy.length / 2; s++) {
                const key = `${Math.floor(xy[s * 2] / BUS_STOP_CELL_KM)},${Math.floor(xy[s * 2 + 1] / BUS_STOP_CELL_KM)}`;
                let cell = this.cells.get(key);
                if (!cell)
                    this.cells.set(key, (cell = []));
                cell.push(s);
            }
            for (const [route, dirs] of Object.entries(routeStops)) {
                const decode = (enc) => {
                    let s = 0;
                    return new Set(enc.map((d) => (s += d)));
                };
                this.served.set(route, [decode(dirs[0]), decode(dirs[1])]);
            }
        }
        along(p, routeId) {
            const found = [];
            const seen = new Set();
            const n = p.dist.length;
            const r = BUS_STOP_NEAR_KM, c = BUS_STOP_CELL_KM;
            for (let k = 1; k < n; k++) {
                const ax = p.pts[k * 2 - 2], ay = p.pts[k * 2 - 1], bx = p.pts[k * 2], by = p.pts[k * 2 + 1];
                const len = p.dist[k] - p.dist[k - 1];
                if (len <= 0)
                    continue;
                for (let cx = Math.floor((Math.min(ax, bx) - r) / c); cx <= Math.floor((Math.max(ax, bx) + r) / c); cx++) {
                    for (let cy = Math.floor((Math.min(ay, by) - r) / c); cy <= Math.floor((Math.max(ay, by) + r) / c); cy++) {
                        for (const s of this.cells.get(`${cx},${cy}`) ?? []) {
                            if (seen.has(s))
                                continue;
                            const sx = this.xy[s * 2], sy = this.xy[s * 2 + 1];
                            const t = ((sx - ax) * (bx - ax) + (sy - ay) * (by - ay)) / (len * len);
                            if (t < 0 || t > 1 || Math.hypot(ax + (bx - ax) * t - sx, ay + (by - ay) * t - sy) > r)
                                continue;
                            seen.add(s);
                            // Right of the direction of travel: negative cross product (x east, y north)
                            found.push({ stop: s, at: p.dist[k - 1] + t * len, right: (bx - ax) * (sy - ay) - (by - ay) * (sx - ax) < 0 });
                        }
                    }
                }
            }
            let mine = found;
            const served = this.served.get(routeId);
            if (served) {
                const [a, b] = served.map((set) => found.filter((f) => set.has(f.stop)));
                const score = (list) => list.reduce((sum, f) => sum + (f.right ? 1 : -1), 0);
                mine = score(a) > score(b) || (score(a) === score(b) && a.length >= b.length) ? a : b;
            }
            const total = p.dist[n - 1];
            const out = [];
            for (const d of mine.map((f) => f.at).sort((x, y) => x - y)) {
                if (d < r || d > total - r || (out.length && d - out[out.length - 1] < BUS_STOP_MERGE_KM))
                    continue;
                out.push(d);
            }
            return out;
        }
    }
    SubwayMap.BusStopIndex = BusStopIndex;
    /**
     * given length of path and seconds, how far along bus is right now
     */
    function busAlong(len, secs, stops, k) {
        const spare = secs - len / SubwayMap.BUS_CRUISE_KMS;
        if (!stops.length || spare <= 0)
            return k * len; // no stops, or no time to stop: steady
        const dwell = Math.min(SubwayMap.BUS_STOP_SECONDS, spare / stops.length);
        const speed = len / (secs - dwell * stops.length);
        let t = k * secs;
        let at = 0;
        for (let j = 0; j <= stops.length; j++) {
            const end = j < stops.length ? stops[j] : len;
            const drive = (end - at) / speed;
            if (t < drive) {
                const x = t / drive;
                // Speeding up out of a stop (j > 0), slowing down into one (j < stops.length)
                const eased = j > 0 && j < stops.length ? SubwayMap.smoothstep(x) : j > 0 ? x * x : x * (2 - x);
                return at + (end - at) * eased;
            }
            t -= drive;
            if (j < stops.length) {
                if (t < dwell)
                    return end;
                t -= dwell;
            }
            at = end;
        }
        return len;
    }
    /** Bus stop positions, 2 floats each: [x, y] (world km). */
    function buildBusStops(data, projection) {
        const s = data.stops ?? [];
        const out = new Float32Array(s.length);
        let lat = 0, lon = 0;
        for (let k = 0; k < s.length; k += 2) {
            lat += s[k];
            lon += s[k + 1];
            out.set(SubwayMap.project(projection, lat / data.scale, lon / data.scale), k);
        }
        return out;
    }
    SubwayMap.buildBusStops = buildBusStops;
    /** Inserts a fix in time order; ignores one whose timestamp is already there. */
    function addFix(fixes, f) {
        let i = fixes.length;
        while (i > 0 && fixes[i - 1].t > f.t)
            i--;
        if (i > 0 && fixes[i - 1].t === f.t)
            return;
        fixes.splice(i, 0, f);
    }
    /**
     * smooth bus positions using fixes
     */
    class BusTracker {
        constructor() {
            this.buses = new Map();
            this.leaving = new Map();
            this.nets = new Map();
            this.stops = null;
            this.primed = false;
        }
        get size() {
            return this.buses.size;
        }
        /** Route networks to keep buses on (from buildBusNetworks). */
        setNetworks(nets) {
            this.nets = nets;
            for (const group of [this.buses, this.leaving])
                for (const b of group.values())
                    for (const f of b.fixes)
                        f.spot = f.leg = f.legFrom = f.coast = undefined;
        }
        /** Bus stops, for buses to stand at between fixes (see busAlong). */
        setStops(stops) {
            this.stops = stops;
            for (const group of [this.buses, this.leaving])
                for (const b of group.values())
                    for (const f of b.fixes)
                        f.leg = f.legFrom = undefined;
        }
        update(geo, buses, now) {
            const shown = now - SubwayMap.BUS_DELAY_SECONDS;
            const next = new Map();
            const fix = (t, lat, lon) => {
                const [x, y] = SubwayMap.project(geo.projection, lat, lon);
                return { t, at: t, x, y };
            };
            for (const b of buses) {
                let track = this.buses.get(b.id);
                if (!track && (track = this.leaving.get(b.id))) {
                    track.bornAt = SubwayMap.fadeBack(track.goneAt, now);
                    track.goneAt = undefined;
                    this.leaving.delete(b.id);
                }
                const bornAt = track ? track.bornAt : this.primed ? now : undefined;
                const lastBefore = track?.fixes[track.fixes.length - 1];
                // changed bus starts a new track (its old fixes are on another route)
                const changed = !!track && track.routeId !== b.routeId;
                const drawn = track && (changed || shown > lastBefore.at) ? this.position(track, now) : null;
                if (!track || changed)
                    track = { routeId: b.routeId, fixes: [], bornAt };
                if (b.prev)
                    addFix(track.fixes, fix(b.prev.timestamp, b.prev.lat, b.prev.lon));
                addFix(track.fixes, fix(b.timestamp, b.lat, b.lon));
                const f = track.fixes;
                if (drawn && (changed || f[f.length - 1] !== lastBefore)) {
                    let ahead = f.filter((x) => x.t > shown);
                    if (!ahead.length)
                        ahead = [f[f.length - 1]];
                    track.fixes = [{ t: shown, at: shown, x: drawn[0], y: drawn[1] }, ...ahead];
                    for (let i = 1; i < track.fixes.length; i++) {
                        const a = track.fixes[i - 1], c = track.fixes[i];
                        const minLeg = Math.max(SubwayMap.BUS_MIN_LEG_SECONDS, Math.hypot(c.x - a.x, c.y - a.y) / SubwayMap.BUS_CATCHUP_KMS);
                        c.at = Math.max(c.t, a.at + minLeg);
                    }
                }
                else {
                    for (let i = 1; i < f.length; i++)
                        f[i].at = Math.max(f[i].at, f[i - 1].at + 1); // keep display times in order
                }
                while (track.fixes.length > 2 && track.fixes[1].at <= shown)
                    track.fixes.shift();
                next.set(b.id, track);
            }
            for (const [id, track] of this.buses)
                if (!next.has(id))
                    this.leaving.set(id, { ...track, goneAt: now });
            for (const [id, track] of this.leaving)
                if (SubwayMap.fadeOut(track.goneAt, now) <= 0)
                    this.leaving.delete(id);
            this.buses = next;
            if (buses.length)
                this.primed = true;
        }
        /** Where a fix is drawn: on the route if it snaps, else its raw GPS position. */
        placed(b, f) {
            if (f.spot === undefined) {
                const net = this.nets.get(b.routeId);
                f.spot = net ? snapToRoute(net, f.x, f.y) : null;
            }
            return f.spot ? [f.spot.x, f.spot.y] : [f.x, f.y];
        }
        /** The path a bus takes from fix `a` to fix `b`: along its route if possible, else straight. */
        leg(b, from, to) {
            if (to.leg && to.legFrom === from)
                return to.leg;
            const [ax, ay] = this.placed(b, from);
            const [bx, by] = this.placed(b, to);
            const net = this.nets.get(b.routeId);
            let path = net && from.spot && to.spot ? routePath(net, from.spot, to.spot) : null;
            const straight = Math.hypot(bx - ax, by - ay);
            const pathLen = path ? path.dist[path.dist.length - 1] : 0;
            if (!path || pathLen > straight * SubwayMap.BUS_DETOUR_RATIO + SubwayMap.BUS_DETOUR_KM) {
                path = { pts: [], dist: [] };
                pathPush(path, ax, ay);
                pathPush(path, bx, by);
            }
            to.leg = path;
            to.legStops = this.stops ? this.stops.along(path, b.routeId) : [];
            to.legFrom = from;
            return path;
        }
        /** where a bus is drawn now */
        position(b, now) {
            const f = b.fixes;
            const t = now - SubwayMap.BUS_DELAY_SECONDS;
            if (t <= f[0].at)
                return this.placed(b, f[0]); // not yet at its first known fix
            for (let i = 1; i < f.length; i++) {
                if (t < f[i].at) {
                    const path = this.leg(b, f[i - 1], f[i]);
                    const k = (t - f[i - 1].at) / (f[i].at - f[i - 1].at);
                    return pointOnPath(path, busAlong(path.dist[path.dist.length - 1], f[i].at - f[i - 1].at, f[i].legStops ?? [], k));
                }
            }
            return this.coast(b, t); // data running late
        }
        /** predict future bus positions if lacking bus data */
        coast(b, t) {
            const f = b.fixes;
            const last = f[f.length - 1];
            if (f.length < 2)
                return this.placed(b, last);
            const prev = f[f.length - 2];
            if (last.coast === undefined || (last.coast && last.coast.from !== prev)) {
                last.coast = null;
                const leg = this.leg(b, prev, last);
                const n = leg.pts.length;
                const speed = leg.dist[leg.dist.length - 1] / (last.at - prev.at);
                const net = this.nets.get(b.routeId);
                // Only along a known route, in a known direction, at a plausible speed (0.5 m/s to 126 km/h)
                if (net && last.spot && leg.endDir && n >= 4 && speed > 0.0005 && speed < 0.035) {
                    const heading = [leg.pts[n - 2] - leg.pts[n - 4], leg.pts[n - 1] - leg.pts[n - 3]];
                    last.coast = { path: coastPath(net, last.spot, leg.endDir, speed * SubwayMap.BUS_COAST_SECONDS, heading), speed, from: prev };
                }
            }
            if (!last.coast)
                return this.placed(b, last);
            const { path, speed } = last.coast;
            return pointOnPath(path, Math.min(speed * (t - last.at), path.dist[path.dist.length - 1]));
        }
        fill(buf, colors, now) {
            buf.ensure(this.buses.size + this.leaving.size);
            buf.tripIds.length = 0;
            let n = 0;
            for (const group of [this.buses, this.leaving]) {
                for (const [id, b] of group) {
                    const alpha = b.goneAt === undefined ? SubwayMap.fadeIn(b.bornAt, now) : SubwayMap.fadeOut(b.goneAt, now);
                    if (alpha <= 0)
                        continue;
                    const [x, y] = this.position(b, now);
                    const color = colors.get(b.routeId) ?? SubwayMap.UNKNOWN_COLOR;
                    buf.positions[n * 2] = x;
                    buf.positions[n * 2 + 1] = y;
                    buf.colors.set(color, n * 4);
                    buf.colors[n * 4 + 3] = Math.round(color[3] * alpha);
                    buf.tripIds.push(id);
                    n++;
                }
            }
            buf.count = n;
        }
    }
    SubwayMap.BusTracker = BusTracker;
})(SubwayMap || (SubwayMap = {}));
