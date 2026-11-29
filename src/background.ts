// Background shader: an animated star field drawn with a WebGL2 fragment shader on a fixed
// full-screen canvas behind the page. If WebGL2 is unavailable, nothing happens
// and the plain CSS background color shows instead.
// Compile with `npx tsc` (see tsconfig.json); output goes to js/background.js.

const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform float uTime;
out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// One layer of stars: the plane is split into cells, and some cells hold one star
// at a random spot. Each layer drifts at its own speed for a parallax effect.
vec3 starLayer(vec2 uv, float cells, float speed, float brightness) {
  uv = uv * cells + vec2(uTime * speed, uTime * speed * 0.35);
  vec2 id = floor(uv);
  vec2 f = fract(uv) - 0.5;

  float h = hash(id);
  if (h > 0.35) return vec3(0.0);                 // most cells are empty

  vec2 offset = vec2(hash(id + 1.3), hash(id + 7.1)) - 0.5;
  float d = length(f - offset * 0.7);
  float size = mix(0.03, 0.08, hash(id + 3.7));
  float b = max(0.0, 1.0 - d / size);
  b *= b;

  float twinkle = 0.65 + 0.35 * sin(uTime * (1.0 + 2.0 * hash(id + 9.2)) + h * 60.0);
  vec3 tint = mix(vec3(1.0), vec3(0.78, 0.68, 1.0), hash(id + 5.0)); // white to soft purple
  return tint * b * twinkle * brightness;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes.y;             // square cells regardless of aspect
  vec3 color = vec3(0.075, 0.07, 0.09);           // deep space gray-purple
  color += starLayer(uv, 10.0, 0.020, 1.0);       // near: big, fast, bright
  color += starLayer(uv, 22.0, 0.010, 0.7);
  color += starLayer(uv, 45.0, 0.005, 0.45);      // far: small, slow, dim
  outColor = vec4(color, 1.0);
}
`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error(gl.getShaderInfoLog(shader));
    return null;
  }
  return shader;
}

function startBackgroundShader(): void {
  const canvas = document.createElement("canvas");
  canvas.id = "bg";
  canvas.setAttribute("aria-hidden", "true");

  const gl = canvas.getContext("webgl2");
  if (!gl) return;

  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vs || !fs || !program) return;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, "aPos");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(program));
    return;
  }
  gl.useProgram(program);

  // One triangle big enough to cover the whole screen.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(program, "uRes");
  const uTime = gl.getUniformLocation(program, "uTime");

  document.body.prepend(canvas);

  const draw = (ms: number): void => {
    // One canvas pixel per CSS pixel: sharp enough for stars, cheap on high-DPI screens.
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    gl.uniform2f(uRes, w, h);
    gl.uniform1f(uTime, ms / 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  // Respect the "reduce motion" setting: draw one still frame (and redraw on resize).
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    draw(0);
    window.addEventListener("resize", () => draw(0));
    return;
  }

  // requestAnimationFrame pauses on its own while the tab is hidden.
  const loop = (ms: number): void => {
    draw(ms);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

startBackgroundShader();
