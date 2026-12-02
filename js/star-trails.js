"use strict";
var StarTrails;
(function (StarTrails) {
    const SCRIPT_URL = document.currentScript?.src ?? location.href;
    const DEG = Math.PI / 180;
    const SIDEREAL_DEG_PER_HOUR = 15.041;
    const VERTEX_BUDGET = 12000000;
    const STAR_BYTES = 12;
    const PROJECTIONS = ["Rectilinear (normal lens)", "Stereographic", "Fisheye (equidistant)", "Fisheye (equisolid)", "Orthographic", "Panorama"];
    const MAX_FOV = [150, 330, 360, 360, 180, 360];
    const GROUPS = [
        { title: "Sky", open: true, items: [
                { key: "latitude", label: "Latitude", min: -90, max: 90, step: 0.1, value: 0, unit: "°", digits: 1 },
                { key: "time", label: "Sidereal time", min: 0, max: 24, step: 0.01, value: 6.78, unit: "h", digits: 2 },
                { key: "speed", label: "Speed", min: 0, max: 1, step: 0.01, value: 0.05, unit: "h/s", digits: 2 },
                { key: "exposure", label: "Exposure", min: 0, max: 24, step: 0.05, value: 0.9, unit: "h", digits: 2 },
                { key: "magLimit", label: "Faintest star", min: 1, max: 8.5, step: 0.1, value: 8.5, digits: 1 },
            ] },
        { title: "Camera", open: true, items: [
                "projection",
                { key: "fov", label: "Field of view", min: 5, max: 360, step: 1, value: 150, unit: "°" },
                { key: "heading", label: "Heading", min: 0, max: 360, step: 0.5, value: 32.6, unit: "°", digits: 1 },
                { key: "tilt", label: "Tilt", min: -90, max: 90, step: 0.5, value: 35.3, unit: "°", digits: 1 },
                { key: "roll", label: "Roll", min: -180, max: 180, step: 0.5, value: -90, unit: "°", digits: 1 },
                { key: "vignette", label: "Vignette", min: 0, max: 1, step: 0.01, value: 1, digits: 2 },
            ] },
        { title: "Trails", open: true, items: [
                { key: "brightness", label: "Brightness", min: -4, max: 4, step: 0.1, value: -0.3, unit: " EV", digits: 1 },
                { key: "size", label: "Line width", min: 0.3, max: 4, step: 0.05, value: 1.55, unit: "px", digits: 2 },
                { key: "sizePow", label: "Bright star width", min: 0, max: 0.5, step: 0.01, value: 0.19, digits: 2 },
                { key: "glow", label: "Glow", min: 0, max: 1, step: 0.01, value: 0.78, digits: 2 },
                { key: "saturation", label: "Star colour", min: 0, max: 2, step: 0.01, value: 2, digits: 2 },
                { key: "fade", label: "Fade in / out", min: -1, max: 1, step: 0.01, value: 1, digits: 2 },
                { key: "dot", label: "End star", min: 0, max: 3, step: 0.05, value: 1.4, digits: 2 },
            ] },
    ];
    const sliders = GROUPS.flatMap((g) => g.items).filter((i) => typeof i !== "string");
    const defaults = () => ({
        ...Object.fromEntries(sliders.map((s) => [s.key, s.value])),
        projection: 0,
    });
    const PROJECT_GLSL = `
uniform int uProj;
uniform float uF;
vec3 project(vec3 d) {
  if (uProj == 5) return vec3(uF * atan(d.x, d.z), uF * asin(clamp(d.y, -1.0, 1.0)), 1.0);
  float len = length(d.xy);
  vec2 dir = len > 1e-9 ? d.xy / len : vec2(0.0);
  float th = atan(len, d.z);
  float r;
  float ok = 1.0;
  if (uProj == 0) {
    if (d.z < 0.02) return vec3(0.0);
    r = len / d.z;
  } else if (uProj == 1) {
    if (th > 3.0) ok = 0.0;
    r = 2.0 * tan(th * 0.5);
  } else if (uProj == 2) {
    r = th;
  } else if (uProj == 3) {
    r = 2.0 * sin(th * 0.5);
  } else {
    if (d.z < 0.0) ok = 0.0;
    r = len;
  }
  return vec3(dir * r * uF, ok);
}
vec4 unproject(vec2 p) {
  vec2 q = p / uF;
  if (uProj == 5) {
    if (abs(q.x) > 3.14159265 || abs(q.y) > 1.5707963) return vec4(0.0, 0.0, 1.0, 0.0);
    return vec4(cos(q.y) * sin(q.x), sin(q.y), cos(q.y) * cos(q.x), 1.0);
  }
  if (uProj == 0) return vec4(normalize(vec3(q, 1.0)), 1.0);
  float r = length(q);
  float th;
  float ok = 1.0;
  if (uProj == 1) th = 2.0 * atan(r * 0.5);
  else if (uProj == 2) { th = min(r, 3.14159265); ok = step(r, 3.14159265); }
  else if (uProj == 3) { th = 2.0 * asin(min(r * 0.5, 1.0)); ok = step(r, 2.0); }
  else { th = asin(min(r, 1.0)); ok = step(r, 1.0); }
  vec2 dir = r > 1e-9 ? q / r : vec2(0.0);
  return vec4(dir * sin(th), cos(th), ok);
}
`;
    const TRAIL_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec2 aRaDec;
layout(location = 1) in vec2 aMagBv;
uniform mat3 uHoriz;
uniform mat3 uCam;
uniform float uStart;
uniform float uSpan;
uniform int uSeg;
uniform vec2 uRes;
uniform float uSize;
uniform float uSizePow;
uniform float uGain;
uniform float uGlow;
uniform float uSat;
out vec2 vLocal;
out float vHalf;
out float vExt;
out float vT;
out float vValid;
out vec3 vColor;
${PROJECT_GLSL}
vec3 star;

vec3 skyAt(float t) {
  float a = uStart + t * uSpan;
  float c = cos(a);
  float s = sin(a);
  return uCam * (uHoriz * vec3(c * star.x + s * star.y, c * star.y - s * star.x, star.z));
}

vec3 planck(float T) {
  vec3 l = vec3(0.61, 0.55, 0.465);
  return 1.0 / (l * l * l * l * l * (exp(14388.0 / (l * T)) - 1.0));
}

vec3 starColor(float bv) {
  bv = clamp(bv, -0.4, 2.5);
  float T = 4600.0 * (1.0 / (0.92 * bv + 1.7) + 1.0 / (0.92 * bv + 0.62));
  vec3 c = planck(T) / planck(6500.0);
  c /= dot(c, vec3(0.2126, 0.7152, 0.0722));
  return max(mix(vec3(1.0), c, uSat), 0.0);
}

void main() {
  star = vec3(cos(aRaDec.y) * cos(aRaDec.x), cos(aRaDec.y) * sin(aRaDec.x), sin(aRaDec.y));
  int k = gl_VertexID >> 1;
  float side = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
  float dt = 1.0 / float(uSeg);
  float t = float(clamp(k - 1, 0, uSeg)) * dt;
  vec3 p = project(skyAt(t));
  vec3 pa = project(skyAt(max(t - dt, 0.0)));
  vec3 pb = project(skyAt(min(t + dt, 1.0)));
  float valid = p.z * pa.z * pb.z;
  if (uProj != 0 && uProj != 4 && max(distance(p.xy, pa.xy), distance(p.xy, pb.xy)) > 0.5 * uF) valid = 0.0;
  vec2 dir = pb.xy - pa.xy;
  dir = dot(dir, dir) > 1e-8 ? normalize(dir) : vec2(1.0, 0.0);

  float flux = exp2(-1.3287712 * (aMagBv.x * 0.001 - 6.0));
  float w = clamp(uSize * pow(flux, uSizePow), 0.2, 60.0);
  float cover = min(w, 1.0);
  float hw = 0.5 * max(w, 1.0);
  float ext = hw * (1.0 + 3.0 * uGlow) + 1.0;
  vec2 off = vec2(-dir.y, dir.x) * side * ext;
  float along = 0.0;
  if (k == 0) {
    off -= dir * ext;
    along = -ext;
  } else if (k == uSeg + 2) {
    off += dir * ext;
    along = ext;
  }
  gl_Position = vec4((p.xy + off) / (0.5 * uRes), 0.0, 1.0);
  vLocal = vec2(side * ext, along);
  vHalf = hw;
  vExt = ext;
  vT = t;
  vValid = valid > 0.5 ? 1.0 : -1000.0;
  vColor = starColor(aMagBv.y * 0.001) * flux * uGain * cover;
}
`;
    const TRAIL_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in float vHalf;
in float vExt;
in float vT;
in float vValid;
in vec3 vColor;
uniform float uFade;
uniform float uGlow;
out vec4 outColor;

void main() {
  if (vValid < 0.999) discard;
  float r = length(vLocal);
  float core = clamp(vHalf + 0.5 - r, 0.0, 1.0);
  float g = min(r / vExt, 1.0);
  float glow = uGlow * 0.4 * exp(-4.0 * g * g) * (1.0 - g);
  float b = uFade >= 0.0 ? 1.0 - uFade * (1.0 - vT) : 1.0 + uFade * vT;
  outColor = vec4(vColor * (core + glow) * b, 1.0);
}
`;
    const COMP_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;
    const COMP_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTrails;
uniform vec2 uRes;
uniform float uVignette;
uniform vec4 uDim;
out vec4 outColor;
${PROJECT_GLSL}

void main() {
  vec4 u = unproject((vUv - 0.5) * uRes);
  vec3 col = (1.0 - exp(-(vec3(0.006, 0.008, 0.016) + texture(uTrails, vUv).rgb))) * u.w;
  vec2 n = (vUv - 0.5) * 2.0;
  col *= 1.0 - uVignette * 0.35 * dot(n, n);
  col = pow(max(col, 0.0), vec3(1.0 / 2.2));
  outColor = vec4(mix(col, uDim.rgb, uDim.a), 1.0);
}
`;
    async function start(canvas, options = {}) {
        const { panel = null, interactive = true } = options;
        let dim = options.dim ?? null;
        const autoplay = options.autoplay ?? !matchMedia("(prefers-reduced-motion: reduce)").matches;
        const s = { ...defaults(), ...options.settings };
        const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
        if (!gl)
            throw new Error("WebGL2 is not available");
        const floatTargets = !!gl.getExtension("EXT_color_buffer_float");
        function program(vs, fs) {
            const p = gl.createProgram();
            for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
                const sh = gl.createShader(type);
                gl.shaderSource(sh, src);
                gl.compileShader(sh);
                if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
                    throw new Error(gl.getShaderInfoLog(sh) ?? "shader error");
                gl.attachShader(p, sh);
            }
            gl.linkProgram(p);
            if (!gl.getProgramParameter(p, gl.LINK_STATUS))
                throw new Error(gl.getProgramInfoLog(p) ?? "link error");
            return p;
        }
        function uniforms(p) {
            const cache = new Map();
            const loc = (name) => {
                if (!cache.has(name))
                    cache.set(name, gl.getUniformLocation(p, name));
                return cache.get(name);
            };
            return {
                f: (name, ...v) => gl[`uniform${v.length}f`](loc(name), ...v),
                i: (name, v) => gl.uniform1i(loc(name), v),
                m3: (name, m) => gl.uniformMatrix3fv(loc(name), false, m),
            };
        }
        const trailProg = program(TRAIL_VS, TRAIL_FS);
        const compProg = program(COMP_VS, COMP_FS);
        const tu = uniforms(trailProg);
        const cu = uniforms(compProg);
        const starVao = gl.createVertexArray();
        const emptyVao = gl.createVertexArray();
        let mags = new Float32Array(0);
        const trailTex = gl.createTexture();
        const fbo = gl.createFramebuffer();
        let fboW = 0;
        let fboH = 0;
        function sizeTargets(w, h) {
            if (w === fboW && h === fboH)
                return;
            fboW = w;
            fboH = h;
            gl.bindTexture(gl.TEXTURE_2D, trailTex);
            if (floatTargets)
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
            else
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, trailTex, 0);
        }
        function horizonMatrix() {
            const sl = Math.sin(s.latitude * DEG);
            const cl = Math.cos(s.latitude * DEG);
            return new Float32Array([0, -sl, cl, 1, 0, 0, 0, cl, sl]);
        }
        function cameraMatrix() {
            const sa = Math.sin(s.heading * DEG), ca = Math.cos(s.heading * DEG);
            const sh = Math.sin(s.tilt * DEG), ch = Math.cos(s.tilt * DEG);
            const sr = Math.sin(s.roll * DEG), cr = Math.cos(s.roll * DEG);
            const f = [sa * ch, ca * ch, sh];
            const r0 = [ca, -sa, 0];
            const u0 = [-sa * sh, -ca * sh, ch];
            const r = r0.map((v, i) => v * cr + u0[i] * sr);
            const u = u0.map((v, i) => v * cr - r0[i] * sr);
            return new Float32Array([r[0], u[0], f[0], r[1], u[1], f[1], r[2], u[2], f[2]]);
        }
        function focal(halfW) {
            const a = (Math.min(s.fov, MAX_FOV[s.projection]) / 2) * DEG;
            switch (s.projection) {
                case 0: return halfW / Math.tan(a);
                case 1: return halfW / (2 * Math.tan(a / 2));
                case 3: return halfW / (2 * Math.sin(a / 2));
                case 4: return halfW / Math.sin(a);
                default: return halfW / a;
            }
        }
        function starCount() {
            let lo = 0, hi = mags.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (mags[mid] <= s.magLimit)
                    lo = mid + 1;
                else
                    hi = mid;
            }
            return lo;
        }
        function resize() {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
            const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
            }
            return dpr;
        }
        function render() {
            const dpr = resize();
            const W = canvas.width, H = canvas.height;
            sizeTargets(W, H);
            const cam = cameraMatrix();
            const F = focal(W / 2);
            const count = starCount();
            const spanDeg = s.exposure * SIDEREAL_DEG_PER_HOUR;
            const span = spanDeg * DEG;
            const lst = s.time * 15 * DEG;
            const seg = Math.max(2, Math.min(Math.ceil(spanDeg / 1.5), 240, Math.floor(VERTEX_BUDGET / (2 * Math.max(count, 1))) - 3));
            const gain = 0.05 * 2 ** s.brightness;
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.viewport(0, 0, W, H);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            if (count > 0) {
                gl.enable(gl.BLEND);
                gl.blendFunc(gl.ONE, gl.ONE);
                gl.useProgram(trailProg);
                gl.bindVertexArray(starVao);
                tu.m3("uHoriz", horizonMatrix());
                tu.m3("uCam", cam);
                tu.i("uProj", s.projection);
                tu.f("uF", F);
                tu.f("uRes", W, H);
                tu.f("uSizePow", s.sizePow);
                tu.f("uGlow", s.glow);
                tu.f("uSat", s.saturation);
                tu.f("uStart", lst - span / 2);
                tu.f("uSpan", span);
                tu.i("uSeg", seg);
                tu.f("uSize", s.size * dpr);
                tu.f("uGain", gain);
                tu.f("uFade", s.fade);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (seg + 3), count);
                if (s.dot > 0) {
                    tu.f("uStart", lst + span / 2);
                    tu.f("uSpan", 0);
                    tu.i("uSeg", 1);
                    tu.f("uSize", s.size * dpr * 1.6);
                    tu.f("uGain", gain * s.dot);
                    tu.f("uFade", 0);
                    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 8, count);
                }
                gl.disable(gl.BLEND);
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(0, 0, W, H);
            gl.useProgram(compProg);
            gl.bindVertexArray(emptyVao);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, trailTex);
            cu.i("uTrails", 0);
            cu.i("uProj", s.projection);
            cu.f("uF", F);
            cu.f("uRes", W, H);
            cu.f("uVignette", s.vignette);
            cu.f("uDim", ...(dim ? [dim.color[0] / 255, dim.color[1] / 255, dim.color[2] / 255, dim.amount] : [0, 0, 0, 0]));
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        let pending = 0;
        let stopped = false;
        const requestRender = () => {
            if (!pending && !stopped)
                pending = requestAnimationFrame(() => {
                    pending = 0;
                    render();
                });
        };
        const inputs = new Map();
        let projectionSelect;
        const fmt = (d, v) => `${v.toFixed(d.digits ?? 0)}${d.unit ?? ""}`;
        function syncControls() {
            for (const [key, { input, output, def }] of inputs) {
                if (key === "fov")
                    input.max = String(MAX_FOV[s.projection]);
                input.value = String(s[key]);
                output.textContent = fmt(def, s[key]);
            }
            projectionSelect.value = String(s.projection);
        }
        function set(key, v) {
            s[key] = v;
            const entry = inputs.get(key);
            if (entry) {
                entry.input.value = String(v);
                entry.output.textContent = fmt(entry.def, v);
            }
            requestRender();
        }
        let playing = false;
        let last = 0;
        let playButton = null;
        const tick = (now) => {
            if (!playing || stopped)
                return;
            if (last)
                set("time", (s.time + ((now - last) / 1000) * s.speed) % 24);
            last = now;
            requestAnimationFrame(tick);
        };
        const setPlaying = (on) => {
            playing = on;
            if (playButton) {
                playButton.textContent = playing ? "Pause" : "Play";
                playButton.setAttribute("aria-pressed", String(playing));
            }
            last = 0;
            if (playing)
                requestAnimationFrame(tick);
        };
        function buildPanel(panel) {
            const bar = document.createElement("div");
            bar.className = "st-bar";
            const button = (label, title, onClick) => {
                const b = document.createElement("button");
                b.type = "button";
                b.textContent = label;
                b.title = title;
                b.addEventListener("click", () => onClick(b));
                bar.append(b);
                return b;
            };
            playButton = button("Play", "Turn the sky", () => setPlaying(!playing));
            button("Reset", "Reset every setting", () => {
                Object.assign(s, defaults());
                syncControls();
                requestRender();
            });
            button("Hide", "Hide the controls", () => (options.onHide ? options.onHide() : document.body.classList.add("panel-hidden")));
            panel.append(bar);
            for (const group of GROUPS) {
                const details = document.createElement("details");
                details.open = group.open;
                const summary = document.createElement("summary");
                summary.textContent = group.title;
                details.append(summary);
                for (const item of group.items) {
                    const row = document.createElement("label");
                    row.className = "st-row";
                    const name = document.createElement("span");
                    if (item === "projection") {
                        name.textContent = "Projection";
                        projectionSelect = document.createElement("select");
                        PROJECTIONS.forEach((p, i) => projectionSelect.add(new Option(p, String(i))));
                        projectionSelect.addEventListener("change", () => {
                            s.projection = +projectionSelect.value;
                            s.fov = Math.min(s.fov, MAX_FOV[s.projection]);
                            syncControls();
                            requestRender();
                        });
                        row.append(name, projectionSelect);
                    }
                    else {
                        name.textContent = item.label;
                        const input = document.createElement("input");
                        input.type = "range";
                        input.min = String(item.min);
                        input.max = String(item.max);
                        input.step = String(item.step);
                        const output = document.createElement("output");
                        input.addEventListener("input", () => set(item.key, +input.value));
                        inputs.set(item.key, { input, output, def: item });
                        row.append(name, input, output);
                    }
                    details.append(row);
                }
                panel.append(details);
            }
            syncControls();
            if (options.onHide)
                return;
            document.getElementById("show-controls")?.addEventListener("click", () => document.body.classList.remove("panel-hidden"));
            if (window.innerWidth < 700)
                document.body.classList.add("panel-hidden");
        }
        function bindPointer() {
            let drag = null;
            canvas.addEventListener("pointerdown", (e) => {
                drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
                canvas.setPointerCapture(e.pointerId);
            });
            canvas.addEventListener("pointermove", (e) => {
                if (!drag || e.pointerId !== drag.id)
                    return;
                const degPerPx = Math.min(s.fov, MAX_FOV[s.projection]) / canvas.clientWidth;
                set("heading", (((s.heading - (e.clientX - drag.x) * degPerPx) % 360) + 360) % 360);
                set("tilt", Math.max(-90, Math.min(90, s.tilt + (e.clientY - drag.y) * degPerPx)));
                drag.x = e.clientX;
                drag.y = e.clientY;
            });
            const end = () => (drag = null);
            canvas.addEventListener("pointerup", end);
            canvas.addEventListener("pointercancel", end);
            canvas.addEventListener("wheel", (e) => {
                e.preventDefault();
                set("fov", Math.max(5, Math.min(MAX_FOV[s.projection], s.fov * Math.exp(e.deltaY * 0.0015))));
            }, { passive: false });
        }
        const res = await fetch(new URL("../assets/data/stars.bin", SCRIPT_URL).href);
        if (!res.ok)
            throw new Error(`stars.bin: HTTP ${res.status}`);
        const data = await res.arrayBuffer();
        const view = new DataView(data);
        mags = new Float32Array(data.byteLength / STAR_BYTES);
        for (let i = 0; i < mags.length; i++)
            mags[i] = view.getInt16(i * STAR_BYTES + 8, true) / 1000;
        gl.bindVertexArray(starVao);
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, STAR_BYTES, 0);
        gl.vertexAttribDivisor(0, 1);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.SHORT, false, STAR_BYTES, 8);
        gl.vertexAttribDivisor(1, 1);
        gl.bindVertexArray(null);
        if (panel)
            buildPanel(panel);
        if (interactive)
            bindPointer();
        const observer = new ResizeObserver(requestRender);
        observer.observe(canvas);
        render();
        setPlaying(autoplay);
        return {
            settings: s,
            setDim(next) {
                dim = next ?? null;
                requestRender();
            },
            stop() {
                stopped = true;
                playing = false;
                cancelAnimationFrame(pending);
                pending = 0;
                observer.disconnect();
                gl.getExtension("WEBGL_lose_context")?.loseContext();
            },
        };
    }
    StarTrails.start = start;
})(StarTrails || (StarTrails = {}));
