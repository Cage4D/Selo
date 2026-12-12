import { useEffect, useRef, useState } from "react";
import glass from "./glass.frag?raw";
import vortex from "./vortex.frag?raw";

const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  gl_Position = vec4(p * 2. - 1., 0., 1.);
  uv = vec2(p.x, 1. - p.y);
}`;

function createRenderer(surface: HTMLCanvasElement, fragment: string) {
  const gl = surface.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "low-power" });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      gl.deleteProgram(program);
      return;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  gl.useProgram(program);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const time = uniform("time"), scroll = uniform("progress"), dark = uniform("dark");
  return {
    resize(space: HTMLElement) {
      const w = surface.clientWidth, h = surface.clientHeight;
      if (!w || !h) return;
      const scale = Math.min(devicePixelRatio, 2, Math.sqrt(3500000 / (w * h)));
      surface.width = Math.round(w * scale);
      surface.height = Math.round(h * scale);
      gl.viewport(0, 0, surface.width, surface.height);
      gl.uniform2f(uniform("size"), w, h);
      if (fragment === glass) {
        // Anchor the fork to the copy, including when it wraps on phones.
        const radius = Math.max(43, w * 0.052);
        const origin = space.offsetTop + radius;
        gl.uniform1f(uniform("radius"), radius);
        gl.uniform1f(uniform("origin"), origin);
        gl.uniform1f(uniform("rise"), Math.min(origin, Math.max(144, w * 0.72 - 205)));
        gl.uniform1f(uniform("fall"), space.clientHeight - radius * 0.84);
      }
    },
    draw(seconds: number, progress: number, night: boolean) {
      gl.uniform1f(time, seconds);
      gl.uniform1f(scroll, progress);
      gl.uniform1f(dark, night ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() { gl.deleteProgram(program); },
  };
}

export function useMotion() {
  const [paused, setPaused] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setPaused(motion.matches);
    motion.addEventListener("change", update);
    return () => motion.removeEventListener("change", update);
  }, []);
  return { paused, toggle: () => setPaused(value => !value) };
}

export function Glass({ motion, spiral = false }: { motion: ReturnType<typeof useMotion>; spiral?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const space = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const playback = useRef<(paused: boolean) => void>(undefined);

  useEffect(() => {
    const surface = canvas.current!;
    const area = space.current!;
    const story = spiral ? area.parentElement : null;
    const boundary = story?.querySelector("#testnet");
    let renderer = createRenderer(surface, spiral ? vortex : glass);
    let seconds = 0, frame = 0, previous = 0, progress = 0;
    let visible = false, paused = true;

    const draw = (force = false) => {
      const night = story?.classList.contains("night") ?? false;
      if (boundary) {
        const next = 1 - boundary.getBoundingClientRect().top / surface.clientHeight;
        const dark = next >= .54;
        if (!force && night === dark && (paused || (next >= 1.95 && progress >= 1.95))) return;
        if (!paused || night !== dark) progress = paused ? (dark ? 1 : 0) : next;
        story?.classList.toggle("night", dark);
      }
      renderer?.draw(seconds, progress, story?.classList.contains("night") ?? false);
    };
    const tick = (now: number) => {
      if (now - previous >= 1000 / 65) {
        seconds += Math.min(now - previous, 60) / 1000;
        previous = now;
        draw();
      }
      frame = requestAnimationFrame(tick);
    };
    const update = () => {
      cancelAnimationFrame(frame);
      previous = performance.now();
      if (visible && !document.hidden) {
        draw(true);
        if (!paused && renderer) frame = requestAnimationFrame(tick);
      }
    };
    const resize = new ResizeObserver(() => {
      renderer?.resize(area);
      draw(true);
      setReady(!!renderer);
    });
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    const lost = () => {
      cancelAnimationFrame(frame);
      renderer = undefined;
      setReady(false);
    };
    // With motion disabled only the colour scheme needs to follow the text.
    const scroll = () => { if (visible && (paused || !renderer)) draw(); };
    playback.current = (value) => {
      paused = value;
      if (paused && spiral && !visible) progress = 0;
      update();
    };
    resize.observe(surface);
    observer.observe(surface);
    document.addEventListener("visibilitychange", update);
    if (spiral) window.addEventListener("scroll", scroll, { passive: true });
    surface.addEventListener("webglcontextlost", lost);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("scroll", scroll);
      surface.removeEventListener("webglcontextlost", lost);
      renderer?.dispose();
    };
  }, [spiral]);
  useEffect(() => { playback.current?.(motion.paused); }, [motion.paused]);

  return (
    <div ref={space} className={spiral ? "vortex" : "glass"}>
      {!ready && !spiral && <img aria-hidden="true" src="/art/strands.svg" alt="" />}
      {!ready && spiral && <div className="vortex-fallback" aria-hidden="true">
        <svg viewBox="-500 -500 1000 1000" style={{ animationPlayState: motion.paused ? "paused" : "running" }}>
          <defs>
            <linearGradient id="fold">
              <stop stopColor="currentColor" stopOpacity="0" />
              <stop offset=".48" stopColor="currentColor" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          {Array.from({ length: 12 }, (_, i) =>
            <path key={i} transform={`rotate(${i * 30})`} fill="url(#fold)"
              d="M60 0Q130 -220 490 -70Q145 -185 60 0" />
          )}
        </svg>
      </div>}
      <canvas ref={canvas} aria-hidden="true" style={{ opacity: ready ? 1 : 0 }} />
    </div>
  );
}
