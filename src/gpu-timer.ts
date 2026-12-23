namespace GpuTimer {
  const SAMPLES = 60;
  const REFRESH_MS = 250;
  const READBACKS = 4;
  const MAX_GL_QUERIES = 8;
  const USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, QUERY_RESOLVE: 512 };

  export class Readout {
    private readonly line = document.createElement("div");
    private readonly samples: number[] = [];
    private source = "";
    private shown = 0;

    constructor(panel: HTMLElement | null | undefined, private readonly label = "Light pass") {
      this.line.style.cssText = "margin: 0 0 6px; font-size: 13px; font-variant-numeric: tabular-nums;";
      panel?.append(this.line);
    }

    add(ms: number, source: string, gpu: boolean) {
      if (source !== this.source) {
        this.source = source;
        this.samples.length = 0;
        this.shown = 0;
      }
      this.samples.push(ms);
      if (this.samples.length > SAMPLES) this.samples.shift();
      const now = performance.now();
      if (now - this.shown < REFRESH_MS) return;
      this.shown = now;
      const mean = this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
      this.line.textContent = `${this.label}: ${mean.toFixed(2)} ms ${gpu ? "(GPU)" : "(frame)"}`;
    }

    note(text: string) {
      this.line.textContent = `${this.label}: ${text}`;
    }

    destroy() {
      this.line.remove();
    }
  }

  function readoutFor(target: HTMLElement | Readout | null | undefined, label: string | undefined) {
    if (target instanceof Readout) return { readout: target, owned: false };
    return { readout: new Readout(target, label), owned: true };
  }

  export function features(adapter: GPUAdapter): GPUFeatureName[] {
    return adapter.features.has("timestamp-query") ? ["timestamp-query"] : [];
  }

  export interface Timer {
    readonly timestampWrites: GPUComputePassTimestampWrites | undefined;
    resolve(encoder: GPUCommandEncoder): void;
    submitted(): void;
    destroy(): void;
  }

  export function create(device: GPUDevice, target: HTMLElement | Readout | null | undefined, label?: string): Timer {
    const { readout, owned } = readoutFor(target, label);
    const gpu = device.features.has("timestamp-query");
    const add = (ms: number) => readout.add(ms, gpu ? "webgpu" : "webgpu-frame", gpu);

    if (!gpu) {
      return {
        timestampWrites: undefined,
        resolve() {},
        submitted() {
          const t0 = performance.now();
          device.queue.onSubmittedWorkDone().then(() => add(performance.now() - t0));
        },
        destroy() {
          if (owned) readout.destroy();
        },
      };
    }

    const querySet = device.createQuerySet({ type: "timestamp", count: 2 });
    const resolved = device.createBuffer({ size: 16, usage: USAGE.QUERY_RESOLVE | USAGE.COPY_SRC });
    const free: GPUBuffer[] = Array.from({ length: READBACKS }, () => device.createBuffer({ size: 16, usage: USAGE.MAP_READ | USAGE.COPY_DST }));
    let copied: GPUBuffer | null = null;

    return {
      timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
      resolve(encoder) {
        encoder.resolveQuerySet(querySet, 0, 2, resolved, 0);
        copied = free.pop() ?? null;
        if (copied) encoder.copyBufferToBuffer(resolved, 0, copied, 0, 16);
      },
      submitted() {
        const buffer = copied;
        copied = null;
        if (!buffer) return;
        buffer.mapAsync(1).then(() => {
          const [begin, end] = new BigInt64Array(buffer.getMappedRange());
          buffer.unmap();
          free.push(buffer);
          if (end > begin) add(Number(end - begin) / 1e6);
        }, () => {});
      },
      destroy() {
        if (owned) readout.destroy();
        querySet.destroy();
        resolved.destroy();
        for (const b of free) b.destroy();
      },
    };
  }

  export interface GLTimer {
    begin(): void;
    end(): void;
    destroy(): void;
  }

  export function createGL(gl: WebGL2RenderingContext, target: HTMLElement | Readout | null | undefined, label?: string): GLTimer {
    const { readout, owned } = readoutFor(target, label);
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    if (!ext) {
      readout.note("no GPU timer in this browser");
      return { begin() {}, end() {}, destroy() { if (owned) readout.destroy(); } };
    }

    const pending: WebGLQuery[] = [];
    const free: WebGLQuery[] = [];
    let active: WebGLQuery | null = null;

    function poll() {
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const query = pending.shift()!;
        const ns: number = gl.getQueryParameter(query, gl.QUERY_RESULT);
        free.push(query);
        if (!gl.getParameter(ext!.GPU_DISJOINT_EXT)) readout.add(ns / 1e6, "webgl", true);
      }
    }

    return {
      begin() {
        poll();
        if (active || pending.length >= MAX_GL_QUERIES) return;
        active = free.pop() ?? gl.createQuery();
        if (active) gl.beginQuery(ext.TIME_ELAPSED_EXT, active);
      },
      end() {
        if (!active) return;
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        pending.push(active);
        active = null;
      },
      destroy() {
        if (owned) readout.destroy();
        for (const q of [...pending, ...free]) gl.deleteQuery(q);
      },
    };
  }
}
