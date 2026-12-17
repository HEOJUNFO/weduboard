// 点云显现层：整块白板一张画布（叠在题卡层之上、所有浮层之下，不接收指针）。
// - 优先 WebGL（gl.POINTS，一次绘制全部点）；拿不到 WebGL 时用 2D 画布逐点 fillRect（按透明度分档减少状态切换）。
// - 只在有显现进行中、标签页可见时运行 requestAnimationFrame；结束即停。
// - 卡片：显现期间真实 DOM 卡片的不透明度由这里按时间线控制（交叉淡入），结束后清掉内联样式。
// - 减少动态效果：不画点，只把卡片短暂淡入。
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { store } from '../board/store';
import { measureShapes } from './measure';
import { phaseAt, pointAt, pointBudget, rng, sampleMask, sampleShapes, shareBudget, shouldAnimate, timelineFor, type Cloud, type Env, type Timeline } from './pointcloud';

interface Reveal {
  id: number;
  /** 世界坐标左上角 */
  x: number;
  y: number;
  cloud: Cloud;
  tl: Timeline;
  start: number;
  el?: HTMLElement;
}

let env: Env = 'desk';
let reduced = false;
const active: Reveal[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const wake = () => listeners.forEach((l) => l());

function reducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function fadeOnly(el: HTMLElement | undefined) {
  if (!el?.animate) return;
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: timelineFor(env, true).duration, easing: 'ease-out' });
}

function add(r: Omit<Reveal, 'id' | 'start'>) {
  // 同一张卡片重复触发：只保留最新的一次
  if (r.el) {
    const i = active.findIndex((x) => x.el === r.el);
    if (i >= 0) active.splice(i, 1);
  }
  active.push({ ...r, id: ++seq, start: performance.now() });
  // 总点数上限：按比例压缩所有进行中的显现
  const share = shareBudget(active.map((a) => a.cloud.count));
  active.forEach((a, i) => {
    if (share[i] < a.cloud.count) a.cloud = { ...a.cloud, count: share[i] };
  });
  wake();
}

export const reveal = {
  /** 一张卡片（题卡 / 草稿）出现：按它真实渲染的版面撒点。需在卡片已渲染到 DOM 后调用。 */
  card(el: HTMLElement | null, worldX: number, worldY: number) {
    if (!el) return;
    if (reduced || reducedMotion()) return fadeOnly(el);
    const tl = timelineFor(env, false);
    el.style.opacity = '0';
    const { shapes, w, h } = measureShapes(el);
    const cloud = sampleShapes(shapes, w, h, pointBudget(w, h, window.devicePixelRatio || 1, env), rng((performance.now() * 1000) | 0));
    add({ x: worldX, y: worldY, cloud, tl, el });
  },
  /** 一张 AI 图出现（白板图片元素）：按渲染好的画布像素撒点。 */
  figure(canvas: HTMLCanvasElement, box: { x: number; y: number; w: number; h: number }) {
    if (reduced || reducedMotion()) return;
    const ctx = canvas.getContext('2d');
    if (!ctx || !canvas.width || !canvas.height) return;
    let data: ImageData;
    try {
      data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    } catch {
      return;
    }
    const tl = timelineFor(env, false);
    const cloud = sampleMask(data.data, canvas.width, canvas.height, box.w, box.h, pointBudget(box.w, box.h, window.devicePixelRatio || 1, env) * 0.7, rng((performance.now() * 1000) | 0));
    add({ x: box.x, y: box.y, cloud, tl });
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};

function useReduced() {
  return useSyncExternalStore(
    (l) => {
      const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
      mq?.addEventListener('change', l);
      return () => mq?.removeEventListener('change', l);
    },
    reducedMotion,
  );
}

// ---------------- 绘制后端 ----------------
interface Backend {
  draw(buf: Float32Array, n: number, w: number, h: number, dpr: number, size: number): void;
  clear(): void;
  dispose(): void;
}

const VS = `attribute vec2 p; attribute float a; attribute float t; uniform vec2 res; uniform float size; varying float va; varying float vt;
void main(){ vec2 c = p / res * 2.0 - 1.0; gl_Position = vec4(c.x, -c.y, 0.0, 1.0); gl_PointSize = size; va = a; vt = t; }`;
// 墨色为主、少量蓝色，与白板的墨迹 / 强调色一致；预乘 alpha
const FS = `precision mediump float; varying float va; varying float vt;
void main(){ vec3 ink = vec3(0.14, 0.18, 0.29); vec3 blue = vec3(0.23, 0.39, 0.79); vec3 col = mix(ink, blue, step(0.72, vt)); gl_FragColor = vec4(col * va, va); }`;

function webgl(canvas: HTMLCanvasElement): Backend | null {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, alpha: true });
  if (!gl) return null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = sh(gl.VERTEX_SHADER, VS);
  const fs = sh(gl.FRAGMENT_SHADER, FS);
  if (!vs || !fs) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  const buf = gl.createBuffer();
  const lp = gl.getAttribLocation(prog, 'p');
  const la = gl.getAttribLocation(prog, 'a');
  const lt = gl.getAttribLocation(prog, 't');
  const ures = gl.getUniformLocation(prog, 'res');
  const usize = gl.getUniformLocation(prog, 'size');
  return {
    draw(data, n, w, h, dpr, size) {
      gl.viewport(0, 0, w * dpr, h * dpr);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!n) return;
      gl.useProgram(prog);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n * 4), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(lp);
      gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(la);
      gl.vertexAttribPointer(la, 1, gl.FLOAT, false, 16, 8);
      gl.enableVertexAttribArray(lt);
      gl.vertexAttribPointer(lt, 1, gl.FLOAT, false, 16, 12);
      gl.uniform2f(ures, w, h);
      // 点的边长按设备像素：至少 1 个设备像素（亚像素尺寸由透明度体现）
      gl.uniform1f(usize, Math.max(1, size * dpr));
      gl.drawArrays(gl.POINTS, 0, n);
    },
    clear() {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    dispose() {
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    },
  };
}

function canvas2d(canvas: HTMLCanvasElement): Backend | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const buckets: number[][] = [[], [], [], []];
  return {
    draw(data, n, _w, _h, dpr, size) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const s = Math.max(1 / dpr, size);
      for (const b of buckets) b.length = 0;
      for (let i = 0; i < n; i++) {
        const a = data[i * 4 + 2];
        if (a < 0.02) continue;
        buckets[Math.min(3, Math.floor(a * 4))].push(i);
      }
      buckets.forEach((b, k) => {
        if (!b.length) return;
        ctx.globalAlpha = (k + 0.5) / 4;
        ctx.fillStyle = '#243049';
        for (const i of b) ctx.fillRect(data[i * 4], data[i * 4 + 1], s, s);
      });
      ctx.globalAlpha = 1;
    },
    clear() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    dispose() {},
  };
}

export function RevealOverlay({ env: e }: { env: Env }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const red = useReduced();
  env = e;
  reduced = red;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || red) return;
    const backend = webgl(canvas) ?? canvas2d(canvas);
    if (!backend) return;
    let raf = 0;
    let running = false;
    let frame = 0;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let buf = new Float32Array(4096 * 4);
    const pt = { x: 0, y: 0, a: 0 };
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
    };
    resize();

    const tick = (now: number) => {
      frame++;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      const vp = store.board.viewport;
      const z = vp.zoom;
      const cr = canvas.getBoundingClientRect();
      let total = 0;
      for (const r of active) total += r.cloud.count;
      if (buf.length < total * 4) buf = new Float32Array(Math.ceil(total * 1.25) * 4);
      let n = 0;
      let size = 0.8;
      for (let k = active.length - 1; k >= 0; k--) {
        const r = active[k];
        const ph = phaseAt(now - r.start, r.tl);
        if (r.el) {
          if (!r.el.isConnected) {
            active.splice(k, 1);
            continue;
          }
          r.el.style.opacity = ph.done ? '' : String(ph.card);
        }
        if (ph.done) {
          active.splice(k, 1);
          continue;
        }
        size = r.tl.size;
        // 卡片：直接跟随它当前在屏幕上的位置（草稿重新堆叠、画布平移缩放、被拖动时点云都贴着卡片）
        let ox = (r.x - vp.x) * z;
        let oy = (r.y - vp.y) * z;
        let zz = z;
        if (r.el) {
          const er = r.el.getBoundingClientRect();
          ox = er.left - cr.left;
          oy = er.top - cr.top;
          zz = r.cloud.w > 0 ? er.width / r.cloud.w : z;
        }
        // 整张卡在屏幕外：不画点（时间线照走）
        if (ox > w + 40 || oy > h + 40 || ox + r.cloud.w * zz < -40 || oy + r.cloud.h * zz < -40) continue;
        for (let i = 0; i < r.cloud.count; i++) {
          pointAt(r.cloud, i, ph, r.tl, frame, pt);
          if (pt.a < 0.01) continue;
          buf[n * 4] = ox + pt.x * zz;
          buf[n * 4 + 1] = oy + pt.y * zz;
          buf[n * 4 + 2] = pt.a;
          buf[n * 4 + 3] = r.cloud.pts[i * 6 + 5];
          n++;
        }
      }
      backend.draw(buf, n, w, h, dpr, size);
      if (shouldAnimate(active.length, document.hidden)) raf = requestAnimationFrame(tick);
      else {
        running = false;
        backend.clear();
      }
    };
    const kick = () => {
      if (running || document.hidden || !active.length) return;
      running = true;
      raf = requestAnimationFrame(tick);
    };
    const unsub = reveal.subscribe(kick);
    const onVis = () => {
      if (!document.hidden) kick();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('resize', resize);
    kick();
    return () => {
      cancelAnimationFrame(raf);
      unsub();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('resize', resize);
      // 卸载时不能让卡片停在半透明
      for (const r of active) if (r.el) r.el.style.opacity = '';
      active.length = 0;
      backend.dispose();
    };
  }, [red]);

  if (red) return null;
  return <canvas ref={ref} className="fx-layer" aria-hidden="true" />;
}
