"use strict";
var ReciprocalHRC;
(function (ReciprocalHRC) {
    const MAX_LIGHT_SIZE = 1000;
    const WORKGROUP = 256;
    const MAX_GROUPS = 65535;
    const MAX_STROKES = 256;
    const PARAM_STRIDE = 256;
    const PARAM_INTS = 16;
    const MEDIUM_LENGTH = [0.95509, 1.3693];
    const USAGE = { COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
    const COMMON = /* wgsl */ `
struct Params {
  length: i32, blocks: i32, cols: i32, rows: i32,
  axis: i32, mirrored: i32, hasParent: i32, count: i32,
  width: i32, height: i32, parentBlocks: i32, lowerBlocks: i32,
  frustum: i32, pad0: i32, pad1: i32, pad2: i32,
};
@group(0) @binding(0) var<uniform> params: Params;

struct Ray { t: f32, r: vec3f };
const NOTHING = Ray(1.0, vec3f(0.0));
const HALF_PI = 1.5707963;
const LN2 = 0.6931472;

fn threadIndex(id: vec3u, groups: vec3u) -> i32 {
  return i32(id.x + id.y * groups.x * ${WORKGROUP}u);
}

fn inRows(y: i32) -> bool { return y >= 0 && y < params.rows; }

fn touches(start: i32, rise: i32) -> bool {
  return max(start, start + rise) >= 0 && min(start, start + rise) < params.rows;
}

fn raySlot(block: i32, length: i32, rise: i32, start: i32) -> i32 {
  return ((block >> 1) * (2 * length + 1) + rise + length) * (params.rows + 2 * length) + start + length;
}

fn join(first: Ray, next: Ray) -> Ray {
  return Ray(first.t * next.t, next.r + next.t * first.r);
}

fn unpackRay(w: vec2u) -> Ray {
  let a = unpack2x16float(w.x);
  let b = unpack2x16float(w.y);
  return Ray(b.y, vec3f(a, b.x));
}

fn packRay(ray: Ray) -> vec2u {
  return vec2u(pack2x16float(ray.r.rg), pack2x16float(vec2f(ray.r.b, ray.t)));
}

fn coneWeight(length: i32, rise: i32) -> f32 {
  if (length == 1) { return select(0.5 * LN2, HALF_PI - LN2, rise == 0); }
  let l = f32(length);
  return atan(min(1.0, (f32(rise) + 0.5) / l)) - atan(max(-1.0, (f32(rise) - 0.5) / l));
}

fn pack9e5(c: vec3f) -> u32 {
  let v = clamp(c, vec3f(0.0), vec3f(65408.0));
  let m = max(v.r, max(v.g, v.b));
  if (m <= 1e-30) { return 0u; }
  var e = clamp(i32(floor(log2(m))) + 1, -15, 16);
  var scale = exp2(f32(9 - e));
  if (floor(m * scale + 0.5) >= 512.0) {
    e += 1;
    scale *= 0.5;
  }
  let q = min(vec3u(floor(v * scale + 0.5)), vec3u(511u));
  return q.x | (q.y << 9u) | (q.z << 18u) | (u32(e + 15) << 27u);
}

fn unpack9e5(p: u32) -> vec3f {
  let q = vec3f(f32(p & 511u), f32((p >> 9u) & 511u), f32((p >> 18u) & 511u));
  return q * exp2(f32(i32(p >> 27u) - 24));
}
`;
    const SCENE_READ = /* wgsl */ `
@group(0) @binding(1) var<storage, read> scene: array<vec2u>;

fn halfPixel(column: i32, row: i32, rise: i32) -> Ray {
  if (column >= params.cols) { return NOTHING; }
  let c = select(column, params.cols - 1 - column, params.mirrored == 1);
  let k = select(0, 1, rise != 0);
  return unpackRay(scene[(k * 2 + params.axis) * params.width * params.height + c * params.rows + row]);
}

fn halfPixelAt(column: i32, row: i32, rise: i32) -> Ray {
  if (!inRows(row)) { return NOTHING; }
  return halfPixel(column, row, rise);
}

fn unitRay(column: i32, rise: i32, start: i32) -> Ray {
  return join(halfPixelAt(column, start, rise), halfPixelAt(column, start + rise, rise));
}
`;
    const MERGE_FN = /* wgsl */ `
@group(0) @binding(6) var<storage, read> parents: array<vec2u>;

struct Light { c: vec3f, m: f32 };
const DARK = Light(vec3f(0.0), 0.0);

fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

fn packLight(l: Light) -> vec2u { return vec2u(pack9e5(l.c), bitcast<u32>(l.m)); }

fn parentAt(block: i32, rise: i32, start: i32) -> Light {
  let p = 2 * params.length;
  if (params.hasParent == 0 || block < 1 || block >= params.parentBlocks || !inRows(start) || abs(rise) > p) {
    return DARK;
  }
  let w = parents[(block * (2 * p + 1) + rise + p) * params.rows + start];
  return Light(unpack9e5(w.x), bitcast<f32>(w.y));
}

fn mergedLight(block: i32, rise: i32, row: i32) -> Light {
  if (block < 1) { return DARK; }
  let p = 2 * params.length;
  let second = (block & 1) == 1;
  var light = DARK;
  for (var side = -1; side <= 1; side++) {
    let parentRise = 2 * rise + side;
    if (abs(parentRise) > p) { continue; }
    let weight = select(0.5, 1.0, side == 0);
    if (second) {
      let beforeRise = parentRise - rise;
      let start = row - beforeRise;
      let before = beforeRay(block - 1, beforeRise, start);
      let parent = parentAt(block >> 1, parentRise, start);
      let cone = coneWeight(p, parentRise);
      light.c += weight * (before.t * parent.c + cone * before.r);
      light.m += weight * (before.t * parent.m + cone * luminance(before.r) * f32(parentRise) / f32(p));
    } else {
      let parent = parentAt(block >> 1, parentRise, row);
      light.c += weight * parent.c;
      light.m += weight * parent.m;
    }
  }
  return light;
}
`;
    const SCENE_FS = COMMON + /* wgsl */ `
@group(0) @binding(9) var<storage, read> paint: array<vec4f>;
@group(0) @binding(10) var<storage, read_write> sceneOut: array<vec2u>;

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = threadIndex(id, groups);
  if (i >= params.count) { return; }
  let x = i % params.width;
  let y = i / params.width;
  let v = paint[i];
  let plane = params.width * params.height;
  for (var k = 0; k < 2; k++) {
    let w = select(${MEDIUM_LENGTH[0]}, ${MEDIUM_LENGTH[1]}, k == 1);
    let t = select(pow(max(1.0 - v.a, 1e-6), 0.5 * w), 0.0, v.a >= 0.999);
    let packed = packRay(Ray(t, v.rgb * (1.0 - t)));
    sceneOut[(k * 2) * plane + x * params.height + y] = packed;
    sceneOut[(k * 2 + 1) * plane + y * params.width + x] = packed;
  }
}`;
    const EXTEND_FS = COMMON + SCENE_READ + /* wgsl */ `
@group(0) @binding(2) var<storage, read> evenIn: array<vec2u>;
@group(0) @binding(3) var<storage, read> oddIn: array<vec2u>;
@group(0) @binding(4) var<storage, read_write> evenOut: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> oddOut: array<vec2u>;

fn lowerRay(block: i32, rise: i32, start: i32) -> Ray {
  let half = params.length / 2;
  if (half == 1) { return unitRay(block, rise, start); }
  if (!touches(start, rise) || block >= params.lowerBlocks) { return NOTHING; }
  let slot = raySlot(block, half, rise, start);
  if ((block & 1) == 0) { return unpackRay(evenIn[slot]); }
  return unpackRay(oddIn[slot]);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = threadIndex(id, groups);
  if (i >= params.count) { return; }
  let length = params.length;
  let rises = 2 * length + 1;
  let padded = params.rows + 2 * length;
  let start = i % padded - length;
  let rest = i / padded;
  let index = rest % rises;
  let block = rest / rises;
  let rise = index - length;
  var ray: Ray;
  if ((rise & 1) == 0) {
    let h = rise / 2;
    ray = join(lowerRay(2 * block, h, start), lowerRay(2 * block + 1, h, start + h));
  } else {
    let lo = (rise - 1) / 2;
    let hi = lo + 1;
    let a = join(lowerRay(2 * block, lo, start), lowerRay(2 * block + 1, hi, start + lo));
    let b = join(lowerRay(2 * block, hi, start), lowerRay(2 * block + 1, lo, start + hi));
    ray = Ray(0.5 * (a.t + b.t), 0.5 * (a.r + b.r));
  }
  let slot = raySlot(block, length, rise, start);
  if ((block & 1) == 0) {
    evenOut[slot] = packRay(ray);
  } else {
    oddOut[slot] = packRay(ray);
  }
}`;
    const MERGE_FS = COMMON + MERGE_FN + /* wgsl */ `
@group(0) @binding(2) var<storage, read> rays: array<vec2u>;
@group(0) @binding(7) var<storage, read_write> merged: array<vec2u>;

fn beforeRay(block: i32, rise: i32, start: i32) -> Ray {
  if (!touches(start, rise)) { return NOTHING; }
  return unpackRay(rays[raySlot(block, params.length, rise, start)]);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = threadIndex(id, groups);
  if (i >= params.count) { return; }
  let length = params.length;
  let rises = 2 * length + 1;
  let row = i % params.rows;
  let rest = i / params.rows;
  let index = rest % rises;
  let block = 1 + rest / rises;
  merged[(block * rises + index) * params.rows + row] = packLight(mergedLight(block, index - length, row));
}`;
    const PIXELS_FS = COMMON + SCENE_READ + MERGE_FN + /* wgsl */ `
@group(0) @binding(8) var<storage, read_write> fluence: array<vec4f>;

fn beforeRay(block: i32, rise: i32, start: i32) -> Ray {
  return unitRay(block, rise, start);
}

fn slab(t: f32) -> vec2f {
  let a = select(-log(max(t, 1e-30)), 0.0, t >= 1.0);
  if (a < 1e-3) { return vec2f(0.5 * a - a * a / 6.0, 0.5 + a / 12.0); }
  let lost = 1.0 - (1.0 - t) / a;
  return vec2f(lost, lost / (1.0 - t));
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = threadIndex(id, groups);
  if (i >= params.count) { return; }
  let column = i / params.rows;
  let row = i % params.rows;
  if (halfPixel(column, row, 0).t <= 0.0) { return; }
  var value = vec3f(0.0);
  var moment = 0.0;
  for (var rise = -1; rise <= 1; rise++) {
    let cone = coneWeight(1, rise);
    let left = mergedLight(column, rise, row);
    let start = row - rise;
    var right = DARK;
    if (inRows(start)) {
      let entry = halfPixel(column, start, rise);
      let through = mergedLight(column, rise, start);
      right = Light(entry.t * through.c + cone * entry.r, entry.t * through.m + cone * luminance(entry.r) * f32(rise));
    }
    let own = halfPixel(column, row, rise);
    let s = slab(own.t);
    value += 0.5 * ((1.0 - s.x) * (left.c + right.c) + 2.0 * cone * s.y * own.r);
    moment += 0.5 * (1.0 - s.x) * (left.m + right.m);
  }
  let c = select(column, params.cols - 1 - column, params.mirrored == 1);
  let world = select(row * params.width + c, c * params.width + row, params.axis == 1);
  fluence[params.frustum * params.width * params.height + world] += vec4f(value, moment);
}`;
    const PAINT_FS = /* wgsl */ `
struct Brush { width: i32, height: i32, count: i32, pad: i32 };
struct Stroke { a: vec2f, b: vec2f, value: vec4f, radius: f32 };
@group(0) @binding(0) var<uniform> brush: Brush;
@group(0) @binding(11) var<storage, read> strokes: array<Stroke>;
@group(0) @binding(12) var<storage, read_write> paint: array<vec4f>;

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = i32(id.x + id.y * groups.x * ${WORKGROUP}u);
  if (i >= brush.width * brush.height) { return; }
  let p = vec2f(f32(i % brush.width), f32(i / brush.width)) + 0.5;
  var v = paint[i];
  var hit = false;
  for (var s = 0; s < brush.count; s++) {
    let k = strokes[s];
    let ab = k.b - k.a;
    let t = clamp(dot(p - k.a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    if (distance(p, k.a + ab * t) <= k.radius) {
      v = k.value;
      hit = true;
    }
  }
  if (hit) { paint[i] = v; }
}`;
    const RESAMPLE_FS = /* wgsl */ `
struct Sizes { width: i32, height: i32, oldWidth: i32, oldHeight: i32 };
@group(0) @binding(0) var<uniform> sizes: Sizes;
@group(0) @binding(9) var<storage, read> oldPaint: array<vec4f>;
@group(0) @binding(12) var<storage, read_write> paint: array<vec4f>;

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = i32(id.x + id.y * groups.x * ${WORKGROUP}u);
  if (i >= sizes.width * sizes.height) { return; }
  let uv = (vec2f(f32(i % sizes.width), f32(i / sizes.width)) + 0.5) / vec2f(f32(sizes.width), f32(sizes.height));
  let q = min(vec2i(uv * vec2f(f32(sizes.oldWidth), f32(sizes.oldHeight))), vec2i(sizes.oldWidth - 1, sizes.oldHeight - 1));
  paint[i] = oldPaint[q.y * sizes.oldWidth + q.x];
}`;
    const COMPOSITE_FS = /* wgsl */ `
struct View { width: i32, height: i32, pad0: i32, pad1: i32 };
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> fluence: array<vec4f>;
@group(0) @binding(2) var<storage, read> paint: array<vec4f>;

const TAU = 6.2831853;

struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return VOut(vec4f(p * 2.0 - 1.0, 0.0, 1.0), p);
}

fn toSrgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c < vec3f(0.0031308));
}

fn texel(q: vec2i) -> i32 {
  let p = clamp(q, vec2i(0), vec2i(view.width - 1, view.height - 1));
  return p.y * view.width + p.x;
}

@fragment
fn fs(v: VOut) -> @location(0) vec4f {
  let size = vec2f(f32(view.width), f32(view.height));
  let g = v.uv * size - 0.5;
  let base = vec2i(floor(g));
  let f = g - floor(g);
  var sum = vec3f(0.0);
  var weight = 0.0;
  for (var j = 0; j < 2; j++) {
    for (var i = 0; i < 2; i++) {
      let q = texel(base + vec2i(i, j));
      let open = select(0.0, 1.0, paint[q].a < 0.999);
      let w = select(1.0 - f.x, f.x, i == 1) * select(1.0 - f.y, f.y, j == 1) * open;
      sum += w * fluence[q].rgb;
      weight += w;
    }
  }
  let light = select(vec3f(0.0), sum / max(weight, 1e-6) / TAU, weight > 0.0);
  let m = paint[texel(vec2i(v.uv * size))];
  let c = mix(light, m.rgb, m.a);
  return vec4f(toSrgb(clamp(c, vec3f(0.0), vec3f(1.0))), 1.0);
}`;
    const PARAM_ORDER = ["length", "blocks", "cols", "rows", "axis", "mirrored", "hasParent", "count", "width", "height", "parentBlocks", "lowerBlocks", "frustum"];
    const pipeCache = new WeakMap();
    function pipesFor(device) {
        let pipes = pipeCache.get(device);
        if (!pipes) {
            const compute = (code) => device.createComputePipeline({ layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "main" } });
            pipes = { scene: compute(SCENE_FS), extend: compute(EXTEND_FS), merge: compute(MERGE_FS), pixels: compute(PIXELS_FS) };
            pipeCache.set(device, pipes);
        }
        return pipes;
    }
    function makeBuffer(device, size, usage = USAGE.STORAGE | USAGE.COPY_DST | USAGE.COPY_SRC) {
        return device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage });
    }
    function bindGroup(device, pipeline, entries) {
        return device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: Object.entries(entries).map(([binding, b]) => ({ binding: +binding, resource: "buffer" in b ? b : { buffer: b } })),
        });
    }
    /** Dispatches enough workgroups of the shaders here (WORKGROUP threads, 2D past MAX_GROUPS) for count threads. */
    function dispatchCount(pass, count) {
        const groups = Math.ceil(count / WORKGROUP);
        const x = Math.min(groups, MAX_GROUPS);
        pass.dispatchWorkgroups(x, Math.ceil(groups / x));
    }
    ReciprocalHRC.dispatchCount = dispatchCount;
    /**
     * The light solve for a w×h `paint` buffer (vec4f per pixel, row-major: rgb emission, a opacity).
     * With `directional`, fluence holds one w×h block per frustum instead of their sum. Frustum f gathers
     * the light travelling along axis f >> 1 (0 = x, 1 = y) towards increasing index, flipped when f & 1.
     */
    function createSolver(device, w, h, paint, directional = false) {
        const pipes = pipesFor(device);
        const nextPow2 = (x) => 2 ** Math.ceil(Math.log2(Math.max(4, x)));
        const blocksOf = (a, length) => Math.ceil(a.cols / length);
        const owned = [];
        const own = (size, usage) => {
            const b = makeBuffer(device, size, usage);
            owned.push(b);
            return b;
        };
        const dummy = own(16);
        const axes = [
            { axis: 0, cols: w, rows: h, top: nextPow2(w) },
            { axis: 1, cols: h, rows: w, top: nextPow2(h) },
        ];
        const evenSizes = new Map();
        let oddSize = 16;
        let mergedSize = 16;
        for (const a of axes) {
            for (let length = 2; length <= a.top / 2; length *= 2) {
                const blocks = blocksOf(a, length);
                const cells = (2 * length + 1) * (a.rows + 2 * length);
                evenSizes.set(length, Math.max(evenSizes.get(length) ?? 16, Math.ceil(blocks / 2) * cells * 8));
                oddSize = Math.max(oddSize, Math.floor(blocks / 2) * cells * 8);
                mergedSize = Math.max(mergedSize, blocks * (2 * length + 1) * a.rows * 8);
            }
        }
        const scene = own(4 * w * h * 8);
        const fluence = own(w * h * 16 * (directional ? 4 : 1));
        const even = new Map();
        for (const [length, size] of evenSizes)
            even.set(length, own(size));
        const odd = [own(oddSize), own(oddSize)];
        const merged = [own(mergedSize), own(mergedSize)];
        const slots = [];
        const plans = [];
        const add = (pipeline, p, entries) => {
            if (!p.count || p.count <= 0)
                return;
            plans.push({ pipeline, slot: slots.length, entries, count: p.count });
            slots.push(p);
        };
        add(pipes.scene, { count: w * h, width: w, height: h }, { 9: paint, 10: scene });
        for (let frustum = 0; frustum < 4; frustum++) {
            const a = axes[frustum >> 1];
            const base = { cols: a.cols, rows: a.rows, axis: a.axis, mirrored: frustum & 1, width: w, height: h };
            for (let length = 2, k = 1; length <= a.top / 2; length *= 2, k++) {
                const blocks = blocksOf(a, length);
                add(pipes.extend, { ...base, length, blocks, lowerBlocks: blocksOf(a, length / 2), count: blocks * (2 * length + 1) * (a.rows + 2 * length) }, {
                    1: scene,
                    2: length === 2 ? dummy : even.get(length / 2),
                    3: length === 2 ? dummy : odd[(k - 1) % 2],
                    4: even.get(length),
                    5: odd[k % 2],
                });
            }
            let parent = null;
            let m = 0;
            for (let length = a.top / 2; length >= 2; length /= 2) {
                const blocks = blocksOf(a, length);
                add(pipes.merge, { ...base, length, blocks, hasParent: parent ? 1 : 0, parentBlocks: blocksOf(a, 2 * length), count: (blocks - 1) * (2 * length + 1) * a.rows }, { 2: even.get(length), 6: parent ?? dummy, 7: merged[m] });
                parent = merged[m];
                m ^= 1;
            }
            add(pipes.pixels, { ...base, length: 1, blocks: a.cols, hasParent: 1, parentBlocks: blocksOf(a, 2), count: a.cols * a.rows, frustum: directional ? frustum : 0 }, { 1: scene, 6: parent ?? dummy, 8: fluence });
        }
        const params = own(slots.length * PARAM_STRIDE, USAGE.UNIFORM | USAGE.COPY_DST);
        const data = new Int32Array((slots.length * PARAM_STRIDE) / 4);
        slots.forEach((p, i) => PARAM_ORDER.forEach((key, j) => (data[(i * PARAM_STRIDE) / 4 + j] = p[key] ?? 0)));
        device.queue.writeBuffer(params, 0, data);
        const dispatches = plans.map((plan) => ({
            pipeline: plan.pipeline,
            group: bindGroup(device, plan.pipeline, { ...plan.entries, 0: { buffer: params, offset: plan.slot * PARAM_STRIDE, size: PARAM_INTS * 4 } }),
            count: plan.count,
        }));
        return {
            fluence,
            encode(pass) {
                for (const d of dispatches) {
                    pass.setPipeline(d.pipeline);
                    pass.setBindGroup(0, d.group);
                    dispatchCount(pass, d.count);
                }
            },
            destroy() {
                for (const b of owned)
                    b.destroy();
            },
        };
    }
    ReciprocalHRC.createSolver = createSolver;
    const OPAQUE_LIGHT = 1;
    const BRUSH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4l-8.5 8.5"/><path d="M11 13c-2.2 0-4 1.6-4 4 0 1.4-1 2.4-3 3 4.5 1 9-.4 9-4.3 0-1.1-.8-2.1-2-2.7z"/></svg>`;
    const ERASER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4l6 6-9 9H6l-3-3z"/><path d="M8.5 9.5l6 6"/><path d="M11 19h9"/></svg>`;
    async function start(canvas, options = {}) {
        if (!navigator.gpu)
            throw new Error("WebGPU not available");
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
        if (!adapter)
            throw new Error("WebGPU adapter not available");
        const device = await adapter.requestDevice({ requiredFeatures: GpuTimer.features(adapter) });
        const context = canvas.getContext("webgpu");
        if (!context)
            throw new Error("WebGPU canvas not available");
        const format = navigator.gpu.getPreferredCanvasFormat();
        context.configure({ device, format, alphaMode: "opaque" });
        device.addEventListener("uncapturederror", (e) => console.error(e.error.message));
        const compute = (code) => device.createComputePipeline({ layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "main" } });
        const paintPipe = compute(PAINT_FS);
        const resamplePipe = compute(RESAMPLE_FS);
        const compositeModule = device.createShaderModule({ code: COMPOSITE_FS });
        const compositePipe = device.createRenderPipeline({
            layout: "auto",
            vertex: { module: compositeModule, entryPoint: "vs" },
            fragment: { module: compositeModule, entryPoint: "fs", targets: [{ format }] },
            primitive: { topology: "triangle-list" },
        });
        const buffer = (size, usage) => makeBuffer(device, size, usage);
        const group = (pipeline, entries) => bindGroup(device, pipeline, entries);
        const strokesBuffer = buffer(MAX_STROKES * 48);
        const brushBuffer = buffer(16, USAGE.UNIFORM | USAGE.COPY_DST);
        const viewBuffer = buffer(16, USAGE.UNIFORM | USAGE.COPY_DST);
        let paint = null;
        let paintGroup = null;
        let compositeGroup = null;
        let solver = null;
        let W = 0;
        let H = 0;
        const settings = { resolution: MAX_LIGHT_SIZE };
        let reallocate = false;
        function allocate(w, h) {
            solver?.destroy();
            const old = paint;
            const oldW = W;
            const oldH = H;
            W = w;
            H = h;
            paint = buffer(w * h * 16);
            if (old) {
                const sizes = buffer(16, USAGE.UNIFORM | USAGE.COPY_DST);
                device.queue.writeBuffer(sizes, 0, new Int32Array([w, h, oldW, oldH]));
                const encoder = device.createCommandEncoder();
                const pass = encoder.beginComputePass();
                pass.setPipeline(resamplePipe);
                pass.setBindGroup(0, group(resamplePipe, { 0: sizes, 9: old, 12: paint }));
                dispatchCount(pass, w * h);
                pass.end();
                device.queue.submit([encoder.finish()]);
                old.destroy();
                sizes.destroy();
            }
            else {
                pending.push({ from: [0.3, 0.6], to: [0.3, 0.6], radius: 14, value: [...lightRgb(), OPAQUE_LIGHT] });
                pending.push({ from: [0.5, 0.3], to: [0.5, 0.75], radius: 4, value: [0, 0, 0, 1] });
            }
            paintGroup = group(paintPipe, { 0: brushBuffer, 11: strokesBuffer, 12: paint });
            solver = createSolver(device, w, h, paint);
            device.queue.writeBuffer(viewBuffer, 0, new Int32Array([w, h, 0, 0]));
            compositeGroup = group(compositePipe, { 0: viewBuffer, 1: solver.fluence, 2: paint });
        }
        function resize() {
            const dpr = Math.min(devicePixelRatio || 1, 2);
            const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
            const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
            if (w === canvas.width && h === canvas.height && paint && !reallocate)
                return;
            reallocate = false;
            canvas.width = w;
            canvas.height = h;
            const scale = Math.min(1, settings.resolution / Math.max(w, h));
            allocate(Math.max(4, Math.round(w * scale)), Math.max(4, Math.round(h * scale)));
        }
        const brush = { mode: "paint", color: "#ffd9a0", brightness: 2, size: 24, opacity: 1 };
        const linear = (hex, c) => Math.pow(((parseInt(hex.slice(1), 16) >> (16 - 8 * c)) & 255) / 255, 2.2);
        const lightRgb = () => [0, 1, 2].map((c) => linear(brush.color, c) * brush.brightness);
        const pending = [];
        let last = null;
        let pointerId = -1;
        function toUv(e) {
            const r = canvas.getBoundingClientRect();
            return [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
        }
        function queue(from, to) {
            const erase = brush.mode === "erase";
            pending.push({ from, to, radius: brush.size / 2, value: erase ? [0, 0, 0, 0] : [...lightRgb(), brush.opacity] });
        }
        const onDown = (e) => {
            if (e.button !== 0 || last)
                return;
            pointerId = e.pointerId;
            canvas.setPointerCapture(pointerId);
            last = toUv(e);
            queue(last, last);
        };
        const onMove = (e) => {
            if (!last || e.pointerId !== pointerId)
                return;
            const p = toUv(e);
            queue(last, p);
            last = p;
        };
        const onUp = (e) => {
            if (e.pointerId !== pointerId)
                return;
            last = null;
            pointerId = -1;
        };
        canvas.addEventListener("pointerdown", onDown);
        canvas.addEventListener("pointermove", onMove);
        canvas.addEventListener("pointerup", onUp);
        canvas.addEventListener("pointercancel", onUp);
        function buildPanel(panel) {
            const tools = document.createElement("div");
            tools.className = "rc-tools";
            const bar = document.createElement("div");
            bar.className = "st-bar";
            const modeButtons = new Map();
            const button = (parent, label, title, onClick, icon) => {
                const b = document.createElement("button");
                b.type = "button";
                if (icon) {
                    b.innerHTML = icon;
                    b.setAttribute("aria-label", label);
                }
                else {
                    b.textContent = label;
                }
                b.title = title;
                b.addEventListener("click", onClick);
                parent.append(b);
                return b;
            };
            const setMode = (mode) => {
                brush.mode = mode;
                for (const [m, b] of modeButtons)
                    b.setAttribute("aria-pressed", String(m === mode));
            };
            modeButtons.set("paint", button(tools, "Brush", "Paint (black paints walls)", () => setMode("paint"), BRUSH_ICON));
            modeButtons.set("erase", button(tools, "Eraser", "Erase", () => setMode("erase"), ERASER_ICON));
            button(bar, "Clear", "Clear everything", () => {
                pending.length = 0;
                if (paint)
                    device.queue.writeBuffer(paint, 0, new Float32Array(W * H * 4));
            });
            setMode(brush.mode);
            panel.append(bar, tools);
            const row = (label, input) => {
                const r = document.createElement("label");
                r.className = "st-row";
                const name = document.createElement("span");
                name.textContent = label;
                r.append(name, input);
                panel.append(r);
            };
            const color = document.createElement("input");
            color.type = "color";
            color.value = brush.color;
            color.addEventListener("input", () => {
                brush.color = color.value;
                setMode("paint");
            });
            row("Color", color);
            const number = (label, min, max, step, value, onInput) => {
                const input = document.createElement("input");
                input.type = "number";
                input.min = String(min);
                input.max = String(max);
                input.step = String(step);
                input.value = String(value);
                input.addEventListener("input", () => {
                    const v = parseFloat(input.value);
                    if (Number.isFinite(v))
                        onInput(Math.min(max, Math.max(min, v)));
                });
                input.addEventListener("change", () => {
                    const v = parseFloat(input.value);
                    input.value = String(Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : value);
                    onInput(+input.value);
                });
                row(label, input);
            };
            number("Brightness", 0, 100, 0.1, brush.brightness, (v) => (brush.brightness = v));
            number("Opacity", 0, 1, 0.01, brush.opacity, (v) => (brush.opacity = v));
            number("Size (px)", 1, 500, 1, brush.size, (v) => (brush.size = v));
            const select = document.createElement("select");
            for (const v of [250, 500, 1000])
                select.add(new Option(String(v), String(v), v === settings.resolution, v === settings.resolution));
            select.addEventListener("change", () => {
                settings.resolution = +select.value;
                reallocate = true;
            });
            row("Resolution", select);
        }
        if (options.panel)
            buildPanel(options.panel);
        const timer = GpuTimer.create(device, options.panel, "Light pass");
        const strokeData = new Float32Array(MAX_STROKES * 12);
        function applyStrokes(pass) {
            if (!pending.length || !paint)
                return;
            const batch = pending.splice(0, MAX_STROKES);
            const scale = W / Math.max(1, canvas.clientWidth);
            batch.forEach((s, i) => {
                strokeData.set([s.from[0] * W, s.from[1] * H, s.to[0] * W, s.to[1] * H, ...s.value, Math.max(s.radius * scale, 1), 0, 0, 0], i * 12);
            });
            device.queue.writeBuffer(strokesBuffer, 0, strokeData, 0, batch.length * 12);
            device.queue.writeBuffer(brushBuffer, 0, new Int32Array([W, H, batch.length, 0]));
            pass.setPipeline(paintPipe);
            pass.setBindGroup(0, paintGroup);
            dispatchCount(pass, W * H);
        }
        let raf = 0;
        function frame() {
            resize();
            const encoder = device.createCommandEncoder();
            encoder.clearBuffer(solver.fluence);
            const pass = encoder.beginComputePass({ timestampWrites: timer.timestampWrites });
            applyStrokes(pass);
            solver.encode(pass);
            pass.end();
            timer.resolve(encoder);
            const render = encoder.beginRenderPass({
                colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
            });
            render.setPipeline(compositePipe);
            render.setBindGroup(0, compositeGroup);
            render.draw(3);
            render.end();
            device.queue.submit([encoder.finish()]);
            timer.submitted();
            raf = requestAnimationFrame(frame);
        }
        raf = requestAnimationFrame(frame);
        return () => {
            cancelAnimationFrame(raf);
            canvas.removeEventListener("pointerdown", onDown);
            canvas.removeEventListener("pointermove", onMove);
            canvas.removeEventListener("pointerup", onUp);
            canvas.removeEventListener("pointercancel", onUp);
            solver?.destroy();
            paint?.destroy();
            timer.destroy();
            device.destroy();
        };
    }
    ReciprocalHRC.start = start;
})(ReciprocalHRC || (ReciprocalHRC = {}));
