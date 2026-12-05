"use strict";
var RadianceCascades;
(function (RadianceCascades) {
    const LIGHT_SCALE = 1;
    const MAX_LIGHT_WIDTH = 1000;
    const PROBE_SPACING_0 = 1;
    const RAYS_0 = 4;
    const INTERVAL_0 = 1;
    const EXPOSURE = 1;
    const FULLSCREEN_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
    const SCENE_FS = `#version 300 es
precision highp float;
uniform sampler2D uPaint;
out vec4 outColor;
void main() {
  outColor = texelFetch(uPaint, ivec2(gl_FragCoord.xy), 0);
}`;
    const PAINT_FS = `#version 300 es
precision highp float;
uniform vec2 uFrom;
uniform vec2 uTo;
uniform float uRadius;
uniform vec4 uColor;
out vec4 outColor;
void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 ab = uTo - uFrom;
  float t = clamp(dot(p - uFrom, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  if (distance(p, uFrom + ab * t) > uRadius) discard;
  outColor = uColor;
}`;
    const COPY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  outColor = texture(uTex, vUv);
}`;
    const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uCascade0;
uniform sampler2D uScene;
uniform vec2 uSize;
uniform vec2 uProbes0;
uniform float uSpacing0;
uniform float uRaysSide0;
out vec4 outColor;

void main() {
  int raysSide0 = int(uRaysSide0 + 0.5);
  vec2 texSize = vec2(textureSize(uCascade0, 0));
  vec2 g = clamp(vUv * uSize / uSpacing0 - 0.5, vec2(0.0), uProbes0 - 1.0);
  vec3 light = vec3(0.0);
  for (int d = 0; d < raysSide0 * raysSide0; d++) {
    vec2 block = vec2(d % raysSide0, d / raysSide0);
    light += texture(uCascade0, (block * uProbes0 + g + 0.5) / texSize).rgb;
  }
  light /= float(raysSide0 * raysSide0);
  vec4 s = texture(uScene, vUv);
  outColor = vec4(s.a > 0.0 ? s.rgb : light, 1.0);
}`;
    const TONEMAP_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uHdr;
uniform float uExposure;
uniform float uTonemap;
out vec4 outColor;

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec3 c = texture(uHdr, vUv).rgb * uExposure;
  c = uTonemap > 0.5 ? aces(c) : clamp(c, 0.0, 1.0);
  outColor = vec4(toSrgb(c), 1.0);
}`;
    const JFA_SEED_FS = `#version 300 es
precision highp float;
uniform sampler2D uScene;
out vec4 outColor;
void main() {
  bool solid = texelFetch(uScene, ivec2(gl_FragCoord.xy), 0).a > 0.0;
  outColor = vec4(solid ? vec2(0.0) : vec2(1e4), 0.0, 1.0);
}`;
    const JFA_STEP_FS = `#version 300 es
precision highp float;
uniform sampler2D uPrev;
uniform float uStep;
out vec4 outColor;
void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(uPrev, 0);
  int jump = int(uStep);
  vec2 best = vec2(1e4);
  float bestDist = 1e20;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 q = here + ivec2(x, y) * jump;
      if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
      vec2 offset = texelFetch(uPrev, q, 0).rg;
      if (offset.x > 9e3) continue;
      vec2 toSeed = vec2(q - here) + offset;
      float d = dot(toSeed, toSeed);
      if (d < bestDist) {
        bestDist = d;
        best = toSeed;
      }
    }
  }
  outColor = vec4(best, 0.0, 1.0);
}`;
    const CASCADE_FS = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uDist;
uniform sampler2D uUpper;
uniform vec2 uSize;
uniform vec2 uProbes0;
uniform float uCascade;
uniform float uCascadeCount;
uniform float uSpacing0;
uniform float uInterval0;
uniform float uRaysSide0;
out vec4 outColor;

const float TAU = 6.28318531;

int raysSide0() {
  return int(uRaysSide0 + 0.5);
}

vec4 march(vec2 origin, vec2 dir, float tStart, float tEnd) {
  vec2 safeDir = mix(dir, vec2(1e-6), lessThan(abs(dir), vec2(1e-6)));
  vec2 t0 = -origin / safeDir;
  vec2 t1 = (uSize - origin) / safeDir;
  vec2 tNear = min(t0, t1);
  vec2 tFar = max(t0, t1);
  tStart = max(tStart, max(tNear.x, tNear.y));
  tEnd = min(tEnd, min(tFar.x, tFar.y));
  if (tStart >= tEnd) return vec4(0.0, 0.0, 0.0, 1.0);
  float t = tStart;
  int steps = 2 * int(ceil(tEnd - tStart)) + 2;
  for (int i = 0; i < steps; i++) {
    if (t >= tEnd) return vec4(0.0, 0.0, 0.0, 1.0);
    ivec2 p = clamp(ivec2(origin + dir * t), ivec2(0), ivec2(uSize) - 1);
    float d = texelFetch(uDist, p, 0).r;
    if (d < 0.5) return vec4(texelFetch(uScene, p, 0).rgb, 0.0);
    t += max(d - 1.0, 0.5);
  }
  return vec4(0.0);
}

vec4 marchSegment(vec2 a, vec2 b) {
  vec2 delta = b - a;
  float len = length(delta);
  if (len < 1e-4) return vec4(0.0, 0.0, 0.0, 1.0);
  return march(a, delta / len, 0.0, len);
}

vec4 upperProbe(ivec2 q, int dirIndex, int up) {
  int raysSideUp = raysSide0() << up;
  ivec2 probesUp = ivec2(uProbes0) >> up;
  vec4 sum = vec4(0.0);
  for (int c = 0; c < 4; c++) {
    int child = dirIndex * 4 + c;
    ivec2 block = ivec2(child % raysSideUp, child / raysSideUp);
    sum += texelFetch(uUpper, block * probesUp + q, 0);
  }
  return sum * 0.25;
}

void main() {
  int cascade = int(uCascade + 0.5);
  ivec2 probes = ivec2(uProbes0) >> cascade;
  int raysSide = raysSide0() << cascade;
  int rays = raysSide * raysSide;

  ivec2 texel = ivec2(gl_FragCoord.xy);
  ivec2 block = texel / probes;
  ivec2 probe = texel % probes;
  int dirIndex = block.y * raysSide + block.x;

  float spacing = uSpacing0 * exp2(float(cascade));
  vec2 pos = (vec2(probe) + 0.5) * spacing;
  float angle = TAU * (float(dirIndex) + 0.5) / float(rays);
  vec2 dir = vec2(cos(angle), sin(angle));

  float scale = exp2(2.0 * float(cascade));
  float start = uInterval0 * (scale - 1.0) / 3.0;
  float end = start + uInterval0 * scale;

  if (cascade >= int(uCascadeCount + 0.5) - 1) {
    outColor = march(pos, dir, start, end);
    return;
  }

  int up = cascade + 1;
  float spacingUp = spacing * 2.0;
  ivec2 probesUp = probes >> 1;
  vec2 g = clamp(pos / spacingUp - 0.5, vec2(0.0), vec2(probesUp - 1));
  vec2 base = floor(g);
  vec2 f = g - base;
  vec2 a = pos + dir * start;

  vec4 total = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    ivec2 corner = ivec2(k & 1, k >> 1);
    vec2 weights = mix(1.0 - f, f, vec2(corner));
    float w = weights.x * weights.y;
    if (w <= 0.0) continue;
    ivec2 q = min(ivec2(base) + corner, probesUp - 1);
    vec2 b = (vec2(q) + 0.5) * spacingUp + dir * end;
    vec4 near = marchSegment(a, b);
    vec4 far = upperProbe(q, dirIndex, up);
    total += w * vec4(near.rgb + near.a * far.rgb, near.a * far.a);
  }
  outColor = total;
}`;
    const DIST_FS = `#version 300 es
precision highp float;
uniform sampler2D uJfa;
out vec4 outColor;
void main() {
  vec2 offset = texelFetch(uJfa, ivec2(gl_FragCoord.xy), 0).rg;
  outColor = vec4(offset.x > 9e3 ? 1e4 : length(offset), 0.0, 0.0, 1.0);
}`;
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
            rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE],
            rgba16f: [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT],
            rg16f: [gl.RG16F, gl.RG, gl.HALF_FLOAT],
            r16f: [gl.R16F, gl.RED, gl.HALF_FLOAT],
        };
        function compile(type, src) {
            const sh = gl.createShader(type);
            gl.shaderSource(sh, src);
            gl.compileShader(sh);
            if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
                throw new Error(gl.getShaderInfoLog(sh) ?? "shader compile failed");
            return sh;
        }
        const vs = compile(gl.VERTEX_SHADER, FULLSCREEN_VS);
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
        function createTarget(w, h, format, filter = "linear") {
            const t = makeTarget(w, h, format, filter);
            owned.push(t);
            return t;
        }
        function deleteTarget(t) {
            gl.deleteTexture(t.tex);
            gl.deleteFramebuffer(t.fbo);
        }
        function makeTarget(w, h, format, filter) {
            const [internal, fmt, type] = FORMATS[format];
            const f = filter === "linear" ? gl.LINEAR : gl.NEAREST;
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, fmt, type, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
                throw new Error(`${format} framebuffer incomplete`);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return { tex, fbo, w, h };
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
        const sceneProg = program(SCENE_FS);
        const paintProg = program(PAINT_FS);
        const copyProg = program(COPY_FS);
        const tonemapProg = program(TONEMAP_FS);
        const compositeProg = program(COMPOSITE_FS);
        const jfaSeedProg = program(JFA_SEED_FS);
        const jfaStepProg = program(JFA_STEP_FS);
        const distProg = program(DIST_FS);
        const cascadeProg = program(CASCADE_FS);
        let paint = null;
        let scene;
        let jfa;
        let dist;
        let cascades;
        let hdr;
        let cascadeCount = 0;
        let probes0 = [0, 0];
        const settings = { spacing: PROBE_SPACING_0, rays: RAYS_0, interval: INTERVAL_0, exposure: EXPOSURE, tonemap: false };
        function reallocate() {
            if (scene)
                allocate(scene.w, scene.h);
        }
        function allocate(w, h) {
            freeTargets();
            const old = paint;
            paint = makeTarget(w, h, "rgba16f", "nearest");
            if (old) {
                pass(copyProg, paint, { uTex: old });
                deleteTarget(old);
            }
            else {
                stroke([0.3, 0.6], [0.3, 0.6], 14, lightColor());
                stroke([0.5, 0.3], [0.5, 0.75], 4, [0, 0, 0, 1]);
            }
            scene = createTarget(w, h, "rgba16f", "nearest");
            jfa = createPingPong(w, h, "rg16f", "nearest");
            dist = createTarget(w, h, "r16f", "nearest");
            cascadeCount = Math.max(1, Math.ceil(Math.log(3 * Math.hypot(w, h) / settings.interval + 1) / Math.log(4)));
            const align = 2 ** (cascadeCount - 1);
            probes0 = [
                Math.ceil(w / settings.spacing / align) * align,
                Math.ceil(h / settings.spacing / align) * align,
            ];
            const raysSide0 = Math.sqrt(settings.rays);
            cascades = createPingPong(probes0[0] * raysSide0, probes0[1] * raysSide0, "rgba16f", "linear");
            hdr = createTarget(canvas.width, canvas.height, "rgba16f", "nearest");
        }
        function resize() {
            const dpr = Math.min(devicePixelRatio || 1, 2);
            const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
            const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
            if (w === canvas.width && h === canvas.height && owned.length)
                return;
            canvas.width = w;
            canvas.height = h;
            const scale = Math.min(LIGHT_SCALE, MAX_LIGHT_WIDTH / w);
            allocate(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
        }
        const brush = { mode: "paint", color: "#ffd9a0", brightness: 2, size: 24 };
        function lightColor() {
            const hex = parseInt(brush.color.slice(1), 16);
            const lin = (c) => Math.pow(c / 255, 2.2) * brush.brightness;
            return [lin(hex >> 16), lin((hex >> 8) & 255), lin(hex & 255), 1];
        }
        function brushColor() {
            if (brush.mode === "erase")
                return [0, 0, 0, 0];
            return lightColor();
        }
        function stroke(from, to, radius, color) {
            if (!paint)
                return;
            const scale = paint.w / Math.max(1, canvas.clientWidth);
            pass(paintProg, paint, {
                uFrom: [from[0] * paint.w, from[1] * paint.h],
                uTo: [to[0] * paint.w, to[1] * paint.h],
                uRadius: Math.max(radius * scale, 1),
                uColor: color,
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
            pending.push({ from, to, radius: brush.size / 2, color: brushColor() });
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
            number("Brightness", 0.1, 100, 0.1, brush.brightness, (v) => (brush.brightness = v));
            number("Size (px)", 1, 500, 1, brush.size, (v) => (brush.size = v));
            const choice = (label, values, value, onChange) => {
                const select = document.createElement("select");
                for (const v of values)
                    select.add(new Option(String(v), String(v), v === value, v === value));
                select.addEventListener("change", () => onChange(+select.value));
                row(label, select);
            };
            choice("Spacing", [1, 2, 4, 8], settings.spacing, (v) => {
                settings.spacing = v;
                reallocate();
            });
            choice("Rays", [4, 16, 64], settings.rays, (v) => {
                settings.rays = v;
                reallocate();
            });
            number("Interval", 0.25, 32, 0.25, settings.interval, (v) => {
                if (v === settings.interval)
                    return;
                settings.interval = v;
                reallocate();
            });
            number("Exposure", 0.1, 50, 0.1, settings.exposure, (v) => (settings.exposure = v));
            const tonemap = document.createElement("input");
            tonemap.type = "checkbox";
            tonemap.checked = settings.tonemap;
            tonemap.addEventListener("change", () => (settings.tonemap = tonemap.checked));
            row("Tonemap", tonemap);
        }
        if (options.panel)
            buildPanel(options.panel);
        function buildDistanceField() {
            pass(jfaSeedProg, jfa.write, { uScene: scene });
            jfa.swap();
            for (let jump = 2 ** Math.ceil(Math.log2(Math.max(scene.w, scene.h))) / 2; jump >= 1; jump /= 2) {
                pass(jfaStepProg, jfa.write, { uPrev: jfa.read, uStep: jump });
                jfa.swap();
            }
            pass(distProg, dist, { uJfa: jfa.read });
        }
        function buildCascades() {
            for (let i = cascadeCount - 1; i >= 0; i--) {
                pass(cascadeProg, cascades.write, {
                    uScene: scene,
                    uDist: dist,
                    uUpper: cascades.read,
                    uSize: [scene.w, scene.h],
                    uProbes0: probes0,
                    uCascade: i,
                    uCascadeCount: cascadeCount,
                    uSpacing0: settings.spacing,
                    uInterval0: settings.interval,
                    uRaysSide0: Math.sqrt(settings.rays),
                });
                cascades.swap();
            }
        }
        let raf = 0;
        function frame() {
            resize();
            const size = [scene.w, scene.h];
            for (const s of pending.splice(0))
                stroke(s.from, s.to, s.radius, s.color);
            pass(sceneProg, scene, { uPaint: paint });
            buildDistanceField();
            buildCascades();
            pass(compositeProg, hdr, {
                uCascade0: cascades.read,
                uScene: scene,
                uSize: size,
                uProbes0: probes0,
                uSpacing0: settings.spacing,
                uRaysSide0: Math.sqrt(settings.rays),
            });
            pass(tonemapProg, null, { uHdr: hdr, uExposure: settings.exposure, uTonemap: settings.tonemap ? 1 : 0 });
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
            gl.getExtension("WEBGL_lose_context")?.loseContext();
        };
    }
    RadianceCascades.start = start;
})(RadianceCascades || (RadianceCascades = {}));
