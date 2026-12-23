"use strict";
/// <reference path="holographic-rc.ts" />
var HrcScene;
(function (HrcScene) {
    const ASSETS = new URL("../assets/graphics/scene/", document.currentScript?.src ?? location.href).href;
    const TRACED_LEVELS = 3;
    const WATER_TINT = "#9cc0d0";
    const WATER_SCATTER = 0.03;
    const WATER_TICK = 1 / 60;
    const WATER_SPREAD = 4;
    const WATER_MAX_FALL = 4;
    const WATER_FALL_JITTER = 0.3;
    const WATER_MOUTH_WIDTH = 17;
    const WATER_MOUTH_ROWS = 2;
    const EMPTY = 0;
    const SOLID = 1;
    const WATER = 2;
    const EXPOSURE = 1.7;
    const DEFAULTS = {
        brightness: 58,
        mouseBrightness: 40,
        mouseColor: "#ffd9a0",
        lightSize: 3,
        ambient: 0.04,
        ambientFront: 0.06,
        gainBack: 0.25,
        gainFront: 1,
        depth: 12,
        core: 40,
        lightHeight: 1.75,
        waterOpacity: 0.08,
        waterFlow: 0.15,
        bounce: 1,
        view: 0,
        solver: 0,
        occluderLight: 0,
        reach: 4,
    };
    const LIGHTS = [
        { y: 112, from: 80, to: 450, period: 11, phase: 0.0, color: "#d8b48a", brightness: 1 },
        { y: 178, from: 110, to: 450, period: 17, phase: 2.1, color: "#8fb3ad", brightness: 1 },
        { y: 238, from: 110, to: 400, period: 23, phase: 4.2, color: "#b58fa9", brightness: 1 },
    ];
    const SLIDERS = [
        { key: "brightness", label: "Brightness", min: 0, max: 200, step: 1 },
        { key: "mouseBrightness", label: "Mouse light", min: 0, max: 200, step: 1 },
        { key: "lightSize", label: "Light size", min: 0.5, max: 20, step: 0.5 },
        { key: "ambient", label: "Ambient (back)", min: 0, max: 0.3, step: 0.005 },
        { key: "ambientFront", label: "Ambient (front)", min: 0, max: 0.3, step: 0.005 },
        { key: "gainBack", label: "Back brightness", min: 0, max: 3, step: 0.05 },
        { key: "gainFront", label: "Front brightness", min: 0, max: 3, step: 0.05 },
        { key: "depth", label: "Occluder depth", min: 0.5, max: 30, step: 0.5 },
        { key: "core", label: "Solid core", min: 0, max: 60, step: 1 },
        { key: "reach", label: "Surface reach", min: 1, max: 80, step: 1 },
        { key: "lightHeight", label: "Light height", min: 0.1, max: 3, step: 0.05 },
        { key: "bounce", label: "Bounce", min: 0, max: 30, step: 0.5 },
        { key: "waterOpacity", label: "Water opacity", min: 0, max: 1, step: 0.01 },
        { key: "waterFlow", label: "Water flow", min: 0, max: 1, step: 0.05 },
    ];
    const VIEWS = ["Lit", "Lighting only", "Indirect only", "Normals"];
    const INDIRECT_VIEW = 2;
    const SOLVERS = ["Holographic (WebGL2)", "Reciprocal (WebGPU)"];
    const RECIPROCAL = 1;
    const OCCLUDER_LIGHTS = ["Surface", "Through rock"];
    const SURFACE = 0;
    const THROUGH_ROCK = 1;
    const SOLVER_OCCLUDER_LIGHT = [SURFACE, THROUGH_ROCK];
    const BUILD_FS = `#version 300 es
precision highp float;
uniform sampler2D uFront;
uniform sampler2D uWater;
uniform sampler2D uDistance;
uniform float uRockOpacity;
uniform float uCore;
uniform sampler2D uF0;
uniform sampler2D uF1;
uniform sampler2D uF2;
uniform sampler2D uF3;
uniform float uBounce;
uniform float uDirect;
uniform vec3 uWaterAlbedo;
uniform vec4 uLight0;
uniform vec4 uLight1;
uniform vec4 uLight2;
uniform vec4 uLight3;
uniform vec3 uColor0;
uniform vec3 uColor1;
uniform vec3 uColor2;
uniform vec3 uColor3;
uniform float uWaterOpacity;
layout(location = 0) out vec4 outEmission;
layout(location = 1) out vec4 outAbsorb;

float lamp(vec4 l, vec2 c) { return step(distance(c, l.xy), l.z); }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 c = gl_FragCoord.xy;
  float a = 0.0;
  vec3 albedo = vec3(0.0);
  vec4 front = texelFetch(uFront, p, 0);
  bool water = texelFetch(uWater, p, 0).r > 1.5 / 255.0;
  if (front.a > 0.5) {
    a = texelFetch(uDistance, p, 0).r > uCore ? 1.0 : uRockOpacity;
    albedo = front.rgb;
  } else if (water) {
    a = uWaterOpacity;
    albedo = uWaterAlbedo;
  }

  // bounce (front and water)
  vec3 radiance = (texelFetch(uF0, p, 0).rgb + texelFetch(uF1, p, 0).rgb + texelFetch(uF2, p, 0).rgb
    + texelFetch(uF3, p, 0).rgb) / 6.28318531;
  vec3 e = min(albedo * uBounce, vec3(0.9)) * radiance;
  float l0 = lamp(uLight0, c), l1 = lamp(uLight1, c), l2 = lamp(uLight2, c), l3 = lamp(uLight3, c);
  e = mix(e, uColor0 * uDirect, l0);
  e = mix(e, uColor1 * uDirect, l1);
  e = mix(e, uColor2 * uDirect, l2);
  e = mix(e, uColor3 * uDirect, l3);
  a = max(a, max(max(l0, l1), max(l2, l3)));
  outEmission = vec4(e, 1.0);
  outAbsorb = vec4(vec3(a), 1.0);
}`;
    const ACCUMULATE_FS = HolographicRC.COMMON + `
uniform sampler2D uR0;
uniform vec2 uOrigin;
uniform vec2 uAxisX;
uniform vec2 uAxisY;

void main() {
  ivec2 w = ivec2(gl_FragCoord.xy);
  vec2 rel = vec2(w) - uOrigin;
  ivec2 l = ivec2(round(dot(rel, uAxisX)), round(dot(rel, uAxisY)));
  vec4 r = fetchR(uR0, 0, l + ivec2(1, 0), 0);
  outColor = vec4(r.rgb, r.a * dot(uAxisY, abs(uAxisX.yx)));
}`;
    const SHADE_FS = `#version 300 es
precision highp float;
uniform sampler2D uBack;
uniform sampler2D uBackNormal;
uniform sampler2D uFront;
uniform sampler2D uFrontNormal;
uniform sampler2D uAbsorb;
uniform sampler2D uWater;
uniform sampler2D uF0;
uniform sampler2D uF1;
uniform sampler2D uF2;
uniform sampler2D uF3;
uniform vec2 uSize;
uniform vec2 uOffset;
uniform float uScale;
uniform float uLightHeight;
uniform float uAmbient;
uniform float uAmbientFront;
uniform float uGainBack;
uniform float uGainFront;
uniform float uView;
uniform float uExposure;
uniform vec4 uDim;
uniform vec3 uWaterTint;
uniform float uWaterScatter;
uniform vec4 uLight0;
uniform vec4 uLight1;
uniform vec4 uLight2;
uniform vec4 uLight3;
uniform vec3 uColor0;
uniform vec3 uColor1;
uniform vec3 uColor2;
uniform vec3 uColor3;
uniform sampler2D uS0;      
uniform sampler2D uS1;
uniform sampler2D uS2;
uniform sampler2D uS3;
uniform sampler2D uDistance;
uniform float uSurface;
uniform float uReach;
out vec4 outColor;

const float TAU = 6.28318531;

float opacity(ivec2 p) { return texelFetch(uAbsorb, p, 0).r; }

void fluence(ivec2 p, out vec3 f[4], out float o[4]) {
  ivec2 size = ivec2(uSize);
  float here = opacity(p);
  vec4 g[4];
  g[0] = 4.0 * texelFetch(uF0, p, 0);
  g[1] = 4.0 * texelFetch(uF1, p, 0);
  g[2] = 4.0 * texelFetch(uF2, p, 0);
  g[3] = 4.0 * texelFetch(uF3, p, 0);
  float weight = 4.0;
  ivec2 offsets[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
  for (int i = 0; i < 4; i++) {
    ivec2 q = p + offsets[i];
    if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
    if (abs(opacity(q) - here) > 0.5) continue;
    g[0] += texelFetch(uF0, q, 0);
    g[1] += texelFetch(uF1, q, 0);
    g[2] += texelFetch(uF2, q, 0);
    g[3] += texelFetch(uF3, q, 0);
    weight += 1.0;
  }
  for (int k = 0; k < 4; k++) {
    f[k] = g[k].rgb / weight;
    float luminance = dot(g[k].rgb, vec3(0.2126, 0.7152, 0.0722));
    o[k] = clamp(g[k].a / max(luminance, 1e-6), -1.0, 1.0);
  }
}

// light is gathered from each quadrant
vec3 shade(vec3 f[4], float o[4], vec3 n) {
  vec2 dirs[4] = vec2[4](vec2(1, 0), vec2(0, 1), vec2(-1, 0), vec2(0, -1));
  vec2 across[4] = vec2[4](vec2(0, 1), vec2(1, 0), vec2(0, 1), vec2(1, 0));
  float flat_ = uLightHeight / sqrt(1.0 + uLightHeight * uLightHeight);
  vec3 sum = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    vec3 d = normalize(vec3(normalize(dirs[k] + o[k] * across[k]), uLightHeight));
    sum += f[k] * max(dot(n, d), 0.0) / flat_;
  }
  return sum / TAU;
}

vec3 irradiance(ivec2 p, vec3 n) {
  vec3 f[4];
  float o[4];
  fluence(p, f, o);
  return shade(f, o, n);
}

vec3 normalAt(sampler2D t, ivec2 p) {
  vec3 n = texelFetch(t, p, 0).rgb * 2.0 - 1.0;
  return normalize(vec3(n.x, -n.y, n.z));
}

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec2 s = (gl_FragCoord.xy - uOffset) / uScale;
  if (any(lessThan(s, vec2(0.0))) || any(greaterThanEqual(s, uSize))) {
    outColor = vec4(uDim.rgb * uDim.a, 1.0);
    return;
  }
  ivec2 p = ivec2(int(s.x), int(uSize.y) - 1 - int(s.y));
  vec4 front = texelFetch(uFront, p, 0);
  bool occluder = front.a > 0.5;
  if (uView > 2.5) {
    vec3 n = occluder ? texelFetch(uFrontNormal, p, 0).rgb : texelFetch(uBackNormal, p, 0).rgb;
    outColor = vec4(n, 1.0);
    return;
  }
  bool lightOnly = uView > 0.5;
  vec3 c;
  // occluder lighting fades each step into the occluder, but not past unless transparent
  if (occluder) {
    vec3 albedo = lightOnly ? vec3(0.18) : front.rgb;
    vec3 n = normalAt(uFrontNormal, p);
    if (uSurface > 0.5) {
      vec3 f[4] = vec3[4](texelFetch(uS0, p, 0).rgb, texelFetch(uS1, p, 0).rgb,
                          texelFetch(uS2, p, 0).rgb, texelFetch(uS3, p, 0).rgb);
      float fade = exp(-max(texelFetch(uDistance, p, 0).r - 1.0, 0.0) / uReach);
      c = albedo * (shade(f, float[4](0.0, 0.0, 0.0, 0.0), n) * fade + uAmbientFront);
    } else {
      c = albedo * (irradiance(p, n) + uAmbientFront);
    }
    c *= uGainFront;
  } else {
    vec3 albedo = lightOnly ? vec3(0.18) : texelFetch(uBack, p, 0).rgb;
    c = albedo * (irradiance(p, normalAt(uBackNormal, p)) + uAmbient) * uGainBack;
    if (texelFetch(uWater, p, 0).r > 1.5 / 255.0) {
      vec3 scattered = uWaterTint * uWaterScatter * (irradiance(p, vec3(0.0, 0.0, 1.0)) + uAmbientFront);
      c = c * uWaterTint + scattered * uGainFront;
    }
  }
  vec2 centre = vec2(p) + 0.5;
  if (distance(centre, uLight0.xy) <= uLight0.z) c = uColor0;
  if (distance(centre, uLight1.xy) <= uLight1.z) c = uColor1;
  if (distance(centre, uLight2.xy) <= uLight2.z) c = uColor2;
  if (distance(centre, uLight3.xy) <= uLight3.z) c = uColor3;
  c = 1.0 - exp(-c * uExposure);
  outColor = vec4(mix(toSrgb(c), uDim.rgb, uDim.a), 1.0);
}`;
    const FILL_COMMON = `#version 300 es
precision highp float;
uniform sampler2D uSrc;     
uniform sampler2D uFront;  
uniform float uLevel0;
uniform vec2 uSrcSize;
out vec4 outColor;

vec4 fine(ivec2 p) {
  if (uLevel0 > 0.5) {
    float w = texelFetch(uFront, p, 0).a > 0.5 ? 0.0 : 1.0;
    return vec4(texelFetch(uSrc, p, 0).rgb * w, w);
  }
  return texelFetch(uSrc, p, 0);
}
`;
    const PULL_FS = `${FILL_COMMON}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * 2;
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    ivec2 q = p + ivec2(i & 1, i >> 1);
    if (q.x < int(uSrcSize.x) && q.y < int(uSrcSize.y)) sum += fine(q);
  }
  float w = min(sum.a, 1.0);
  outColor = vec4(sum.rgb / max(sum.a, 1e-6) * w, w);
}`;
    const PUSH_FS = `${FILL_COMMON}
uniform sampler2D uCoarse;
uniform vec2 uCoarseSize;
void main() {
  vec4 here = fine(ivec2(gl_FragCoord.xy));
  vec4 coarse = texture(uCoarse, gl_FragCoord.xy * 0.5 / uCoarseSize);
  vec3 filled = coarse.rgb / max(coarse.a, 1e-6);
  outColor = vec4(here.rgb + (1.0 - here.a) * filled, 1.0);
}`;
    // ---- Reciprocal (WebGPU) light source ----
    const GPU_BUILD = /* wgsl */ `
struct Build {
  lights: array<vec4f, 4>,
  colors: array<vec4f, 4>,
  waterAlbedo: vec4f,
  width: i32, height: i32, pad0: i32, pad1: i32,
  rockOpacity: f32, core: f32, waterOpacity: f32, bounce: f32,
  direct: f32, pad2: f32, pad3: f32, pad4: f32,
};
@group(0) @binding(0) var<uniform> b: Build;
@group(0) @binding(1) var<storage, read> front: array<vec4f>;
@group(0) @binding(2) var<storage, read> edge: array<f32>;
@group(0) @binding(3) var<storage, read> water: array<u32>;
@group(0) @binding(4) var<storage, read> previous: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> paint: array<vec4f>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = i32(id.x + id.y * groups.x * 256u);
  let n = b.width * b.height;
  if (i >= n) { return; }
  let c = vec2f(f32(i % b.width), f32(i / b.width)) + 0.5;
  let f = front[i];
  let isWater = ((water[i >> 2u] >> (u32(i & 3) * 8u)) & 255u) == ${WATER}u;
  var a = 0.0;
  var albedo = vec3f(0.0);
  if (f.a > 0.5) {
    a = select(b.rockOpacity, 1.0, edge[i] > b.core);
    albedo = f.rgb;
  } else if (isWater) {
    a = b.waterOpacity;
    albedo = b.waterAlbedo.rgb;
  }
  let radiance = (previous[i].rgb + previous[i + n].rgb + previous[i + 2 * n].rgb + previous[i + 3 * n].rgb) / 6.2831853;
  var e = min(albedo * b.bounce, vec3f(0.9)) * radiance;
  for (var k = 0; k < 4; k++) {
    if (distance(c, b.lights[k].xy) <= b.lights[k].z) {
      e = b.colors[k].rgb * b.direct;
      a = 1.0;
    }
  }
  paint[i] = vec4f(e, a);
}`;
    const GPU_PACK = /* wgsl */ `
@group(0) @binding(0) var<uniform> size: vec4i;
@group(0) @binding(1) var<storage, read> fluence: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> packed: array<vec2u>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = i32(id.x + id.y * groups.x * 256u);
  let n = size.x;
  if (i >= 4 * n) { return; }
  var frustumOf = array<i32, 4>(1, 3, 0, 2);
  let v = fluence[frustumOf[i / n] * n + i % n];
  packed[i] = vec2u(pack2x16float(v.rg), pack2x16float(vec2f(v.b, -v.a)));
}`;
    const GPU_USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
    /** Runs the reciprocal solver on WebGPU and hands back the four directional light maps (half floats). */
    class ReciprocalSource {
        constructor(device, n, w, water, builds, buildPipe, packPipe, packGroup, solver, previous, packed, staging, owned, timer) {
            this.device = device;
            this.n = n;
            this.w = w;
            this.water = water;
            this.builds = builds;
            this.buildPipe = buildPipe;
            this.packPipe = packPipe;
            this.packGroup = packGroup;
            this.solver = solver;
            this.previous = previous;
            this.packed = packed;
            this.staging = staging;
            this.owned = owned;
            this.timer = timer;
            this.busy = false;
        }
        static async create(w, h, front, edge, readout) {
            if (!navigator.gpu)
                throw new Error("WebGPU not available");
            const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
            if (!adapter)
                throw new Error("WebGPU adapter not available");
            const device = await adapter.requestDevice({ requiredFeatures: GpuTimer.features(adapter) });
            device.addEventListener("uncapturederror", (e) => console.error(e.error.message));
            const n = w * h;
            const owned = [];
            const buffer = (size, usage = GPU_USAGE.STORAGE | GPU_USAGE.COPY_DST | GPU_USAGE.COPY_SRC) => {
                const b = device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage });
                owned.push(b);
                return b;
            };
            const frontBuf = buffer(n * 16);
            device.queue.writeBuffer(frontBuf, 0, front);
            const edgeBuf = buffer(n * 4);
            device.queue.writeBuffer(edgeBuf, 0, edge);
            const water = buffer(n);
            const paint = buffer(n * 16);
            const previous = buffer(n * 64);
            const packed = buffer(n * 32);
            const staging = buffer(n * 32, GPU_USAGE.MAP_READ | GPU_USAGE.COPY_DST);
            const size = buffer(16, GPU_USAGE.UNIFORM | GPU_USAGE.COPY_DST);
            device.queue.writeBuffer(size, 0, new Int32Array([n, 0, 0, 0]));
            const solver = ReciprocalHRC.createSolver(device, w, h, paint, true);
            const compute = (code) => device.createComputePipeline({ layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint: "main" } });
            const buildPipe = compute(GPU_BUILD);
            const packPipe = compute(GPU_PACK);
            const group = (pipe, buffers) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: buffers.map((b, i) => ({ binding: i, resource: { buffer: b } })) });
            const builds = [0, 1].map(() => {
                const uniform = buffer(192, GPU_USAGE.UNIFORM | GPU_USAGE.COPY_DST);
                return { uniform, group: group(buildPipe, [uniform, frontBuf, edgeBuf, water, previous, paint]) };
            });
            const packGroup = group(packPipe, [size, solver.fluence, packed]);
            const timer = GpuTimer.create(device, readout);
            return new ReciprocalSource(device, n, w, water, builds, buildPipe, packPipe, packGroup, solver, previous, packed, staging, owned, timer);
        }
        writeBuild(index, inputs, direct) {
            const data = new ArrayBuffer(192);
            const f = new Float32Array(data);
            const i = new Int32Array(data);
            inputs.lights.forEach((l, k) => f.set(l, k * 4));
            inputs.colors.forEach((c, k) => f.set(c, 16 + k * 4));
            f.set(inputs.waterAlbedo, 32);
            i.set([this.w, this.n / this.w], 36);
            f.set([inputs.rockOpacity, inputs.core, inputs.waterOpacity, inputs.bounce, direct], 40);
            this.device.queue.writeBuffer(this.builds[index].uniform, 0, data);
        }
        solve(inputs, water, indirectOnly, onResult) {
            if (this.busy)
                return;
            this.busy = true;
            const { device, n } = this;
            device.queue.writeBuffer(this.water, 0, water);
            this.writeBuild(0, inputs, 1);
            if (indirectOnly)
                this.writeBuild(1, inputs, 0);
            const encoder = device.createCommandEncoder();
            const run = (build) => {
                const pass = encoder.beginComputePass();
                pass.setPipeline(this.buildPipe);
                pass.setBindGroup(0, this.builds[build].group);
                ReciprocalHRC.dispatchCount(pass, n);
                pass.end();
                encoder.clearBuffer(this.solver.fluence);
                const timed = build === 0;
                const solve = encoder.beginComputePass({ timestampWrites: timed ? this.timer.timestampWrites : undefined });
                this.solver.encode(solve);
                solve.end();
                if (timed)
                    this.timer.resolve(encoder);
            };
            run(0);
            encoder.copyBufferToBuffer(this.solver.fluence, 0, this.previous, 0, n * 64);
            if (indirectOnly)
                run(1);
            const pack = encoder.beginComputePass();
            pack.setPipeline(this.packPipe);
            pack.setBindGroup(0, this.packGroup);
            ReciprocalHRC.dispatchCount(pack, 4 * n);
            pack.end();
            encoder.copyBufferToBuffer(this.packed, 0, this.staging, 0, n * 32);
            device.queue.submit([encoder.finish()]);
            this.timer.submitted();
            this.staging.mapAsync(GPU_USAGE.MAP_READ).then(() => {
                const halves = new Uint16Array(this.staging.getMappedRange().slice(0));
                this.staging.unmap();
                this.busy = false;
                onResult(halves);
            }, (err) => console.error(err));
        }
        destroy() {
            this.solver.destroy();
            this.timer.destroy();
            for (const b of this.owned)
                b.destroy();
            this.device.destroy();
        }
    }
    function loadImage(src) {
        const img = new Image();
        img.src = src;
        return img.decode().then(() => img);
    }
    function pixels(img) {
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height).data;
    }
    const linear = (hex, c) => Math.pow(((parseInt(hex.slice(1), 16) >> (16 - 8 * c)) & 255) / 255, 2.2);
    const linearColor = (hex, scale = 1) => [0, 1, 2].map((c) => linear(hex, c) * scale);
    function edgeDistance(solid, w, h) {
        const nx = new Int32Array(w * h).fill(-1);
        const ny = new Int32Array(w * h).fill(-1);
        const d2 = new Float64Array(w * h).fill(Infinity);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = y * w + x;
                if (!solid[i]) {
                    nx[i] = x;
                    ny[i] = y;
                    d2[i] = 0;
                }
            }
        }
        const relax = (x, y, qx, qy) => {
            if (qx < 0 || qy < 0 || qx >= w || qy >= h)
                return;
            const i = y * w + x;
            const j = qy * w + qx;
            if (nx[j] < 0)
                return;
            const dx = x - nx[j];
            const dy = y - ny[j];
            const d = dx * dx + dy * dy;
            if (d < d2[i]) {
                d2[i] = d;
                nx[i] = nx[j];
                ny[i] = ny[j];
            }
        };
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                relax(x, y, x - 1, y);
                relax(x, y, x - 1, y - 1);
                relax(x, y, x, y - 1);
                relax(x, y, x + 1, y - 1);
            }
            for (let x = w - 1; x >= 0; x--)
                relax(x, y, x + 1, y);
        }
        for (let y = h - 1; y >= 0; y--) {
            for (let x = w - 1; x >= 0; x--) {
                relax(x, y, x + 1, y);
                relax(x, y, x + 1, y + 1);
                relax(x, y, x, y + 1);
                relax(x, y, x - 1, y + 1);
            }
            for (let x = 0; x < w; x++)
                relax(x, y, x - 1, y);
        }
        return Float32Array.from(d2, Math.sqrt);
    }
    class Water {
        constructor(w, h, solid) {
            this.w = w;
            this.h = h;
            this.sources = [];
            this.parity = 1;
            this.cells = new Uint8Array(w * h);
            this.speed = new Uint8Array(w * h);
            this.moved = new Uint8Array(w * h);
            for (let i = 0; i < w * h; i++)
                if (solid[i])
                    this.cells[i] = SOLID;
            for (let x = 0; x < w; x++) {
                if (solid[x] || (x > 0 && !solid[x - 1]))
                    continue;
                let end = x;
                while (end + 1 < w && !solid[end + 1])
                    end++;
                const width = end - x + 1;
                let centre = (x + end) >> 1;
                for (let y = 0; y < h && !solid[y * w + centre]; y++) {
                    let a = centre;
                    let b = centre;
                    while (a > 0 && !solid[y * w + a - 1])
                        a--;
                    while (b < w - 1 && !solid[y * w + b + 1])
                        b++;
                    if (b - a + 1 > width * 2 + 2) {
                        for (let r = y; r < Math.min(h, y + WATER_MOUTH_ROWS); r++) {
                            for (let i = centre - (WATER_MOUTH_WIDTH >> 1); i <= centre + (WATER_MOUTH_WIDTH >> 1); i++) {
                                if (i >= 0 && i < w && !solid[r * w + i])
                                    this.sources.push(r * w + i);
                            }
                        }
                        break;
                    }
                    for (let i = a; i <= b; i++)
                        this.sources.push(y * w + i);
                    centre = (a + b) >> 1;
                }
            }
        }
        empty(x, y) {
            return this.cells[y * this.w + x] === EMPTY;
        }
        place(from, x, y, speed) {
            const to = y * this.w + x;
            this.cells[from] = EMPTY;
            this.cells[to] = WATER;
            this.speed[to] = speed;
            this.moved[to] = this.parity;
        }
        remove(i) {
            this.cells[i] = EMPTY;
        }
        reset() {
            for (let i = 0; i < this.cells.length; i++)
                if (this.cells[i] === WATER)
                    this.cells[i] = EMPTY;
        }
        tick(inflow) {
            const { w, h, cells } = this;
            this.parity ^= 1;
            for (const i of this.sources) {
                if (cells[i] === EMPTY && Math.random() < inflow) {
                    cells[i] = WATER;
                    this.speed[i] = WATER_MAX_FALL;
                    this.moved[i] = this.parity;
                }
            }
            for (let y = h - 1; y >= 0; y--) {
                const ltr = Math.random() < 0.5;
                for (let k = 0; k < w; k++) {
                    const x = ltr ? k : w - 1 - k;
                    const i = y * w + x;
                    if (cells[i] !== WATER || this.moved[i] === this.parity)
                        continue;
                    this.step(i, x, y);
                }
            }
        }
        step(i, x, y) {
            const { w, h } = this;
            // fall, accelerating
            let fall = Math.min(this.speed[i] + 1, WATER_MAX_FALL);
            if (fall > 1 && Math.random() < WATER_FALL_JITTER)
                fall--;
            let ty = y;
            for (let s = 0; s < fall; s++) {
                if (ty + 1 >= h)
                    return this.remove(i);
                if (!this.empty(x, ty + 1))
                    break;
                ty++;
            }
            if (ty > y)
                return this.place(i, x, ty, ty - y === fall ? fall : 1);
            // slide diagonally down
            const dir = Math.random() < 0.5 ? -1 : 1;
            for (const d of [dir, -dir]) {
                const tx = x + d;
                if (tx < 0 || tx >= w)
                    return this.remove(i);
                if (this.empty(tx, y + 1))
                    return this.place(i, tx, y + 1, 1);
            }
            // spread sideways, stopping early over a drop
            for (const d of [dir, -dir]) {
                let tx = x;
                for (let s = 1; s <= WATER_SPREAD; s++) {
                    const nx = x + d * s;
                    if (nx < 0 || nx >= w)
                        return this.remove(i);
                    if (!this.empty(nx, y))
                        break;
                    tx = nx;
                    if (this.empty(nx, y + 1))
                        break;
                }
                if (tx !== x)
                    return this.place(i, tx, y, 0);
            }
            this.speed[i] = 0;
        }
    }
    function start(canvas, options = {}) {
        let dim = options.dim ?? null;
        let zoom = options.zoom ?? 1;
        const ctx = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false });
        if (!ctx)
            throw new Error("WebGL2 not available");
        const gl = ctx;
        if (!gl.getExtension("EXT_color_buffer_float"))
            throw new Error("EXT_color_buffer_float not available");
        let stopped = false;
        let raf = 0;
        let removeListeners = () => { };
        let stopReciprocal = () => { };
        const owned = [];
        const fbos = [];
        function compile(type, src) {
            const sh = gl.createShader(type);
            gl.shaderSource(sh, src);
            gl.compileShader(sh);
            if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
                throw new Error(gl.getShaderInfoLog(sh) ?? "shader compile failed");
            return sh;
        }
        const vs = compile(gl.VERTEX_SHADER, HolographicRC.FULLSCREEN_VS);
        function program(fsSrc) {
            const prog = gl.createProgram();
            const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
            gl.attachShader(prog, vs);
            gl.attachShader(prog, fs);
            gl.linkProgram(prog);
            if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
                throw new Error(gl.getProgramInfoLog(prog) ?? "program link failed");
            gl.deleteShader(fs);
            return { prog, locs: new Map() };
        }
        function location(p, name) {
            if (!p.locs.has(name))
                p.locs.set(name, gl.getUniformLocation(p.prog, name));
            return p.locs.get(name);
        }
        function texture(w, h, internal, format, type, data) {
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
            if (data && !ArrayBuffer.isView(data))
                gl.texImage2D(gl.TEXTURE_2D, 0, internal, format, type, data);
            else
                gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data ?? null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            owned.push(tex);
            return tex;
        }
        const floatTex = (w, h, internal, format) => texture(w, h, internal, format, gl.HALF_FLOAT, null);
        function target(w, h, aux = false, auxInternal = gl.RGBA16F, auxFormat = gl.RGBA) {
            const tex = floatTex(w, h, gl.RGBA16F, gl.RGBA);
            const auxTex = aux ? floatTex(w, h, auxInternal, auxFormat) : undefined;
            const fbo = gl.createFramebuffer();
            fbos.push(fbo);
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
            if (auxTex) {
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, auxTex, 0);
                gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
            }
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
                throw new Error("framebuffer incomplete");
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return { tex, fbo, w, h, aux: auxTex };
        }
        const auxOf = (t) => ({ tex: t.aux });
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        function pass(p, dest, uniforms) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, dest ? dest.fbo : null);
            gl.viewport(0, 0, dest ? dest.w : canvas.width, dest ? dest.h : canvas.height);
            gl.useProgram(p.prog);
            let unit = 0;
            for (const [name, value] of Object.entries(uniforms)) {
                const loc = location(p, name);
                if (typeof value === "number")
                    gl.uniform1f(loc, value);
                else if (Array.isArray(value)) {
                    if (value.length === 2)
                        gl.uniform2fv(loc, value);
                    else if (value.length === 3)
                        gl.uniform3fv(loc, value);
                    else
                        gl.uniform4fv(loc, value);
                }
                else {
                    gl.activeTexture(gl.TEXTURE0 + unit);
                    gl.bindTexture(gl.TEXTURE_2D, value.tex);
                    gl.uniform1i(loc, unit++);
                }
            }
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        const buildProg = program(BUILD_FS);
        const traceProg = program(HolographicRC.TRACE_FS);
        const extendProg = program(HolographicRC.EXTEND_FS);
        const gatherProg = program(HolographicRC.GATHER_FS);
        const accumulateProg = program(ACCUMULATE_FS);
        const shadeProg = program(SHADE_FS);
        const pullProg = program(PULL_FS);
        const pushProg = program(PUSH_FS);
        const settings = { ...DEFAULTS };
        let resetWater = () => { };
        let solverFailed = (_message) => { };
        if (options.panel)
            buildPanel(options.panel);
        const lightTime = new GpuTimer.Readout(options.panel, "Light pass");
        const glTimer = GpuTimer.createGL(gl, lightTime);
        function buildPanel(panel) {
            const bar = document.createElement("div");
            bar.className = "st-bar";
            const button = (label, onClick) => {
                const b = document.createElement("button");
                b.type = "button";
                b.textContent = label;
                b.addEventListener("click", onClick);
                bar.append(b);
            };
            button("Reset water", () => resetWater());
            button("Defaults", () => {
                Object.assign(settings, DEFAULTS);
                sync();
            });
            panel.append(bar);
            const row = (label, ...inputs) => {
                const r = document.createElement("label");
                r.className = "st-row";
                const name = document.createElement("span");
                name.textContent = label;
                r.append(name, ...inputs);
                panel.append(r);
            };
            const select = (label, options, onChange) => {
                const s = document.createElement("select");
                options.forEach((v, i) => s.add(new Option(v, String(i))));
                s.addEventListener("change", () => onChange(+s.value));
                row(label, s);
                return s;
            };
            const solver = select("Light solver", SOLVERS, (v) => {
                settings.solver = v;
                settings.occluderLight = SOLVER_OCCLUDER_LIGHT[v];
                occluderLight.value = String(settings.occluderLight);
            });
            const view = select("View", VIEWS, (v) => (settings.view = v));
            const occluderLight = select("Occluder light", OCCLUDER_LIGHTS, (v) => (settings.occluderLight = v));
            solverFailed = (message) => {
                const option = solver.options[RECIPROCAL];
                option.disabled = true;
                option.textContent = `${SOLVERS[RECIPROCAL]}: ${message}`;
                solver.value = String(settings.solver);
                settings.occluderLight = SOLVER_OCCLUDER_LIGHT[settings.solver];
                occluderLight.value = String(settings.occluderLight);
            };
            const mouseColor = document.createElement("input");
            mouseColor.type = "color";
            mouseColor.addEventListener("input", () => (settings.mouseColor = mouseColor.value));
            row("Mouse color", mouseColor);
            const decimals = (step) => (String(step).split(".")[1] ?? "").length;
            const sliders = SLIDERS.map((s) => {
                const input = document.createElement("input");
                input.type = "range";
                input.min = String(s.min);
                input.max = String(s.max);
                input.step = String(s.step);
                const output = document.createElement("output");
                input.addEventListener("input", () => {
                    settings[s.key] = +input.value;
                    output.textContent = settings[s.key].toFixed(decimals(s.step));
                });
                row(s.label, input, output);
                return { s, input, output };
            });
            if (options.cover) {
                const input = document.createElement("input");
                input.type = "range";
                input.min = "0.25";
                input.max = "2";
                input.step = "0.05";
                input.value = String(zoom);
                const output = document.createElement("output");
                output.textContent = zoom.toFixed(2);
                input.addEventListener("input", () => {
                    zoom = +input.value;
                    output.textContent = zoom.toFixed(2);
                    options.onZoom?.(zoom);
                });
                row("Zoom", input, output);
            }
            function sync() {
                solver.value = String(settings.solver);
                view.value = String(settings.view);
                occluderLight.value = String(settings.occluderLight);
                mouseColor.value = settings.mouseColor;
                for (const { s, input, output } of sliders) {
                    input.value = String(settings[s.key]);
                    output.textContent = settings[s.key].toFixed(decimals(s.step));
                }
            }
            sync();
        }
        const names = ["back", "back_normal", "front", "front_normal"];
        Promise.all(names.map((n) => loadImage(`${ASSETS}${n}.png`)))
            .then(([back, backNormal, front, frontNormal]) => {
            if (!stopped)
                run(back, backNormal, front, frontNormal);
        })
            .catch((err) => {
            console.error(err);
            document.body.classList.add("no-webgl");
        });
        function run(backImg, backNormalImg, frontImg, frontNormalImg) {
            const W = frontImg.width;
            const H = frontImg.height;
            const image = (img, srgb) => ({
                tex: texture(W, H, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img),
            });
            const back = image(backImg, true);
            const backNormal = image(backNormalImg, false);
            const front = image(frontImg, true);
            const frontNormal = image(frontNormalImg, false);
            const rgba = pixels(frontImg);
            const solid = new Uint8Array(W * H);
            for (let i = 0; i < W * H; i++)
                solid[i] = rgba[i * 4 + 3] > 127 ? 1 : 0;
            const edge = edgeDistance(solid, W, H);
            const distance = { tex: texture(W, H, gl.R32F, gl.RED, gl.FLOAT, edge) };
            const water = new Water(W, H, solid);
            resetWater = () => water.reset();
            for (let i = 0; i < (options.prewarm ?? 0); i++)
                water.tick(settings.waterFlow);
            const waterTex = { tex: texture(W, H, gl.R8, gl.RED, gl.UNSIGNED_BYTE, water.cells) };
            let spanRadius = -1;
            let spans = [];
            function lightSpans(radius) {
                if (radius === spanRadius)
                    return spans;
                spanRadius = radius;
                const reach = Math.ceil(radius) + 1;
                spans = LIGHTS.map((l) => {
                    let lo = 0;
                    let hi = W - 1;
                    for (let y = Math.max(0, l.y - reach); y <= Math.min(H - 1, l.y + reach); y++) {
                        let a = W >> 1;
                        let b = W >> 1;
                        while (a > 0 && !solid[y * W + a - 1])
                            a--;
                        while (b < W - 1 && !solid[y * W + b + 1])
                            b++;
                        lo = Math.max(lo, a);
                        hi = Math.min(hi, b);
                    }
                    const margin = radius + 4;
                    return { lo: Math.max(lo + margin, l.from), hi: Math.min(hi - margin, l.to) };
                });
                return spans;
            }
            const scene = target(W, H, true);
            const fluence = [0, 1, 2, 3].map(() => target(W, H));
            const indirect = [0, 1, 2, 3].map(() => target(W, H)); // only solved for the "Indirect only" view
            const reciprocal = [0, 1, 2, 3].map(() => target(W, H)); // light maps read back from the WebGPU solver
            const sizes = [[W, H]];
            while (sizes[sizes.length - 1][0] > 1 || sizes[sizes.length - 1][1] > 1) {
                const [w, h] = sizes[sizes.length - 1];
                sizes.push([Math.ceil(w / 2), Math.ceil(h / 2)]);
            }
            const linear = (t) => {
                gl.bindTexture(gl.TEXTURE_2D, t.tex);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                return t;
            };
            const fills = [0, 1, 2, 3].map(() => ({
                pull: sizes.map(([w, h], k) => (k === 0 ? null : linear(target(w, h)))),
                push: sizes.map(([w, h], k) => (k === sizes.length - 1 ? null : linear(target(w, h)))),
            }));
            function fillQuadrant(f, q) {
                const { pull, push } = fills[q];
                const top = sizes.length - 1;
                const src = (k) => (k === 0 ? f : pull[k]);
                for (let k = 1; k <= top; k++) {
                    pass(pullProg, pull[k], { uSrc: src(k - 1), uFront: front, uLevel0: k === 1 ? 1 : 0, uSrcSize: sizes[k - 1] });
                }
                for (let k = top - 1; k >= 0; k--) {
                    pass(pushProg, push[k], {
                        uSrc: src(k),
                        uFront: front,
                        uLevel0: k === 0 ? 1 : 0,
                        uSrcSize: sizes[k],
                        uCoarse: k + 1 === top ? pull[top] : push[k + 1],
                        uCoarseSize: sizes[k + 1],
                    });
                }
                return push[0];
            }
            let source = null;
            let sourceState = "off";
            let reciprocalLanded = false;
            function startReciprocal() {
                sourceState = "starting";
                const srgb = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
                const albedo = new Float32Array(W * H * 4);
                for (let i = 0; i < W * H; i++) {
                    for (let c = 0; c < 3; c++)
                        albedo[i * 4 + c] = srgb(rgba[i * 4 + c] / 255);
                    albedo[i * 4 + 3] = rgba[i * 4 + 3] / 255;
                }
                ReciprocalSource.create(W, H, albedo, edge, lightTime).then((s) => {
                    if (stopped)
                        return s.destroy();
                    source = s;
                    sourceState = "ready";
                }, (err) => {
                    console.error(err);
                    sourceState = "failed";
                    settings.solver = 0;
                    solverFailed(err instanceof Error ? err.message : String(err));
                });
            }
            function landReciprocal(halves) {
                if (stopped)
                    return;
                const n = W * H * 4;
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                reciprocal.forEach((t, q) => {
                    gl.bindTexture(gl.TEXTURE_2D, t.tex);
                    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.HALF_FLOAT, halves.subarray(q * n, (q + 1) * n));
                });
                reciprocalLanded = true;
            }
            stopReciprocal = () => source?.destroy();
            let mouse = null;
            let lastView = { scale: 1, offset: [0, 0] };
            const onMove = (e) => {
                const r = canvas.getBoundingClientRect();
                const px = ((e.clientX - r.left) * canvas.width) / r.width;
                const py = ((e.clientY - r.top) * canvas.height) / r.height;
                const x = Math.floor((px - lastView.offset[0]) / lastView.scale);
                const y = H - 1 - Math.floor((canvas.height - py - lastView.offset[1]) / lastView.scale);
                mouse = x >= 0 && y >= 0 && x < W && y < H ? [x, y] : null;
            };
            const onLeave = () => (mouse = null);
            if (options.interactive !== false) {
                canvas.addEventListener("pointermove", onMove);
                canvas.addEventListener("pointerdown", onMove);
                canvas.addEventListener("pointerleave", onLeave);
                removeListeners = () => {
                    canvas.removeEventListener("pointermove", onMove);
                    canvas.removeEventListener("pointerdown", onMove);
                    canvas.removeEventListener("pointerleave", onLeave);
                };
            }
            const quadrants = [
                { origin: [0, 0], axisX: [1, 0], axisY: [0, 1], local: [W, H] },
                { origin: [W - 1, 0], axisX: [0, 1], axisY: [-1, 0], local: [H, W] },
                { origin: [W - 1, H - 1], axisX: [-1, 0], axisY: [0, -1], local: [W, H] },
                { origin: [0, H - 1], axisX: [0, -1], axisY: [1, 0], local: [H, W] },
            ];
            const PACK = HolographicRC.PACK;
            const levelsFor = (x) => Math.max(1, Math.ceil(Math.log2(x)));
            const rows = (count) => Math.max(1, Math.ceil(count / PACK));
            const shapes = [[W, H], [H, W]];
            const top = Math.max(...shapes.map(([x]) => levelsFor(x)));
            const rays = [];
            let gatherCount = 0;
            for (let n = 0; n <= top; n++) {
                let count = 0;
                for (const [x, y] of shapes) {
                    const cols = Math.ceil(x / 2 ** n);
                    count = Math.max(count, cols * (2 ** n + 1) * y);
                    if (n < levelsFor(x))
                        gatherCount = Math.max(gatherCount, cols * 2 ** n * y);
                }
                rays.push(target(PACK, rows(count), true, gl.R11F_G11F_B10F, gl.RGB));
            }
            const gatherA = target(PACK, rows(gatherCount));
            const gatherB = target(PACK, rows(gatherCount));
            const gather = { read: gatherA, write: gatherB, swap() { [gather.read, gather.write] = [gather.write, gather.read]; } };
            function buildQuadrant(q, out) {
                const geometry = { uOrigin: q.origin, uAxisX: q.axisX, uAxisY: q.axisY, uLocal: q.local };
                const levels = levelsFor(q.local[0]);
                for (let n = 0; n <= levels; n++) {
                    if (n < TRACED_LEVELS) {
                        pass(traceProg, rays[n], { ...geometry, uEmission: scene, uAbsorb: auxOf(scene), uSize: [W, H], uLevel: n });
                    }
                    else {
                        pass(extendProg, rays[n], { uLocal: q.local, uLowerR: rays[n - 1], uLowerT: auxOf(rays[n - 1]), uLevel: n });
                    }
                }
                for (let n = levels - 1; n >= 0; n--) {
                    pass(gatherProg, gather.write, {
                        uLocal: q.local,
                        uUpper: gather.read,
                        uTR: rays[n],
                        uTT: auxOf(rays[n]),
                        uTUpR: rays[n + 1],
                        uTUpT: auxOf(rays[n + 1]),
                        uLevel: n,
                        uHasUpper: n < levels - 1 ? 1 : 0,
                    });
                    gather.swap();
                }
                pass(accumulateProg, out, { ...geometry, uR0: gather.read });
            }
            function resize() {
                const dpr = devicePixelRatio || 1;
                const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
                const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
                if (w !== canvas.width || h !== canvas.height) {
                    canvas.width = w;
                    canvas.height = h;
                }
                const fit = Math.min(w / W, h / H);
                const scale = options.cover ? Math.max(w / W, h / H) * zoom : fit >= 1 ? Math.floor(fit) : fit;
                const centre = (size, image) => (options.cover ? (size - image * scale) / 2 : Math.floor((size - image * scale) / 2));
                return { scale, offset: [centre(w, W), centre(h, H)] };
            }
            const waterTint = linearColor(WATER_TINT);
            const waterAlbedo = waterTint.map((c) => c * WATER_SCATTER);
            let last = performance.now();
            let backlog = 0;
            function frame(now) {
                if (stopped)
                    return;
                backlog = Math.min(backlog + (now - last) / 1000, WATER_TICK * 4);
                last = now;
                while (backlog >= WATER_TICK) {
                    water.tick(settings.waterFlow);
                    backlog -= WATER_TICK;
                }
                gl.bindTexture(gl.TEXTURE_2D, waterTex.tex);
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RED, gl.UNSIGNED_BYTE, water.cells);
                const view = resize();
                lastView = view;
                const t = now / 1000;
                const radius = settings.lightSize;
                const span = lightSpans(radius);
                const lamps = LIGHTS.map((l, i) => {
                    const { lo, hi } = span[i];
                    const x = (lo + hi) / 2 + ((hi - lo) / 2) * Math.sin((2 * Math.PI * t) / l.period + l.phase);
                    return [Math.round(x) + 0.5, l.y + 0.5, radius, 0];
                });
                const colors = LIGHTS.map((l) => linearColor(l.color, l.brightness * settings.brightness));
                lamps.push(mouse ? [mouse[0] + 0.5, mouse[1] + 0.5, radius, 0] : [0, 0, -1, 0]);
                colors.push(linearColor(settings.mouseColor, settings.mouseBrightness));
                const lightUniforms = {};
                lamps.forEach((l, i) => {
                    lightUniforms[`uLight${i}`] = l;
                    lightUniforms[`uColor${i}`] = colors[i];
                });
                const indirectView = settings.view === INDIRECT_VIEW;
                if (settings.solver === RECIPROCAL && sourceState === "off")
                    startReciprocal();
                const useReciprocal = settings.solver === RECIPROCAL && sourceState === "ready";
                if (!useReciprocal)
                    reciprocalLanded = false;
                if (useReciprocal) {
                    source.solve({
                        lights: lamps,
                        colors,
                        waterAlbedo,
                        rockOpacity: 1 - Math.exp(-1 / settings.depth),
                        core: settings.core,
                        waterOpacity: settings.waterOpacity,
                        bounce: settings.bounce,
                    }, water.cells, indirectView, landReciprocal);
                }
                const build = (direct) => pass(buildProg, scene, {
                    uFront: front,
                    uWater: waterTex,
                    uDistance: distance,
                    uWaterOpacity: settings.waterOpacity,
                    uRockOpacity: 1 - Math.exp(-1 / settings.depth),
                    uCore: settings.core,
                    uF0: fluence[0],
                    uF1: fluence[1],
                    uF2: fluence[2],
                    uF3: fluence[3],
                    uBounce: settings.bounce,
                    uDirect: direct,
                    uWaterAlbedo: waterAlbedo,
                    ...lightUniforms,
                });
                build(1);
                let shown = fluence;
                if (useReciprocal && reciprocalLanded) {
                    shown = reciprocal;
                }
                else {
                    glTimer.begin();
                    quadrants.forEach((q, i) => buildQuadrant(q, fluence[i]));
                    glTimer.end();
                    if (indirectView) {
                        build(0);
                        quadrants.forEach((q, i) => buildQuadrant(q, indirect[i]));
                        build(1);
                        shown = indirect;
                    }
                }
                const surface = settings.occluderLight === SURFACE;
                const filled = surface && settings.view < 3 ? shown.map(fillQuadrant) : shown;
                pass(shadeProg, null, {
                    uS0: filled[0],
                    uS1: filled[1],
                    uS2: filled[2],
                    uS3: filled[3],
                    uDistance: distance,
                    uSurface: surface ? 1 : 0,
                    uReach: settings.reach,
                    uBack: back,
                    uBackNormal: backNormal,
                    uFront: front,
                    uFrontNormal: frontNormal,
                    uAbsorb: auxOf(scene),
                    uWater: waterTex,
                    uF0: shown[0],
                    uF1: shown[1],
                    uF2: shown[2],
                    uF3: shown[3],
                    uSize: [W, H],
                    uOffset: view.offset,
                    uScale: view.scale,
                    uLightHeight: settings.lightHeight,
                    uAmbient: indirectView ? 0 : settings.ambient,
                    uAmbientFront: indirectView ? 0 : settings.ambientFront,
                    uGainBack: settings.gainBack,
                    uGainFront: settings.gainFront,
                    uExposure: EXPOSURE,
                    uDim: dim ? [dim.color[0] / 255, dim.color[1] / 255, dim.color[2] / 255, dim.amount] : [0, 0, 0, 0],
                    uView: settings.view,
                    uWaterTint: waterTint,
                    uWaterScatter: WATER_SCATTER,
                    ...lightUniforms,
                });
                raf = requestAnimationFrame(frame);
            }
            raf = requestAnimationFrame(frame);
        }
        return {
            stop() {
                stopped = true;
                cancelAnimationFrame(raf);
                removeListeners();
                stopReciprocal();
                glTimer.destroy();
                lightTime.destroy();
                for (const t of owned)
                    gl.deleteTexture(t);
                for (const f of fbos)
                    gl.deleteFramebuffer(f);
                gl.getExtension("WEBGL_lose_context")?.loseContext();
            },
            setDim(next) {
                dim = next;
            },
        };
    }
    HrcScene.start = start;
})(HrcScene || (HrcScene = {}));
