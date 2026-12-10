"use client";
/**
 * R1450 (user 12-10, from the Lightswind catalogue: Shader Background, https://lightswind.com). The same idea as
 * theirs, one full-screen fragment shader on a bare WebGL canvas with no library, but Outlly's own two pictures.
 *
 * Night (the default): a dark field with one horizontal band of light in the brand's lime and deep green, a soft
 * veil above it and a bright heart, in the manner of a lens flare. Their domain warp is kept, slowed right down, so
 * the band breathes. The light is drawn in characters (user 12-10: "basic ASCII style"): the picture is read once
 * for each small cell and written back as one of . : - + * o # @, the heavier the brighter, over a plain smooth
 * glow, so the band dissolves into type at its edges. That needs high-precision floats; a GPU without them gets the
 * smooth picture.
 *
 * Day (`drive.day` = 1): the view from a window, a sky with clouds, a snow range, hills, trees and a meadow. A
 * caller that passes `drive` owns three numbers and may change them every frame: `day` (1 day, 0 night; dusk in
 * between), `fly` (how far the camera has travelled: clouds and grass stream past, near things grow faster than far
 * ones) and `band` (where the horizon sits). The agent page's hero drives them from the scroll.
 *
 * Cheap on purpose: the canvas renders below full size, at most 30 frames a second (60 while driven), and only
 * while it is on screen and the tab is in front. Reduced motion gets one still frame. With no WebGL, or if the
 * context is lost, the canvas stays transparent and the CSS behind it is the picture.
 */
import { useEffect, useRef, useState } from "react";
import { reduced, simple } from "@/lib/motion/prefs";
import { cn } from "@/lib/utils";

/** What a caller may steer while the shader runs. */
export type ShaderDrive = { current: { day: number; fly: number; band?: number } };

const VERT = `attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#define ASCII 1
#else
precision mediump float;
#endif
uniform vec2 u_res;
uniform float u_time;
uniform vec2 u_ptr;
uniform float u_band;
uniform float u_gain;
uniform float u_cell;
uniform float u_day;
uniform float u_fly;

const vec3 ink = vec3(0.031);
const vec3 deep = vec3(0.090, 0.227, 0.141);
const vec3 lime = vec3(0.710, 1.0, 0.0);

// No sine of a large number: that loses the low bits and the same grid point then hashes two ways from two cells
// (seams in the clouds). This one folds the point small first (Dave Hoskins, hash12, MIT).
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + vec2(17.0, 9.0); a *= 0.5; }
  return v;
}

// The whole night picture at one point: the band, its halo and the drifting veil above it.
vec3 scene(vec2 fc) {
  vec2 uv = fc / u_res;
  float aspect = u_res.x / u_res.y;
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - u_band);
  float t = u_time;

  vec2 w = p;
  w.x += 0.10 * sin(w.y * 3.0 + t * 0.25);
  float n = fbm(vec2(w.x * 1.4 + t * 0.03, w.y * 3.0 - t * 0.02));

  float dx = p.x - (u_ptr.x - 0.5) * 0.22;
  float fall = exp(-dx * dx * 1.1);
  float y = p.y + (n - 0.5) * 0.035;
  float core = exp(-y * y * 2600.0) * (0.5 + 0.5 * fall);
  float mid = exp(-y * y * 130.0) * fall;
  float halo = exp(-abs(y) * 5.0) * (0.3 + 0.7 * fall);

  float veil = fbm(vec2(p.x * 1.1 - t * 0.02, p.y * 2.2 + t * 0.015) + n);
  veil = smoothstep(0.35, 0.95, veil) * smoothstep(-0.05, 0.5, p.y) * smoothstep(0.95, 0.2, p.y);

  float d = length(vec2(dx * 0.55, y * 2.4));
  float bloom = exp(-d * d * 9.0);

  vec3 col = ink;
  col += deep * (halo * 0.9 + veil * 0.4);
  col += mix(deep, lime, 0.55) * mid * 0.5;
  col += lime * core * 0.85;
  col += vec3(0.92, 1.0, 0.75) * bloom * 0.5;
  col += deep * exp(-abs(y + 0.12) * 9.0) * 0.25 * fall * step(y, 0.0);
  return col;
}

// A ridge line: folded noise, so it has peaks and saddles rather than bumps.
float ridge(float x) {
  float v = 0.0, a = 0.5, f = 1.0;
  for (int i = 0; i < 5; i++) {
    float n = noise(vec2(x * f, float(i) * 7.3));
    v += a * (1.0 - abs(n * 2.0 - 1.0));
    f *= 2.07;
    a *= 0.5;
  }
  return v;
}

// The view from the window by day: sky, clouds on a flat layer overhead, a snow range, nearer hills, a line of
// trees and a meadow running out to the horizon. u_fly moves the camera forward: the clouds and the grass stream
// past, the hills grow faster than the range behind them (depth, by how fast each thing moves).
float peaks(float x) { float r = ridge(x * 0.85 + 3.7); return 0.022 + 0.24 * r * r * (0.5 + 0.5 * smoothstep(1.4, 0.0, abs(x + 0.2))); }
float cloud(vec2 p) { return fbm(p) * 0.78 + noise(p * 5.3 + 2.0) * 0.14; }

vec3 land(vec2 fc) {
  vec2 uv = fc / u_res;
  float aspect = u_res.x / u_res.y;
  float x = (uv.x - 0.5) * aspect;
  float y = uv.y - u_band;
  float t = u_time;
  vec3 air = vec3(0.80, 0.89, 0.97);
  vec3 col;
  if (y > 0.0) {
    float h = clamp(y / (1.0 - u_band), 0.0, 1.0);
    col = mix(air, vec3(0.20, 0.47, 0.88), pow(h, 0.66));
    col += vec3(1.0, 0.95, 0.82) * exp(-length(vec2(x + 0.55, (y - 0.42) * 1.4)) * 2.6) * 0.14;

    // Clouds: one flat layer overhead, so they are large above and small and crowded toward the horizon.
    float d = 1.0 / (y + 0.16);
    vec2 cp = vec2(x * d * 1.9 + t * 0.012, d * 5.2 - u_fly * 4.0);
    float c = cloud(cp);
    float du = 1.0 / (y + 0.185);
    float above = cloud(vec2(x * du * 1.9 + t * 0.012, du * 5.2 - u_fly * 4.0));
    float cover = smoothstep(0.44, 0.58, c) * smoothstep(0.015, 0.11, y);
    float lit = clamp(0.62 + (c - above) * 3.4, 0.0, 1.0);
    vec3 cc = mix(vec3(0.70, 0.76, 0.86), vec3(1.0), lit);
    col = mix(col, mix(cc, air, 0.45 * smoothstep(0.16, 0.0, y)), cover * 0.97);

    // The snow range. The sun is on the left: a face is lit where the ridge climbs to the right, and the line
    // between a lit face and a shaded one runs down and to the right from every peak, like a spur.
    float z1 = 1.0 + u_fly * 0.22;
    float x1 = x / z1;
    float y1 = y / z1;
    float m1 = peaks(x1);
    if (y1 < m1) {
      float under = m1 - y1;
      float xs = x1 - under * 0.85;
      float shade = smoothstep(0.003, -0.003, peaks(xs + 0.012) - peaks(xs - 0.012));
      float crag = noise(vec2(x1 * 60.0 + under * 90.0, under * 40.0));
      float snowline = 0.058 + 0.040 * (noise(vec2(x1 * 16.0, 2.0)) - 0.5) + 0.030 * (crag - 0.5);
      float snowy = smoothstep(-0.008, 0.012, y1 - snowline);
      vec3 rock = mix(vec3(0.36, 0.43, 0.55), vec3(0.22, 0.28, 0.40), shade) * (0.9 + 0.2 * crag);
      vec3 snow = mix(vec3(1.0), vec3(0.62, 0.73, 0.91), shade);
      vec3 mc = mix(rock, snow, snowy);
      col = mix(mc, air, 0.16 + 0.34 * smoothstep(0.07, 0.0, y1));
    }
    // Wooded hills in front of it, then the tree line.
    float z2 = 1.0 + u_fly * 0.55;
    float x2 = x / z2;
    float m2 = (0.010 + 0.052 * ridge(x2 * 0.7 + 11.0)) * z2;
    if (y < m2) {
      float wood = noise(vec2(x2 * 140.0, y / z2 * 260.0));
      col = mix(mix(vec3(0.13, 0.25, 0.27), vec3(0.20, 0.33, 0.33), wood), air, 0.26 * smoothstep(0.0, m2, y) + 0.12);
    }
    float z3 = 1.0 + u_fly * 0.9;
    float m3 = (0.006 + 0.011 * noise(vec2(x / z3 * 46.0, 5.0)) + 0.006 * noise(vec2(x / z3 * 170.0, 9.0))) * z3;
    if (y < m3) col = mix(vec3(0.05, 0.13, 0.07), vec3(0.11, 0.22, 0.10), noise(vec2(x * 110.0, y * 320.0)));
  } else {
    // The meadow: a flat plain, lighter and hazier with distance, in soft bands with a fine grain of grass.
    float gy = -y;
    float d = 1.0 / (gy + 0.045);
    vec2 gp = vec2(x * d * 0.42, d * 0.42 + u_fly * 5.0);
    float patch = fbm(vec2(gp.x * 0.9, gp.y * 2.6));
    float tuft = noise(vec2(gp.x * 22.0, gp.y * 30.0));
    float grain = hash(floor(fc * 0.75));
    col = mix(vec3(0.60, 0.76, 0.28), vec3(0.24, 0.44, 0.09), smoothstep(0.0, 0.36, gy));
    col *= 0.80 + 0.40 * patch;
    col += (tuft - 0.5) * 0.10 * smoothstep(0.0, 0.03, gy) + (grain - 0.5) * 0.035;
    col = mix(col, air, exp(-gy * 55.0) * 0.45);
  }
  return col;
}

#ifdef ASCII
// The band alone, with no texture: a cheap, smooth light that lies under the characters.
vec3 glow(vec2 fc) {
  vec2 uv = fc / u_res;
  float aspect = u_res.x / u_res.y;
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - u_band);
  float dx = p.x - (u_ptr.x - 0.5) * 0.22;
  float fall = exp(-dx * dx * 1.1);
  float core = exp(-p.y * p.y * 2600.0) * (0.5 + 0.5 * fall);
  float mid = exp(-p.y * p.y * 130.0) * fall;
  float d = length(vec2(dx * 0.55, p.y * 2.4));
  return deep * exp(-abs(p.y) * 5.0) * (0.3 + 0.7 * fall) * 0.55 + mix(deep, lime, 0.55) * mid * 0.4 + lime * core * 0.85 + vec3(0.92, 1.0, 0.75) * exp(-d * d * 9.0) * 0.45;
}

// One character as a 5 by 5 bitmap packed into a number (the well-known ASCII shader trick). The bit is read by
// halving, which is exact in floats; no bit operators, so it runs on WebGL 1.
float glyph(float n, vec2 p) {
  p = floor(p * vec2(-4.0, 4.0) + 2.5);
  if (clamp(p.x, 0.0, 4.0) != p.x || clamp(p.y, 0.0, 4.0) != p.y) return 0.0;
  float a = p.x + 5.0 * p.y;
  for (int i = 0; i < 25; i++) {
    if (float(i) >= a) break;
    n = floor(n * 0.5);
  }
  return mod(n, 2.0);
}
#endif

void main() {
  vec2 fc = gl_FragCoord.xy;
  vec2 uv = fc / u_res;
  float t = u_time;
  vec3 col = ink;
  if (u_day < 0.999) {
#ifdef ASCII
    // The picture is read once per character cell and written back as a character: the brighter the light, the
    // heavier the character.
    vec2 id = floor(fc / u_cell);
    vec3 c = scene((id + 0.5) * u_cell);
    float g = dot(c - ink, vec3(0.3, 0.59, 0.11));
    g += (hash(id + floor(t * 1.5)) - 0.5) * 0.03 * smoothstep(0.02, 0.2, g);
    float n = 0.0;
    if (g > 0.022) n = 4096.0;      // .
    if (g > 0.05) n = 65600.0;      // :
    if (g > 0.09) n = 14336.0;      // -
    if (g > 0.14) n = 145536.0;     // +
    if (g > 0.21) n = 332772.0;     // *
    if (g > 0.31) n = 15255086.0;   // o
    if (g > 0.45) n = 11512810.0;   // #
    if (g > 0.65) n = 13199452.0;   // @
    float star = hash(id * 1.7 + 3.1);
    if (n == 0.0 && star > 0.986) {
      n = star > 0.995 ? 145536.0 : 4096.0;
      g = 0.05 + 0.09 * hash(id + floor(t * 0.7));
    }
    float m = n > 0.0 ? glyph(n, (fc - id * u_cell) / u_cell * 2.0 - 1.0) : 0.0;
    vec3 tint = mix(vec3(0.16, 0.42, 0.24), lime, smoothstep(0.06, 0.4, g));
    tint = mix(tint, vec3(0.93, 1.0, 0.78), smoothstep(0.55, 1.1, g));
    col = ink + glow(fc) * 0.5 + tint * m * (0.4 + 0.75 * smoothstep(0.02, 0.5, g));
#else
    col = scene(fc);
#endif
    float vg = smoothstep(1.3, 0.25, length(vec2((uv.x - 0.5) * 1.6, (uv.y - 0.5) * 1.5)));
    col = ink + (col - ink) * mix(0.5, 1.0, vg);
  }
  if (u_day > 0.001) {
    // Dusk: the day first sinks to a dark green silhouette, then gives way to the night picture under it.
    vec3 day = land(fc);
    float lum = dot(day, vec3(0.3, 0.59, 0.11));
    vec3 dusk = mix(vec3(0.02, 0.05, 0.03), vec3(0.16, 0.34, 0.14), lum) * (0.35 + lum);
    day = mix(dusk, day, smoothstep(0.45, 1.0, u_day));
    col = mix(col, day, smoothstep(0.0, 0.55, u_day));
  }
  col += (hash(fc + fract(t)) - 0.5) * 0.006;
  gl_FragColor = vec4(col * u_gain, 1.0);
}
`;

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return sh;
  gl.deleteShader(sh);
  return null;
}

export function ShaderBackdrop({
  band = 0.5,
  gain = 1,
  day = 0,
  drive,
  className,
}: {
  /** Where the band of light (or the horizon) sits, 0 (bottom) to 1 (top). */
  band?: number;
  /** Brightness, 1 = as drawn. */
  gain?: number;
  /** Which picture when nothing steers it: 0 the night band, 1 the day view. */
  day?: number;
  /** Day, travel and horizon, steered from outside while the shader runs. Without it the picture is the night one. */
  drive?: ShaderDrive;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [on, setOn] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl", { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "low-power" });
    } catch {
      gl = null;
    }
    if (!gl) return;
    const g = gl;
    const vs = compile(g, g.VERTEX_SHADER, VERT);
    const fs = compile(g, g.FRAGMENT_SHADER, FRAG);
    const prog = g.createProgram();
    if (!vs || !fs || !prog) return;
    g.attachShader(prog, vs);
    g.attachShader(prog, fs);
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) return;
    g.useProgram(prog);
    // One triangle that covers the whole canvas.
    const buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    const loc = g.getAttribLocation(prog, "a_pos");
    g.enableVertexAttribArray(loc);
    g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
    const uRes = g.getUniformLocation(prog, "u_res");
    const uTime = g.getUniformLocation(prog, "u_time");
    const uPtr = g.getUniformLocation(prog, "u_ptr");
    const uBand = g.getUniformLocation(prog, "u_band");
    const uDay = g.getUniformLocation(prog, "u_day");
    const uFly = g.getUniformLocation(prog, "u_fly");
    g.uniform1f(g.getUniformLocation(prog, "u_gain"), gain);
    g.uniform1f(g.getUniformLocation(prog, "u_cell"), 8);

    const still = reduced();
    // The day picture is soft shapes, so it is drawn a little finer than the night one, which is all glow and type.
    const scale = simple() ? 0.45 : drive || day > 0 ? 0.7 : 0.6;
    const gap = drive ? 15 : 32; // ms between frames: 60 a second while something steers it, else about 30
    let raf = 0;
    let visible = false;
    let last = 0;
    let clock = 12; // seconds; the still frame is drawn at this moment
    let painted = false;
    let alive = true;
    const ptr = { x: 0.5, to: 0.5 };

    const fit = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(2, Math.round(r.width * dpr * scale));
      const h = Math.max(2, Math.round(r.height * dpr * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        g.viewport(0, 0, w, h);
      }
    };
    const draw = () => {
      if (!alive) return;
      fit();
      const d = drive?.current;
      g.uniform2f(uRes, canvas.width, canvas.height);
      g.uniform1f(uTime, clock);
      g.uniform2f(uPtr, ptr.x, 0.5);
      g.uniform1f(uBand, d?.band ?? band);
      g.uniform1f(uDay, d?.day ?? day);
      g.uniform1f(uFly, d?.fly ?? 0);
      g.drawArrays(g.TRIANGLES, 0, 3);
      if (!painted) {
        painted = true;
        setOn(true);
      }
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = now - last;
      if (dt < gap) return;
      last = now;
      clock += Math.min(dt, 100) / 1000;
      ptr.x += (ptr.to - ptr.x) * 0.04;
      draw();
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const play = () => {
      if (raf || !visible || document.hidden || still || !alive) return;
      last = performance.now();
      raf = requestAnimationFrame(loop);
    };

    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (!visible) return stop();
      if (still) draw();
      else play();
    });
    io.observe(canvas);
    // A frame later, so whoever steers the picture has measured the new size first.
    const ro = new ResizeObserver(() => {
      if (visible && !raf) requestAnimationFrame(draw);
    });
    ro.observe(canvas);
    const onVis = () => (document.hidden ? stop() : play());
    document.addEventListener("visibilitychange", onVis);
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "mouse") ptr.to = e.clientX / Math.max(1, window.innerWidth);
    };
    if (!still) window.addEventListener("pointermove", onMove, { passive: true });
    const onLost = (e: Event) => {
      e.preventDefault();
      alive = false;
      stop();
      setOn(false);
    };
    canvas.addEventListener("webglcontextlost", onLost);

    return () => {
      alive = false;
      stop();
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("webglcontextlost", onLost);
      g.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, [band, gain, day, drive]);

  return <canvas ref={ref} aria-hidden="true" data-on={on ? "" : undefined} className={cn("block h-full w-full opacity-0 transition-opacity duration-700 data-[on]:opacity-100", className)} />;
}
