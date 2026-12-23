"use strict";
var HolographicRC;
(function (HolographicRC) {
    const MAX_LIGHT_SIZE = 1000;
    const TRACED_LEVELS = 3;
    HolographicRC.PACK = 2048;
    HolographicRC.FULLSCREEN_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
    const PAINT_FS = `#version 300 es
precision highp float;
uniform vec2 uFrom;
uniform vec2 uTo;
uniform float uRadius;
uniform vec4 uEmission;
uniform vec4 uAbsorb;
layout(location = 0) out vec4 outEmission;
layout(location = 1) out vec4 outAbsorb;
void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 ab = uTo - uFrom;
  float t = clamp(dot(p - uFrom, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  if (distance(p, uFrom + ab * t) > uRadius) discard;
  outEmission = uEmission;
  outAbsorb = uAbsorb;
}`;
    const COPY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uEmission;
uniform sampler2D uAbsorb;
layout(location = 0) out vec4 outEmission;
layout(location = 1) out vec4 outAbsorb;
void main() {
  outEmission = texture(uEmission, vUv);
  outAbsorb = texture(uAbsorb, vUv);
}`;
    HolographicRC.COMMON = `#version 300 es
precision highp float;
precision highp int;
const int PACK = ${HolographicRC.PACK};
uniform vec2 uLocal;
layout(location = 0) out vec4 outColor;

struct Seg { vec3 r; vec3 t; };

int localX() { return int(uLocal.x + 0.5); }
int localY() { return int(uLocal.y + 0.5); }
ivec2 addr(int i) { return ivec2(i % PACK, i / PACK); }
int texelIndex() { ivec2 t = ivec2(gl_FragCoord.xy); return t.y * PACK + t.x; }
int colsAt(int n) { return (localX() + (1 << n) - 1) >> n; }
ivec2 rayOffset(int n, int k) { return ivec2(1 << n, 2 * k - (1 << n)); }
bool outside(ivec2 p) { return p.x >= localX() || p.y < 0 || p.y >= localY(); }

Seg fetchT(sampler2D rs, sampler2D ts, int n, ivec2 p, int k) {
  if (outside(p)) return Seg(vec3(0.0), vec3(1.0));
  ivec2 a = addr((p.y * colsAt(n) + (p.x >> n)) * ((1 << n) + 1) + k);
  return Seg(texelFetch(rs, a, 0).rgb, texelFetch(ts, a, 0).rgb);
}

vec4 fetchR(sampler2D t, int n, ivec2 p, int c) {
  if (outside(p)) return vec4(0.0);
  return texelFetch(t, addr((p.y * colsAt(n) + (p.x >> n)) * (1 << n) + c), 0);
}

Seg merge(Seg near, Seg far) {
  return Seg(near.r + near.t * far.r, near.t * far.t);
}

bool decode(int n, int dirs, out ivec2 p, out int xi, out int k) {
  int cols = colsAt(n);
  int i = texelIndex();
  if (i >= cols * dirs * localY()) return false;
  k = i % dirs;
  int rest = i / dirs;
  xi = rest % cols;
  p = ivec2(xi << n, rest / cols);
  return true;
}
`;
    HolographicRC.SEG_OUT = `
layout(location = 1) out vec4 outTransmit;

void writeSeg(Seg s) {
  outColor = vec4(s.r, 1.0);
  outTransmit = vec4(s.t, 1.0);
}
`;
    HolographicRC.TRACE_FS = HolographicRC.COMMON + HolographicRC.SEG_OUT + `
uniform sampler2D uEmission;
uniform sampler2D uAbsorb;
uniform vec2 uSize;
uniform vec2 uOrigin;
uniform vec2 uAxisX;
uniform vec2 uAxisY;
uniform float uLevel;

vec2 toWorld(ivec2 p) {
  return uOrigin + float(p.x) * uAxisX + float(p.y) * uAxisY + 0.5;
}

Seg trace(vec2 a, vec2 b, int maxCells) {
  vec2 d = b - a;
  float len = length(d);
  ivec2 cell = ivec2(floor(a));
  ivec2 last = ivec2(floor(b));
  ivec2 stepDir = ivec2(sign(d));
  vec2 inv = 1.0 / max(abs(d), vec2(1e-6));
  vec2 frac = a - floor(a);
  vec2 tMax = mix(frac, 1.0 - frac, step(0.0, d)) * inv;
  ivec2 size = ivec2(uSize);
  Seg s = Seg(vec3(0.0), vec3(1.0));
  float t = 0.0;
  for (int i = 0; i < maxCells; i++) {
    bool end = cell == last;
    float next = end ? 1.0 : min(min(tMax.x, tMax.y), 1.0);
    float l = (next - t) * len;
    if (l > 0.0 && all(greaterThanEqual(cell, ivec2(0))) && all(lessThan(cell, size))) {
      vec3 alpha = texelFetch(uAbsorb, cell, 0).rgb;
      if (any(greaterThan(alpha, vec3(0.0)))) {
        vec3 tc = mix(pow(max(1.0 - alpha, vec3(1e-6)), vec3(l)), vec3(0.0), step(0.999, alpha));
        s.r += s.t * (1.0 - tc) * texelFetch(uEmission, cell, 0).rgb;
        s.t *= tc;
      }
    }
    if (end) break;
    t = next;
    if (abs(tMax.x - tMax.y) < 1e-5) {
      cell += stepDir;
      tMax += inv;
    } else if (tMax.x < tMax.y) {
      cell.x += stepDir.x;
      tMax.x += inv.x;
    } else {
      cell.y += stepDir.y;
      tMax.y += inv.y;
    }
  }
  return s;
}

void main() {
  int n = int(uLevel + 0.5);
  ivec2 p;
  int xi, k;
  if (!decode(n, (1 << n) + 1, p, xi, k)) {
    writeSeg(Seg(vec3(0.0), vec3(1.0)));
    return;
  }
  writeSeg(trace(toWorld(p), toWorld(p + rayOffset(n, k)), (2 << n) + 3));
}`;
    HolographicRC.EXTEND_FS = HolographicRC.COMMON + HolographicRC.SEG_OUT + `
uniform sampler2D uLowerR;
uniform sampler2D uLowerT;
uniform float uLevel;

Seg lower(int n, ivec2 p, int k) {
  return fetchT(uLowerR, uLowerT, n, p, k);
}

void main() {
  int m = int(uLevel + 0.5);
  int n = m - 1;
  ivec2 p;
  int xi, k;
  if (!decode(m, (1 << m) + 1, p, xi, k)) {
    writeSeg(Seg(vec3(0.0), vec3(1.0)));
    return;
  }
  if (k % 2 == 0) {
    int h = k / 2;
    writeSeg(merge(lower(n, p, h), lower(n, p + rayOffset(n, h), h)));
    return;
  }
  int hi = (k + 1) / 2;
  int lo = (k - 1) / 2;
  Seg a = merge(lower(n, p, hi), lower(n, p + rayOffset(n, hi), lo));
  Seg b = merge(lower(n, p, lo), lower(n, p + rayOffset(n, lo), hi));
  writeSeg(Seg(0.5 * (a.r + b.r), 0.5 * (a.t + b.t)));
}`;
    HolographicRC.GATHER_FS = HolographicRC.COMMON + `
uniform sampler2D uUpper;
uniform sampler2D uTR;
uniform sampler2D uTT;
uniform sampler2D uTUpR;
uniform sampler2D uTUpT;
uniform float uLevel;
uniform float uHasUpper;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float coneAngle(int n, int c) {
  float s = float(1 << n);
  return atan(float(2 * c + 2) - s, s) - atan(float(2 * c) - s, s);
}

float coneSlope(int n, int c) {
  float s = float(1 << n);
  return (float(2 * c + 1) - s) / s;
}

vec4 upper(int n, ivec2 p, int c) {
  return uHasUpper > 0.5 ? fetchR(uUpper, n + 1, p, c) : vec4(0.0);
}

vec4 through(Seg s, float cone, float slope, vec4 far) {
  float farLuma = dot(far.rgb, LUMA);
  float direction = farLuma > 1e-6 ? clamp(far.a / farLuma, -1.0, 1.0) : 0.0;
  vec3 c = cone * s.r + s.t * far.rgb;
  return vec4(c, cone * dot(s.r, LUMA) * slope + direction * dot(s.t * far.rgb, LUMA));
}

void main() {
  int n = int(uLevel + 0.5);
  ivec2 p;
  int xi, c;
  if (!decode(n, 1 << n, p, xi, c)) {
    outColor = vec4(0.0);
    return;
  }
  int jHi = 2 * c + 1;
  int jLo = 2 * c;
  float aHi = coneAngle(n + 1, jHi);
  float aLo = coneAngle(n + 1, jLo);
  float sHi = coneSlope(n + 1, jHi);
  float sLo = coneSlope(n + 1, jLo);
  vec4 hi;
  vec4 lo;
  if (xi % 2 == 1) {
    Seg tHi = fetchT(uTR, uTT, n, p, c + 1);
    Seg tLo = fetchT(uTR, uTT, n, p, c);
    hi = through(tHi, aHi, sHi, upper(n, p + rayOffset(n, c + 1), jHi));
    lo = through(tLo, aLo, sLo, upper(n, p + rayOffset(n, c), jLo));
  } else {
    Seg tHi = fetchT(uTUpR, uTUpT, n + 1, p, 2 * c + 2);
    Seg tLo = fetchT(uTUpR, uTUpT, n + 1, p, 2 * c);
    hi = 0.5 * (upper(n, p, jHi) + through(tHi, aHi, sHi, upper(n, p + rayOffset(n + 1, 2 * c + 2), jHi)));
    lo = 0.5 * (upper(n, p, jLo) + through(tLo, aLo, sLo, upper(n, p + rayOffset(n + 1, 2 * c), jLo)));
  }
  outColor = hi + lo;
}`;
    const ACCUMULATE_FS = HolographicRC.COMMON + `
uniform sampler2D uPrev;
uniform sampler2D uR0;
uniform vec2 uOrigin;
uniform vec2 uAxisX;
uniform vec2 uAxisY;

void main() {
  ivec2 w = ivec2(gl_FragCoord.xy);
  vec2 rel = vec2(w) - uOrigin;
  ivec2 l = ivec2(round(dot(rel, uAxisX)), round(dot(rel, uAxisY)));
  outColor = texelFetch(uPrev, w, 0) + fetchR(uR0, 0, l + ivec2(1, 0), 0);
}`;
    const FILTER_FS = `#version 300 es
precision highp float;
uniform sampler2D uFluence;
uniform sampler2D uAbsorb;
out vec4 outColor;

const float TAU = 6.28318531;

float opacity(ivec2 p) {
  return dot(texelFetch(uAbsorb, p, 0).rgb, vec3(1.0 / 3.0));
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(uFluence, 0);
  float here = opacity(p);
  vec3 sum = 4.0 * texelFetch(uFluence, p, 0).rgb;
  float weight = 4.0;
  ivec2 offsets[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
  for (int i = 0; i < 4; i++) {
    ivec2 q = p + offsets[i];
    if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
    if (abs(opacity(q) - here) > 0.5) continue;
    sum += texelFetch(uFluence, q, 0).rgb;
    weight += 1.0;
  }
  outColor = vec4(sum / (weight * TAU), 1.0);
}`;
    const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uLight;
uniform sampler2D uEmission;
uniform sampler2D uAbsorb;
out vec4 outColor;

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec3 alpha = texture(uAbsorb, vUv).rgb;
  vec3 c = mix(texture(uLight, vUv).rgb, texture(uEmission, vUv).rgb, alpha);
  outColor = vec4(toSrgb(clamp(c, 0.0, 1.0)), 1.0);
}`;
    const OPAQUE = [1, 1, 1, 1];
    const BRUSH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4l-8.5 8.5"/><path d="M11 13c-2.2 0-4 1.6-4 4 0 1.4-1 2.4-3 3 4.5 1 9-.4 9-4.3 0-1.1-.8-2.1-2-2.7z"/></svg>`;
    const ERASER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4l6 6-9 9H6l-3-3z"/><path d="M8.5 9.5l6 6"/><path d="M11 19h9"/></svg>`;
    function start(canvas, options = {}) {
        const ctx = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false });
        if (!ctx)
            throw new Error("WebGL2 not available");
        const gl = ctx;
        if (!gl.getExtension("EXT_color_buffer_float"))
            throw new Error("EXT_color_buffer_float not available");
        const FORMATS = {
            rgba16f: [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT],
            r11f: [gl.R11F_G11F_B10F, gl.RGB, gl.HALF_FLOAT],
        };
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
        let owned = [];
        function createTarget(w, h, format, filter = "linear", aux) {
            const t = makeTarget(w, h, format, filter, aux);
            owned.push(t);
            return t;
        }
        function deleteTarget(t) {
            gl.deleteTexture(t.tex);
            if (t.aux)
                gl.deleteTexture(t.aux);
            gl.deleteFramebuffer(t.fbo);
        }
        function makeTexture(w, h, format, filter) {
            const [internal, fmt, type] = FORMATS[format];
            const f = filter === "linear" ? gl.LINEAR : gl.NEAREST;
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, fmt, type, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            return tex;
        }
        function makeTarget(w, h, format, filter, auxFormat) {
            const tex = makeTexture(w, h, format, filter);
            const aux = auxFormat ? makeTexture(w, h, auxFormat, filter) : undefined;
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
            if (aux) {
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, aux, 0);
                gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
            }
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
                throw new Error(`${format} framebuffer incomplete`);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return { tex, fbo, w, h, aux };
        }
        function createPingPong(w, h, format, filter = "linear") {
            const pp = {
                read: createTarget(w, h, format, filter),
                write: createTarget(w, h, format, filter),
                swap() { [pp.read, pp.write] = [pp.write, pp.read]; },
            };
            return pp;
        }
        function freeTargets() {
            for (const t of owned)
                deleteTarget(t);
            owned = [];
        }
        const auxOf = (t) => ({ tex: t.aux });
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        function pass(p, target, uniforms = {}) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
            gl.viewport(0, 0, target ? target.w : canvas.width, target ? target.h : canvas.height);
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
        const paintProg = program(PAINT_FS);
        const copyProg = program(COPY_FS);
        const traceProg = program(HolographicRC.TRACE_FS);
        const extendProg = program(HolographicRC.EXTEND_FS);
        const gatherProg = program(HolographicRC.GATHER_FS);
        const accumulateProg = program(ACCUMULATE_FS);
        const filterProg = program(FILTER_FS);
        const compositeProg = program(COMPOSITE_FS);
        let paint = null;
        let fluence;
        let light;
        let rays = [];
        let gather;
        let quadrants = [];
        const settings = { traced: TRACED_LEVELS };
        const levelsFor = (x) => Math.max(1, Math.ceil(Math.log2(x)));
        const rows = (count) => Math.max(1, Math.ceil(count / HolographicRC.PACK));
        function allocate(w, h) {
            freeTargets();
            const old = paint;
            paint = makeTarget(w, h, "rgba16f", "nearest", "rgba16f");
            if (old) {
                pass(copyProg, paint, { uEmission: old, uAbsorb: auxOf(old) });
                deleteTarget(old);
            }
            else {
                stroke([0.3, 0.6], [0.3, 0.6], 14, lightColor());
                stroke([0.5, 0.3], [0.5, 0.75], 4, [0, 0, 0, 1]);
            }
            fluence = createPingPong(w, h, "rgba16f", "nearest");
            light = createTarget(w, h, "rgba16f", "linear");
            quadrants = [
                { origin: [0, 0], axisX: [1, 0], axisY: [0, 1], local: [w, h] },
                { origin: [w - 1, 0], axisX: [0, 1], axisY: [-1, 0], local: [h, w] },
                { origin: [w - 1, h - 1], axisX: [-1, 0], axisY: [0, -1], local: [w, h] },
                { origin: [0, h - 1], axisX: [0, -1], axisY: [1, 0], local: [h, w] },
            ];
            const shapes = [[w, h], [h, w]];
            const top = Math.max(...shapes.map(([x]) => levelsFor(x)));
            rays = [];
            let gatherCount = 0;
            for (let n = 0; n <= top; n++) {
                let count = 0;
                for (const [x, y] of shapes) {
                    const cols = Math.ceil(x / 2 ** n);
                    count = Math.max(count, cols * (2 ** n + 1) * y);
                    if (n < levelsFor(x))
                        gatherCount = Math.max(gatherCount, cols * 2 ** n * y);
                }
                rays.push(createTarget(HolographicRC.PACK, rows(count), "rgba16f", "nearest", "r11f"));
            }
            gather = createPingPong(HolographicRC.PACK, rows(gatherCount), "rgba16f", "nearest");
        }
        function resize() {
            const dpr = Math.min(devicePixelRatio || 1, 2);
            const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
            const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
            if (w === canvas.width && h === canvas.height && owned.length)
                return;
            canvas.width = w;
            canvas.height = h;
            const scale = Math.min(1, MAX_LIGHT_SIZE / Math.max(w, h));
            allocate(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
        }
        const brush = { mode: "paint", color: "#ffd9a0", brightness: 2, size: 24, opacity: 1, tint: "#000000" };
        const linear = (hex, c) => Math.pow(((parseInt(hex.slice(1), 16) >> (16 - 8 * c)) & 255) / 255, 2.2);
        function lightColor() {
            return [0, 1, 2].map((c) => linear(brush.color, c) * brush.brightness).concat(1);
        }
        function absorbColor() {
            return [0, 1, 2].map((c) => brush.opacity * (1 - linear(brush.tint, c))).concat(1);
        }
        function stroke(from, to, radius, emission, absorb = OPAQUE) {
            if (!paint)
                return;
            const scale = paint.w / Math.max(1, canvas.clientWidth);
            pass(paintProg, paint, {
                uFrom: [from[0] * paint.w, from[1] * paint.h],
                uTo: [to[0] * paint.w, to[1] * paint.h],
                uRadius: Math.max(radius * scale, 1),
                uEmission: emission,
                uAbsorb: absorb,
            });
        }
        const pending = [];
        let last = null;
        let pointerId = -1;
        function toUv(e) {
            const r = canvas.getBoundingClientRect();
            return [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
        }
        function queue(from, to) {
            const erase = brush.mode === "erase";
            pending.push({
                from,
                to,
                radius: brush.size / 2,
                emission: erase ? [0, 0, 0, 0] : lightColor(),
                absorb: erase ? [0, 0, 0, 0] : absorbColor(),
            });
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
                if (!paint)
                    return;
                gl.bindFramebuffer(gl.FRAMEBUFFER, paint.fbo);
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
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
            const colorInput = (label, value, onInput) => {
                const input = document.createElement("input");
                input.type = "color";
                input.value = value;
                input.addEventListener("input", () => {
                    onInput(input.value);
                    setMode("paint");
                });
                row(label, input);
            };
            colorInput("Color", brush.color, (v) => (brush.color = v));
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
            colorInput("Tint", brush.tint, (v) => (brush.tint = v));
            number("Size (px)", 1, 500, 1, brush.size, (v) => (brush.size = v));
            const choice = (label, values, value, onChange) => {
                const select = document.createElement("select");
                for (const v of values)
                    select.add(new Option(String(v), String(v), v === value, v === value));
                select.addEventListener("change", () => onChange(+select.value));
                row(label, select);
            };
            choice("Traced", [1, 2, 3, 4, 5], settings.traced, (v) => (settings.traced = v));
        }
        if (options.panel)
            buildPanel(options.panel);
        const timer = GpuTimer.createGL(gl, options.panel, "Light pass");
        function buildQuadrant(q) {
            const geometry = { uOrigin: q.origin, uAxisX: q.axisX, uAxisY: q.axisY, uLocal: q.local };
            const levels = levelsFor(q.local[0]);
            for (let n = 0; n <= levels; n++) {
                if (n < settings.traced) {
                    pass(traceProg, rays[n], { ...geometry, uEmission: paint, uAbsorb: auxOf(paint), uSize: [paint.w, paint.h], uLevel: n });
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
            pass(accumulateProg, fluence.write, { ...geometry, uPrev: fluence.read, uR0: gather.read });
            fluence.swap();
        }
        let raf = 0;
        function frame() {
            resize();
            for (const s of pending.splice(0))
                stroke(s.from, s.to, s.radius, s.emission, s.absorb);
            timer.begin();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fluence.read.fbo);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            for (const q of quadrants)
                buildQuadrant(q);
            pass(filterProg, light, { uFluence: fluence.read, uAbsorb: auxOf(paint) });
            timer.end();
            pass(compositeProg, null, { uLight: light, uEmission: paint, uAbsorb: auxOf(paint) });
            raf = requestAnimationFrame(frame);
        }
        raf = requestAnimationFrame(frame);
        return () => {
            cancelAnimationFrame(raf);
            canvas.removeEventListener("pointerdown", onDown);
            canvas.removeEventListener("pointermove", onMove);
            canvas.removeEventListener("pointerup", onUp);
            canvas.removeEventListener("pointercancel", onUp);
            freeTargets();
            if (paint)
                deleteTarget(paint);
            paint = null;
            timer.destroy();
            gl.getExtension("WEBGL_lose_context")?.loseContext();
        };
    }
    HolographicRC.start = start;
})(HolographicRC || (HolographicRC = {}));
