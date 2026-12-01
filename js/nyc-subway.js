"use strict";
/**
 * gets subway data
 */
var NycSubway;
(function (NycSubway) {
    const BASE = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs";
    NycSubway.FEEDS = {
        "": "1 2 3 4 5 6 7 S",
        "-ace": "A C E H(Rockaway shuttle)",
        "-bdfm": "B D F M FS(Franklin shuttle)",
        "-g": "G",
        "-jz": "J Z",
        "-nqrw": "N Q R W",
        "-l": "L",
        "-si": "SIR (Staten Island Railway)",
    };
    NycSubway.KEEP_FEED_SECONDS = 15 * 60;
    // ---------------------------------------------------------------------------
    // Minimal protobuf reader
    // ---------------------------------------------------------------------------
    const utf8 = new TextDecoder();
    class Reader {
        constructor(buf, start = 0, end = buf.length) {
            this.buf = buf;
            this.end = end;
            this.pos = start;
        }
        more() {
            return this.pos < this.end;
        }
        varint() {
            let result = 0, mul = 1, b;
            do {
                if (this.pos >= this.end)
                    throw new Error("truncated varint");
                b = this.buf[this.pos++];
                result += (b & 0x7f) * mul;
                mul *= 128;
            } while (b & 0x80);
            return result;
        }
        key() {
            const k = this.varint();
            return [Math.floor(k / 8), k & 7];
        }
        bytes() {
            const len = this.varint();
            const start = this.pos;
            this.pos += len;
            if (this.pos > this.end)
                throw new Error("truncated field");
            return [start, this.pos];
        }
        string() {
            const [s, e] = this.bytes();
            return utf8.decode(this.buf.subarray(s, e));
        }
        sub() {
            const [s, e] = this.bytes();
            return new Reader(this.buf, s, e);
        }
        skip(wireType) {
            switch (wireType) {
                case 0:
                    this.varint();
                    break;
                case 1:
                    this.pos += 8;
                    break;
                case 2:
                    this.bytes();
                    break;
                case 5:
                    this.pos += 4;
                    break;
                default: throw new Error(`unsupported wire type ${wireType}`);
            }
        }
    }
    function readTrip(r) {
        const t = { tripId: "", routeId: "" };
        while (r.more()) {
            const [f, w] = r.key();
            if (f === 1 && w === 2)
                t.tripId = r.string();
            else if (f === 5 && w === 2)
                t.routeId = r.string();
            else
                r.skip(w);
        }
        return t;
    }
    function readEventTime(r) {
        let time = 0;
        while (r.more()) {
            const [f, w] = r.key();
            if (f === 2 && w === 0)
                time = r.varint();
            else
                r.skip(w);
        }
        return time;
    }
    function readStopTimeUpdate(r) {
        let stopId = "", arrival = 0, departure = 0;
        while (r.more()) {
            const [f, w] = r.key();
            if (f === 2 && w === 2)
                arrival = readEventTime(r.sub());
            else if (f === 3 && w === 2)
                departure = readEventTime(r.sub());
            else if (f === 4 && w === 2)
                stopId = r.string();
            else
                r.skip(w);
        }
        if (!stopId || !(arrival || departure))
            return null;
        return [stopId, arrival || departure, departure || arrival];
    }
    function readTripUpdate(r) {
        let trip = { tripId: "", routeId: "" };
        const stops = [];
        while (r.more()) {
            const [f, w] = r.key();
            if (f === 1 && w === 2)
                trip = readTrip(r.sub());
            else if (f === 2 && w === 2) {
                const s = readStopTimeUpdate(r.sub());
                if (s)
                    stops.push(s);
            }
            else
                r.skip(w);
        }
        return { trip, stops };
    }
    const STATUS = ["INCOMING_AT", "STOPPED_AT", "IN_TRANSIT_TO"];
    function readVehicle(r) {
        let trip = { tripId: "", routeId: "" };
        const status = { stopId: "", status: "IN_TRANSIT_TO", timestamp: 0 };
        while (r.more()) {
            const [f, w] = r.key();
            if (f === 1 && w === 2)
                trip = readTrip(r.sub());
            else if (f === 4 && w === 0)
                status.status = STATUS[r.varint()] ?? "IN_TRANSIT_TO";
            else if (f === 5 && w === 0)
                status.timestamp = r.varint();
            else if (f === 7 && w === 2)
                status.stopId = r.string();
            else
                r.skip(w);
        }
        return { trip, status };
    }
    function decodeFeed(buf, feed = "") {
        const byTrip = new Map();
        const get = (trip) => {
            let t = byTrip.get(trip.tripId);
            if (!t) {
                t = { tripId: trip.tripId, routeId: trip.routeId, feed, direction: "", stops: [] };
                byTrip.set(trip.tripId, t);
            }
            if (!t.routeId)
                t.routeId = trip.routeId;
            return t;
        };
        const msg = new Reader(buf);
        while (msg.more()) {
            const [f, w] = msg.key();
            if (f !== 2 || w !== 2) {
                msg.skip(w);
                continue;
            }
            const e = msg.sub();
            while (e.more()) {
                const [ef, ew] = e.key();
                if (ef === 3 && ew === 2) {
                    const { trip, stops } = readTripUpdate(e.sub());
                    if (trip.tripId)
                        get(trip).stops = stops;
                }
                else if (ef === 4 && ew === 2) {
                    const { trip, status } = readVehicle(e.sub());
                    if (trip.tripId)
                        get(trip).status = status;
                }
                else
                    e.skip(ew);
            }
        }
        const trains = [];
        for (const t of byTrip.values()) {
            const dirStop = t.stops[0]?.[0] ?? t.status?.stopId ?? "";
            const last = dirStop.slice(-1);
            t.direction = last === "N" || last === "S" ? last : "";
            if (t.stops.length)
                trains.push(t);
        }
        return trains;
    }
    NycSubway.decodeFeed = decodeFeed;
    async function fetchFeed(suffix, signal) {
        const res = await fetch(BASE + suffix, { signal, cache: "no-store" });
        if (!res.ok)
            throw new Error(`HTTP ${res.status}`);
        return decodeFeed(new Uint8Array(await res.arrayBuffer()), suffix);
    }
    async function fetchLive(signal) {
        const suffixes = Object.keys(NycSubway.FEEDS);
        const results = await Promise.allSettled(suffixes.map((s) => fetchFeed(s, signal)));
        const snap = { fetchedAt: Math.round(Date.now() / 1000), trains: [], errors: [], keptFeeds: [], sampledFeeds: [] };
        results.forEach((r, i) => {
            if (r.status === "fulfilled")
                snap.trains.push(...r.value);
            else
                snap.errors.push({ feed: suffixes[i], message: String(r.reason?.message ?? r.reason) });
        });
        return snap;
    }
    NycSubway.fetchLive = fetchLive;
    async function fetchSnapshot(signal, lastGood = new Map()) {
        const snap = await fetchLive(signal);
        const failed = new Set(snap.errors.map((e) => e.feed));
        for (const feed of Object.keys(NycSubway.FEEDS)) {
            if (!failed.has(feed)) {
                lastGood.set(feed, { trains: snap.trains.filter((t) => t.feed === feed), fetchedAt: snap.fetchedAt });
                continue;
            }
            const kept = lastGood.get(feed);
            if (kept && snap.fetchedAt - kept.fetchedAt <= NycSubway.KEEP_FEED_SECONDS) {
                snap.trains.push(...kept.trains);
                snap.keptFeeds.push(feed);
                failed.delete(feed);
            }
        }
        if (!failed.size)
            return snap;
        try {
            snap.trains.push(...sampleTrains(await loadSample(), snap.fetchedAt, failed));
            snap.sampledFeeds = [...failed];
        }
        catch (err) {
            console.warn("NycSubway: sample unavailable too:", err);
        }
        return snap;
    }
    NycSubway.fetchSnapshot = fetchSnapshot;
    let sampleData = null;
    function loadSample(url = "/assets/data/nyc-subway-sample.json") {
        sampleData ?? (sampleData = fetch(url).then((r) => {
            if (!r.ok)
                throw new Error(`sample HTTP ${r.status}`);
            return r.json();
        }));
        sampleData.catch(() => (sampleData = null)); // allow a retry next round
        return sampleData;
    }
    NycSubway.loadSample = loadSample;
    function sampleTrains(sample, nowSec, feeds) {
        const span = sample.recordedTo - sample.recordedFrom;
        const t = sample.recordedFrom + (span > 0 ? (((nowSec - sample.recordedFrom) % span) + span) % span : 0);
        const shift = nowSec - t;
        const loop = span > 0 ? Math.round(shift / span) : 0;
        const trains = [];
        for (const [tripId, routeId, feed, direction, firstSeen, stops] of sample.trips) {
            if (feeds && !feeds.has(feed))
                continue;
            if (firstSeen > t)
                continue;
            const upcoming = stops.filter((s) => (s[2] ?? s[1]) >= t);
            if (!upcoming.length)
                continue;
            trains.push({
                tripId: `${tripId}~${loop}`,
                routeId,
                feed,
                direction,
                stops: upcoming.map((s) => [s[0], s[1] + shift, (s[2] ?? s[1]) + shift]),
                status: { stopId: upcoming[0][0], status: "IN_TRANSIT_TO", timestamp: nowSec },
            });
        }
        return trains;
    }
    NycSubway.sampleTrains = sampleTrains;
    async function sampleSnapshot(nowSec) {
        const trains = sampleTrains(await loadSample(), nowSec);
        return { fetchedAt: Math.round(nowSec), trains, errors: [], keptFeeds: [], sampledFeeds: [...new Set(trains.map((t) => t.feed))] };
    }
    NycSubway.sampleSnapshot = sampleSnapshot;
    let staticData = null;
    function loadStatic(url = "/assets/data/nyc-subway-static.json") {
        staticData ?? (staticData = fetch(url).then((r) => {
            if (!r.ok)
                throw new Error(`static data HTTP ${r.status}`);
            return r.json();
        }));
        return staticData;
    }
    NycSubway.loadStatic = loadStatic;
    function poll(onUpdate, intervalMs = 60000) {
        const lastGood = new Map();
        return pollEvery((signal) => fetchSnapshot(signal, lastGood), onUpdate, intervalMs, "NycSubway");
    }
    NycSubway.poll = poll;
    function pollEvery(load, onUpdate, intervalMs, label = "poll") {
        let timer;
        let controller;
        let stopped = false;
        let inFlight = false;
        const tick = async () => {
            inFlight = true;
            controller = new AbortController();
            try {
                onUpdate(await load(controller.signal));
            }
            catch (err) {
                if (!stopped)
                    console.warn(`${label}:`, err);
            }
            inFlight = false;
            if (!stopped && !document.hidden)
                timer = window.setTimeout(tick, intervalMs);
        };
        const onVisibility = () => {
            if (stopped || document.hidden || inFlight)
                return;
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
    NycSubway.pollEvery = pollEvery;
})(NycSubway || (NycSubway = {}));
