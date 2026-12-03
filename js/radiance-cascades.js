"use strict";
var RadianceCascades;
(function (RadianceCascades) {
    const LIGHT_SCALE = 0.5;
    const FULLSCREEN_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
    const SCENE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec2 uSize;
uniform vec2 uMouse;
uniform float uTime;
out vec4 outColor;
void main() {
  vec2 p = vUv * uSize;
  outColor = distance(p, uMouse) < 6.0 ? vec4(1.0, 0.8, 0.5, 1.0) : vec4(0.0);
}`;
    const DISPLAY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  outColor = vec4(texture(uTex, vUv).rgb, 1.0);
}`;
    function start(canvas) {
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
            const t = { tex, fbo, w, h };
            owned.push(t);
            return t;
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
            for (const t of owned) {
                gl.deleteTexture(t.tex);
                gl.deleteFramebuffer(t.fbo);
            }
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
        const displayProg = program(DISPLAY_FS);
        let scene;
        function allocate(w, h) {
            freeTargets();
            scene = createTarget(w, h, "rgba8", "nearest");
        }
        function resize() {
            const dpr = Math.min(devicePixelRatio || 1, 2);
            const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
            const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
            if (w === canvas.width && h === canvas.height && owned.length)
                return;
            canvas.width = w;
            canvas.height = h;
            allocate(Math.max(1, Math.round(w * LIGHT_SCALE)), Math.max(1, Math.round(h * LIGHT_SCALE)));
        }
        const mouse = [0.5, 0.5];
        let mouseDown = false;
        const onMove = (e) => {
            const r = canvas.getBoundingClientRect();
            mouse[0] = (e.clientX - r.left) / r.width;
            mouse[1] = 1 - (e.clientY - r.top) / r.height;
        };
        const onDown = (e) => { onMove(e); mouseDown = true; };
        const onUp = () => { mouseDown = false; };
        canvas.addEventListener("pointermove", onMove);
        canvas.addEventListener("pointerdown", onDown);
        window.addEventListener("pointerup", onUp);
        const t0 = performance.now();
        let raf = 0;
        function frame(now) {
            resize();
            const time = (now - t0) / 1000;
            const size = [scene.w, scene.h];
            pass(sceneProg, scene, { uSize: size, uMouse: [mouse[0] * size[0], mouse[1] * size[1]], uTime: time, uMouseDown: mouseDown ? 1 : 0 });
            pass(displayProg, null, { uTex: scene });
            raf = requestAnimationFrame(frame);
        }
        raf = requestAnimationFrame(frame);
        return () => {
            cancelAnimationFrame(raf);
            canvas.removeEventListener("pointermove", onMove);
            canvas.removeEventListener("pointerdown", onDown);
            window.removeEventListener("pointerup", onUp);
            freeTargets();
            gl.getExtension("WEBGL_lose_context")?.loseContext();
        };
    }
    RadianceCascades.start = start;
})(RadianceCascades || (RadianceCascades = {}));
