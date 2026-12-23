"use strict";
var GpuTimer;
(function (GpuTimer) {
    const SAMPLES = 60;
    const REFRESH_MS = 250;
    const READBACKS = 4;
    const MAX_GL_QUERIES = 8;
    const USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, QUERY_RESOLVE: 512 };
    class Readout {
        constructor(panel, label = "Light pass") {
            this.label = label;
            this.line = document.createElement("div");
            this.samples = [];
            this.source = "";
            this.shown = 0;
            this.line.style.cssText = "margin: 0 0 6px; font-size: 13px; font-variant-numeric: tabular-nums;";
            panel?.append(this.line);
        }
        add(ms, source, gpu) {
            if (source !== this.source) {
                this.source = source;
                this.samples.length = 0;
                this.shown = 0;
            }
            this.samples.push(ms);
            if (this.samples.length > SAMPLES)
                this.samples.shift();
            const now = performance.now();
            if (now - this.shown < REFRESH_MS)
                return;
            this.shown = now;
            const mean = this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
            this.line.textContent = `${this.label}: ${mean.toFixed(2)} ms ${gpu ? "(GPU)" : "(frame)"}`;
        }
        note(text) {
            this.line.textContent = `${this.label}: ${text}`;
        }
        destroy() {
            this.line.remove();
        }
    }
    GpuTimer.Readout = Readout;
    function readoutFor(target, label) {
        if (target instanceof Readout)
            return { readout: target, owned: false };
        return { readout: new Readout(target, label), owned: true };
    }
    function features(adapter) {
        return adapter.features.has("timestamp-query") ? ["timestamp-query"] : [];
    }
    GpuTimer.features = features;
    function create(device, target, label) {
        const { readout, owned } = readoutFor(target, label);
        const gpu = device.features.has("timestamp-query");
        const add = (ms) => readout.add(ms, gpu ? "webgpu" : "webgpu-frame", gpu);
        if (!gpu) {
            return {
                timestampWrites: undefined,
                resolve() { },
                submitted() {
                    const t0 = performance.now();
                    device.queue.onSubmittedWorkDone().then(() => add(performance.now() - t0));
                },
                destroy() {
                    if (owned)
                        readout.destroy();
                },
            };
        }
        const querySet = device.createQuerySet({ type: "timestamp", count: 2 });
        const resolved = device.createBuffer({ size: 16, usage: USAGE.QUERY_RESOLVE | USAGE.COPY_SRC });
        const free = Array.from({ length: READBACKS }, () => device.createBuffer({ size: 16, usage: USAGE.MAP_READ | USAGE.COPY_DST }));
        let copied = null;
        return {
            timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
            resolve(encoder) {
                encoder.resolveQuerySet(querySet, 0, 2, resolved, 0);
                copied = free.pop() ?? null;
                if (copied)
                    encoder.copyBufferToBuffer(resolved, 0, copied, 0, 16);
            },
            submitted() {
                const buffer = copied;
                copied = null;
                if (!buffer)
                    return;
                buffer.mapAsync(1).then(() => {
                    const [begin, end] = new BigInt64Array(buffer.getMappedRange());
                    buffer.unmap();
                    free.push(buffer);
                    if (end > begin)
                        add(Number(end - begin) / 1e6);
                }, () => { });
            },
            destroy() {
                if (owned)
                    readout.destroy();
                querySet.destroy();
                resolved.destroy();
                for (const b of free)
                    b.destroy();
            },
        };
    }
    GpuTimer.create = create;
    function createGL(gl, target, label) {
        const { readout, owned } = readoutFor(target, label);
        const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
        if (!ext) {
            readout.note("no GPU timer in this browser");
            return { begin() { }, end() { }, destroy() { if (owned)
                    readout.destroy(); } };
        }
        const pending = [];
        const free = [];
        let active = null;
        function poll() {
            while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
                const query = pending.shift();
                const ns = gl.getQueryParameter(query, gl.QUERY_RESULT);
                free.push(query);
                if (!gl.getParameter(ext.GPU_DISJOINT_EXT))
                    readout.add(ns / 1e6, "webgl", true);
            }
        }
        return {
            begin() {
                poll();
                if (active || pending.length >= MAX_GL_QUERIES)
                    return;
                active = free.pop() ?? gl.createQuery();
                if (active)
                    gl.beginQuery(ext.TIME_ELAPSED_EXT, active);
            },
            end() {
                if (!active)
                    return;
                gl.endQuery(ext.TIME_ELAPSED_EXT);
                pending.push(active);
                active = null;
            },
            destroy() {
                if (owned)
                    readout.destroy();
                for (const q of [...pending, ...free])
                    gl.deleteQuery(q);
            },
        };
    }
    GpuTimer.createGL = createGL;
})(GpuTimer || (GpuTimer = {}));
