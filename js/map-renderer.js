"use strict";
var SubwayMap;
(function (SubwayMap) {
    const VIEW_GLSL = `
uniform vec2 uRes;
uniform vec3 uView;
vec2 toPx(vec2 world) { return (world - uView.xy) * uView.z + uRes * 0.5; }
vec4 toClip(vec2 px) { return vec4(px / uRes * 2.0 - 1.0, 0.0, 1.0); }
`;
    const LINE_VS = `#version 300 es
layout(location = 0) in vec2 aCorner;   
layout(location = 1) in vec4 aSeg;      
layout(location = 2) in vec4 aColor;
layout(location = 3) in float aStart;   
layout(location = 4) in vec3 aTime;      
${VIEW_GLSL}
uniform float uWidth;                   
uniform float uTime;                    
uniform float uFade;                   
out vec2 vLocal;                       
out float vLen;
out float vDash;                        
out vec4 vColor;
out vec2 vWorld;
out float vFade;
void main() {
  vec2 sa = aSeg.xy, sb = aSeg.zw;
  vFade = 1.0;
  if (aTime.y > aTime.x) {
    if (uTime <= aTime.x) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    sb = mix(sa, sb, clamp((uTime - aTime.x) / (aTime.y - aTime.x), 0.0, 1.0));
    vFade = clamp(1.0 - (uTime - aTime.z) / uFade, 0.0, 1.0);
  }
  vec2 a = toPx(sa), b = toPx(sb);
  vec2 d = b - a;
  float len = length(d);
  vec2 dir = len > 0.0 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float r = uWidth * 0.5 + 1.0;          
  float along = mix(-r, len + r, aCorner.x * 0.5 + 0.5);
  float across = aCorner.y * r;
  vLocal = vec2(along, across);
  vLen = len;
  vDash = aStart * uView.z + along;
  vColor = aColor;
  vec2 px = a + dir * along + nrm * across;
  vWorld = (px - uRes * 0.5) / uView.z + uView.xy;
  gl_Position = toClip(px);
}`;
    const LINE_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in float vLen;
in float vDash;
in vec4 vColor;
in vec2 vWorld;
in float vFade;
uniform float uWidth;
uniform vec2 uDash;                      
uniform vec4 uClip;                     
out vec4 outColor;
void main() {
  if (uClip.z > uClip.x && (any(lessThan(vWorld, uClip.xy)) || any(greaterThan(vWorld, uClip.zw)))) discard;
  float d = length(vec2(vLocal.x - clamp(vLocal.x, 0.0, vLen), vLocal.y));
  if (uDash.x > 0.0) {
    float p = mod(vDash, uDash.x + uDash.y);
    float out_ = p > uDash.x ? min(p - uDash.x, uDash.x + uDash.y - p) : 0.0;
    d = max(d, length(vec2(out_, vLocal.y)));
  }
  float a = clamp(uWidth * 0.5 - d + 0.5, 0.0, 1.0) * vFade;
  if (a <= 0.0) discard;
  outColor = vec4(vColor.rgb, vColor.a * a);
}`;
    const CIRCLE_VS = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec2 aPos;       
layout(location = 2) in vec4 aColor;     
layout(location = 3) in float aAngle;   
${VIEW_GLSL}
uniform float uSize;                    
out vec2 vLocal;                         
out vec4 vColor;
void main() {
  vLocal = aCorner * (uSize * 0.5 + 1.0);
  vColor = aColor;
  float c = cos(aAngle), s = sin(aAngle);
  gl_Position = toClip(toPx(aPos) + vec2(c * vLocal.x + s * vLocal.y, c * vLocal.y - s * vLocal.x));
}`;
    const CIRCLE_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec4 vColor;
uniform float uSize;
uniform float uOutline;                  
uniform float uShape;                  
uniform vec4 uOutlineColor;
out vec4 outColor;

float sdTriangle(vec2 p, float r) {
  const float k = 1.7320508;
  p.x = abs(p.x) - r;
  p.y = p.y + r / k;
  if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
  p.x -= clamp(p.x, -2.0 * r, 0.0);
  return -length(p) * sign(p.y);
}

void main() {
  float r = uSize * 0.5;
  float sd = uShape < 0.5 ? length(vLocal) - r
           : uShape < 1.5 ? max(abs(vLocal.x), abs(vLocal.y)) - r
           : sdTriangle(vLocal, r);
  float a = clamp(0.5 - sd, 0.0, 1.0);
  if (a <= 0.0) discard;
  float fill = clamp(0.5 - uOutline - sd, 0.0, 1.0);
  vec4 c = mix(vec4(uOutlineColor.rgb, uOutlineColor.a * vColor.a), vColor, fill);
  outColor = vec4(c.rgb, c.a * a);
}`;
    const PLANE_VS = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec2 aPos;      
layout(location = 2) in vec4 aColor;
layout(location = 3) in float aAngle;    
${VIEW_GLSL}
uniform float uSize;                    
out vec2 vUv;
out vec4 vColor;
void main() {
  vec2 local = aCorner * uSize * 0.5;
  vUv = vec2(aCorner.x, -aCorner.y) * 0.5 + 0.5; 
  vColor = aColor;
  float c = cos(aAngle), s = sin(aAngle);
  gl_Position = toClip(toPx(aPos) + vec2(c * local.x + s * local.y, c * local.y - s * local.x));
}`;
    const PLANE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in vec4 vColor;
uniform sampler2D uIcon;
out vec4 outColor;
void main() {
  float a = texture(uIcon, vUv).a * vColor.a;
  if (a <= 0.0) discard;
  outColor = vec4(vColor.rgb, a);
}`;
    const RECT_VS = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aRect;      
${VIEW_GLSL}
uniform float uDpr;
uniform float uOffsetX;                 
void main() {
  vec2 size = aRect.zw * uDpr;
  vec2 origin = toPx(aRect.xy) + vec2(uOffsetX * uDpr, -size.y * 0.5);
  gl_Position = toClip(origin + (aCorner * 0.5 + 0.5) * size);
}`;
    const RECT_FS = `#version 300 es
precision highp float;
uniform vec4 uColor;
out vec4 outColor;
void main() { outColor = uColor; }`;
    const FULLSCREEN_VS = `#version 300 es
layout(location = 0) in vec2 aCorner;
void main() { gl_Position = vec4(aCorner, 0.0, 1.0); }`;
    const LAND_VS = `#version 300 es
layout(location = 0) in vec2 aPos;       // world
${VIEW_GLSL}
void main() { gl_Position = toClip(toPx(aPos)); }`;
    function compile(gl, vs, fs) {
        const prog = gl.createProgram();
        for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
            const sh = gl.createShader(type);
            gl.shaderSource(sh, src);
            gl.compileShader(sh);
            if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
                throw new Error(gl.getShaderInfoLog(sh) ?? "shader compile failed");
            gl.attachShader(prog, sh);
        }
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
            throw new Error(gl.getProgramInfoLog(prog) ?? "program link failed");
        return prog;
    }
    function uniforms(gl, prog, names) {
        return Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(prog, n)]));
    }
    const rgbaf = (c) => [c[0] / 255, c[1] / 255, c[2] / 255, c[3] / 255];
    class Renderer {
        constructor(canvas) {
            this.canvas = canvas;
            this.counts = { segments: 0, busSegments: 0, busStops: 0, stations: 0, landFan: 0, trails: 0 };
            this.trailTime = 0;
            this.flightBox = null;
            this.view = [0, 0, 1];
            this.dpr = 1;
            this.background = [19, 17, 24, 255];
            this.landColor = [33, 32, 40, 255];
            this.dim = null;
            this.stationColor = [255, 255, 255, 255];
            this.busStopColor = [200, 196, 214, 200];
            this.stationOutline = [20, 20, 24, 255];
            this.trainOutline = [255, 255, 255, 255];
            this.labelColor = [255, 255, 255, 40];
            this.showLabels = SubwayMap.SHOW_LABELS;
            const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, stencil: true });
            if (!gl)
                throw new Error("WebGL2 not available");
            this.gl = gl;
            const landBuf = this.buffer(new Float32Array(0), gl.STATIC_DRAW);
            const landVao = gl.createVertexArray();
            gl.bindVertexArray(landVao);
            gl.bindBuffer(gl.ARRAY_BUFFER, landBuf);
            gl.enableVertexAttribArray(0);
            gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
            gl.bindVertexArray(null);
            const landProg = compile(gl, LAND_VS, RECT_FS);
            this.land = { prog: landProg, u: uniforms(gl, landProg, ["uRes", "uView", "uColor"]), vao: landVao, buf: landBuf };
            const quad = this.buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
            const withQuad = (setup) => {
                const vao = gl.createVertexArray();
                gl.bindVertexArray(vao);
                gl.bindBuffer(gl.ARRAY_BUFFER, quad);
                gl.enableVertexAttribArray(0);
                gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
                setup();
                gl.bindVertexArray(null);
                return vao;
            };
            const instanced = (loc, buf, size, type, normalized) => {
                gl.bindBuffer(gl.ARRAY_BUFFER, buf);
                gl.enableVertexAttribArray(loc);
                gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
                gl.vertexAttribDivisor(loc, 1);
            };
            const view = ["uRes", "uView"];
            const seg = this.buffer(new Float32Array(0), gl.STATIC_DRAW);
            const segColor = this.buffer(new Uint8Array(0), gl.STATIC_DRAW);
            this.line = {
                prog: compile(gl, LINE_VS, LINE_FS),
                u: {},
                vao: withQuad(() => {
                    instanced(1, seg, 4, gl.FLOAT, false);
                    instanced(2, segColor, 4, gl.UNSIGNED_BYTE, true);
                }),
                seg,
                color: segColor,
            };
            this.line.u = uniforms(gl, this.line.prog, [...view, "uWidth", "uDash", "uTime", "uFade", "uClip"]);
            const trailSeg = this.buffer(new Float32Array(0), gl.DYNAMIC_DRAW);
            const trailColor = this.buffer(new Uint8Array(0), gl.DYNAMIC_DRAW);
            const trailTime = this.buffer(new Float32Array(0), gl.DYNAMIC_DRAW);
            this.trail = {
                vao: withQuad(() => {
                    instanced(1, trailSeg, 4, gl.FLOAT, false);
                    instanced(2, trailColor, 4, gl.UNSIGNED_BYTE, true);
                    instanced(4, trailTime, 3, gl.FLOAT, false);
                }),
                seg: trailSeg,
                color: trailColor,
                time: trailTime,
            };
            const busSeg = this.buffer(new Float32Array(0), gl.STATIC_DRAW);
            const busColor = this.buffer(new Uint8Array(0), gl.STATIC_DRAW);
            const busStart = this.buffer(new Float32Array(0), gl.STATIC_DRAW);
            this.busLine = {
                vao: withQuad(() => {
                    instanced(1, busSeg, 4, gl.FLOAT, false);
                    instanced(2, busColor, 4, gl.UNSIGNED_BYTE, true);
                    instanced(3, busStart, 1, gl.FLOAT, false);
                }),
                seg: busSeg,
                color: busColor,
                start: busStart,
            };
            const circleProg = compile(gl, CIRCLE_VS, CIRCLE_FS);
            this.circle = { prog: circleProg, u: uniforms(gl, circleProg, [...view, "uSize", "uOutline", "uOutlineColor", "uShape"]) };
            this.stationBuf = this.buffer(new Float32Array(0), gl.STATIC_DRAW);
            this.stationVao = withQuad(() => instanced(1, this.stationBuf, 2, gl.FLOAT, false)); // attr 2 left disabled -> constant
            const markerLayer = () => {
                const pos = this.buffer(new Float32Array(0), gl.DYNAMIC_DRAW);
                const color = this.buffer(new Uint8Array(0), gl.DYNAMIC_DRAW);
                const vao = withQuad(() => {
                    instanced(1, pos, 2, gl.FLOAT, false);
                    instanced(2, color, 4, gl.UNSIGNED_BYTE, true);
                });
                return { vao, pos, color, capacity: 0, count: 0 };
            };
            this.trainLayer = markerLayer();
            this.busLayer = markerLayer();
            const planeAngle = this.buffer(new Float32Array(0), gl.DYNAMIC_DRAW);
            this.planeLayer = { ...markerLayer(), angle: planeAngle };
            gl.bindVertexArray(this.planeLayer.vao);
            instanced(3, planeAngle, 1, gl.FLOAT, false);
            gl.bindVertexArray(null);
            const planeProg = compile(gl, PLANE_VS, PLANE_FS);
            this.planeIcon = { prog: planeProg, u: uniforms(gl, planeProg, [...view, "uSize", "uIcon"]), tex: null };
            this.busStopBuf = this.buffer(new Float32Array(0), gl.STATIC_DRAW);
            this.busStopVao = withQuad(() => instanced(1, this.busStopBuf, 2, gl.FLOAT, false));
            const rects = this.buffer(new Float32Array(0), gl.STATIC_DRAW);
            const rectProg = compile(gl, RECT_VS, RECT_FS);
            this.rect = {
                prog: rectProg,
                u: uniforms(gl, rectProg, [...view, "uDpr", "uOffsetX", "uColor"]),
                vao: withQuad(() => instanced(1, rects, 4, gl.FLOAT, false)),
                rects,
            };
            const dimProg = compile(gl, FULLSCREEN_VS, RECT_FS);
            this.dimProg = { prog: dimProg, u: uniforms(gl, dimProg, ["uColor"]), vao: withQuad(() => { }) };
        }
        buffer(data, usage) {
            const gl = this.gl;
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, data, usage);
            return buf;
        }
        upload(buf, data, usage = this.gl.STATIC_DRAW) {
            this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buf);
            this.gl.bufferData(this.gl.ARRAY_BUFFER, data, usage);
        }
        setGeometry(geo) {
            this.upload(this.line.seg, geo.segments);
            this.upload(this.line.color, geo.segmentColors);
            this.upload(this.stationBuf, geo.stations);
            this.upload(this.rect.rects, geo.labels);
            this.counts.segments = geo.segmentCount;
            this.counts.stations = geo.stationCount;
        }
        setLand(mesh) {
            this.upload(this.land.buf, mesh.vertices);
            this.counts.landFan = mesh.fanVertices;
        }
        setBusStops(stops) {
            this.upload(this.busStopBuf, stops);
            this.counts.busStops = stops.length / 2;
        }
        setBusLines(lines) {
            this.upload(this.busLine.seg, lines.segments);
            this.upload(this.busLine.color, lines.colors);
            this.upload(this.busLine.start, lines.starts);
            this.counts.busSegments = lines.count;
        }
        setTrains(buf) {
            this.setMarkers(this.trainLayer, buf);
        }
        setBuses(buf) {
            this.setMarkers(this.busLayer, buf);
        }
        setTrails(trails) {
            const gl = this.gl;
            this.upload(this.trail.seg, trails.segments, gl.DYNAMIC_DRAW);
            this.upload(this.trail.color, trails.colors, gl.DYNAMIC_DRAW);
            this.upload(this.trail.time, trails.times, gl.DYNAMIC_DRAW);
            this.counts.trails = trails.count;
        }
        setPlaneIcon(image) {
            const gl = this.gl;
            const tex = this.planeIcon.tex ?? gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            gl.generateMipmap(gl.TEXTURE_2D); // drawn much smaller than the image: keep it smooth
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            this.planeIcon.tex = tex;
        }
        setPlanes(buf) {
            const grew = buf.positions.length > this.planeLayer.capacity;
            this.setMarkers(this.planeLayer, buf);
            const gl = this.gl;
            if (grew)
                this.upload(this.planeLayer.angle, buf.angles, gl.DYNAMIC_DRAW);
            else {
                gl.bindBuffer(gl.ARRAY_BUFFER, this.planeLayer.angle);
                gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.angles, 0, buf.count);
            }
        }
        setMarkers(layer, buf) {
            const gl = this.gl;
            if (buf.positions.length > layer.capacity) {
                this.upload(layer.pos, buf.positions, gl.DYNAMIC_DRAW);
                this.upload(layer.color, buf.colors, gl.DYNAMIC_DRAW);
                layer.capacity = buf.positions.length;
            }
            else {
                gl.bindBuffer(gl.ARRAY_BUFFER, layer.pos);
                gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.positions, 0, buf.count * 2);
                gl.bindBuffer(gl.ARRAY_BUFFER, layer.color);
                gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.colors, 0, buf.count * 4);
            }
            layer.count = buf.count;
        }
        /** Matches the canvas resolution to its CSS size */
        resize() {
            this.dpr = window.devicePixelRatio || 1;
            const w = Math.round(this.canvas.clientWidth * this.dpr);
            const h = Math.round(this.canvas.clientHeight * this.dpr);
            if (this.canvas.width === w && this.canvas.height === h)
                return false;
            const oldMin = Math.min(this.canvas.width, this.canvas.height);
            if (oldMin > 0)
                this.view[2] *= Math.min(w, h) / oldMin;
            this.canvas.width = w;
            this.canvas.height = h;
            return true;
        }
        screenToWorld(x, y) {
            const px = x * this.dpr - this.canvas.width / 2;
            const py = this.canvas.height / 2 - y * this.dpr;
            return [this.view[0] + px / this.view[2], this.view[1] + py / this.view[2]];
        }
        zoomAt(x, y, factor) {
            const before = this.screenToWorld(x, y);
            const min = Math.min(this.canvas.width, this.canvas.height);
            this.view[2] = Math.min(min / SubwayMap.MIN_SPAN_KM, Math.max(min / SubwayMap.MAX_SPAN_KM, this.view[2] * factor));
            const after = this.screenToWorld(x, y);
            this.view[0] += before[0] - after[0];
            this.view[1] += before[1] - after[1];
        }
        panBy(dx, dy) {
            this.view[0] -= (dx * this.dpr) / this.view[2];
            this.view[1] += (dy * this.dpr) / this.view[2];
        }
        fit(bounds, margin = 0.05) {
            const w = this.canvas.width, h = this.canvas.height;
            const bw = Math.max(1e-6, bounds[2] - bounds[0]);
            const bh = Math.max(1e-6, bounds[3] - bounds[1]);
            const scale = Math.min(w / bw, h / bh) * (1 - margin * 2);
            this.view = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2, scale];
        }
        focus(x, y, spanKm) {
            this.view = [x, y, Math.min(this.canvas.width, this.canvas.height) / spanKm];
        }
        draw() {
            const gl = this.gl;
            const res = [this.canvas.width, this.canvas.height];
            const dpr = this.dpr;
            const setView = (u) => {
                gl.uniform2f(u.uRes, res[0], res[1]);
                gl.uniform3f(u.uView, ...this.view);
            };
            gl.viewport(0, 0, res[0], res[1]);
            gl.clearColor(...rgbaf(this.background));
            gl.clearStencil(0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            // land
            if (this.counts.landFan) {
                gl.useProgram(this.land.prog);
                setView(this.land.u);
                gl.uniform4f(this.land.u.uColor, ...rgbaf(this.landColor));
                gl.bindVertexArray(this.land.vao);
                gl.enable(gl.STENCIL_TEST);
                gl.stencilMask(1);
                gl.colorMask(false, false, false, false);
                gl.stencilFunc(gl.ALWAYS, 0, 1);
                gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
                gl.drawArrays(gl.TRIANGLES, 0, this.counts.landFan);
                gl.colorMask(true, true, true, true);
                gl.stencilFunc(gl.EQUAL, 1, 1);
                gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
                gl.drawArrays(gl.TRIANGLES, this.counts.landFan, 6);
                gl.disable(gl.STENCIL_TEST);
            }
            // bus routes
            gl.useProgram(this.line.prog);
            setView(this.line.u);
            gl.uniform4f(this.line.u.uClip, 0, 0, 0, 0);
            if (this.counts.busSegments) {
                gl.uniform1f(this.line.u.uWidth, SubwayMap.BUS_LINE_WIDTH * dpr);
                gl.uniform2f(this.line.u.uDash, SubwayMap.BUS_DASH[0] * dpr, SubwayMap.BUS_DASH[1] * dpr);
                gl.bindVertexArray(this.busLine.vao);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.counts.busSegments);
            }
            gl.uniform1f(this.line.u.uWidth, SubwayMap.LINE_WIDTH * dpr);
            gl.uniform2f(this.line.u.uDash, 0, 0);
            gl.bindVertexArray(this.line.vao);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.counts.segments);
            // flight trails
            if (this.counts.trails && this.flightBox) {
                gl.uniform1f(this.line.u.uWidth, SubwayMap.FLIGHT_TRAIL_WIDTH * dpr);
                gl.uniform1f(this.line.u.uTime, this.trailTime);
                gl.uniform1f(this.line.u.uFade, SubwayMap.FLIGHT_FADE_SECONDS);
                gl.uniform4f(this.line.u.uClip, ...this.flightBox);
                gl.bindVertexArray(this.trail.vao);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.counts.trails);
            }
            // labels (unused rn, TODO)
            if (this.showLabels) {
                gl.useProgram(this.rect.prog);
                setView(this.rect.u);
                gl.uniform1f(this.rect.u.uDpr, dpr);
                gl.uniform1f(this.rect.u.uOffsetX, SubwayMap.STATION_SIZE / 2 + SubwayMap.LABEL_GAP);
                gl.uniform4f(this.rect.u.uColor, ...rgbaf(this.labelColor));
                gl.bindVertexArray(this.rect.vao);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.counts.stations);
            }
            // icons like bus stops, train stations, trains, and buses
            gl.useProgram(this.circle.prog);
            setView(this.circle.u);
            if (this.counts.busStops) {
                gl.uniform1f(this.circle.u.uShape, 1);
                gl.uniform1f(this.circle.u.uOutline, 0);
                gl.uniform1f(this.circle.u.uSize, SubwayMap.BUS_STOP_SIZE * dpr);
                gl.bindVertexArray(this.busStopVao);
                gl.vertexAttrib4f(2, ...rgbaf(this.busStopColor));
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.counts.busStops);
            }
            if (this.busLayer.count) {
                gl.uniform1f(this.circle.u.uShape, 0);
                gl.uniform1f(this.circle.u.uOutline, 0);
                gl.uniform1f(this.circle.u.uSize, SubwayMap.BUS_SIZE * dpr);
                gl.bindVertexArray(this.busLayer.vao);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.busLayer.count);
            }
            gl.uniform1f(this.circle.u.uOutline, SubwayMap.CIRCLE_OUTLINE * dpr);
            gl.uniform1f(this.circle.u.uShape, 1);
            gl.uniform1f(this.circle.u.uSize, SubwayMap.STATION_SIZE * dpr);
            gl.uniform4f(this.circle.u.uOutlineColor, ...rgbaf(this.stationOutline));
            gl.bindVertexArray(this.stationVao);
            gl.vertexAttrib4f(2, ...rgbaf(this.stationColor));
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.counts.stations);
            if (this.trainLayer.count) {
                gl.uniform1f(this.circle.u.uShape, 0);
                gl.uniform1f(this.circle.u.uSize, SubwayMap.TRAIN_SIZE * dpr);
                gl.uniform4f(this.circle.u.uOutlineColor, ...rgbaf(this.trainOutline));
                gl.bindVertexArray(this.trainLayer.vao);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.trainLayer.count);
            }
            // planes
            if (this.planeLayer.count && this.planeIcon.tex) {
                gl.useProgram(this.planeIcon.prog);
                setView(this.planeIcon.u);
                gl.uniform1f(this.planeIcon.u.uSize, SubwayMap.PLANE_SIZE * dpr);
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, this.planeIcon.tex);
                gl.uniform1i(this.planeIcon.u.uIcon, 0);
                gl.bindVertexArray(this.planeLayer.vao);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.planeLayer.count);
            }
            else if (this.planeLayer.count) {
                gl.uniform1f(this.circle.u.uShape, 2);
                gl.uniform1f(this.circle.u.uOutline, 0);
                gl.uniform1f(this.circle.u.uSize, SubwayMap.PLANE_SIZE * dpr);
                gl.uniform4f(this.circle.u.uOutlineColor, 0, 0, 0, 0);
                gl.bindVertexArray(this.planeLayer.vao);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.planeLayer.count);
            }
            // dim 
            if (this.dim && this.dim.amount > 0) {
                gl.useProgram(this.dimProg.prog);
                const [r, g, b] = rgbaf(this.dim.color);
                gl.uniform4f(this.dimProg.u.uColor, r, g, b, this.dim.amount);
                gl.bindVertexArray(this.dimProg.vao);
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            }
            gl.bindVertexArray(null);
        }
    }
    SubwayMap.Renderer = Renderer;
})(SubwayMap || (SubwayMap = {}));
