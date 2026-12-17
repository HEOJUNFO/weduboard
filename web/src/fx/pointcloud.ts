// 点云显现（纯逻辑，check:ux 验证）：题卡 / 草稿 / AI 图出现的那一刻，先由极密的细点（约 0.5–1 CSS 像素）
// 按它真实的版面形状（外框、每一行文字、角标、按钮；或图的像素）聚成轮廓，随后收拢、变清晰，并与真实的卡片交叉淡入。
// 风格参考：点云 / 点彩渲染——细颗粒、柔和的疏密变化、少量细竖条纹；不是发光大圆点。
//
// - 形状（Shape）用卡片局部坐标（CSS 像素，= 世界单位，与缩放无关）：edge = 只在边线上撒点，fill = 面内撒点，text = 文字行（更密、带横向疏密）。
// - 预算按面积与设备像素比给出并有上下限；所有同时进行的显现共享一个总上限。
// - 时间线：散开 → 收拢（ease-out）→ 点淡出、真卡片淡入；投屏更短、点略粗略密；减少动态效果时没有点，只做短淡入。
export interface Shape {
  kind: 'edge' | 'fill' | 'text';
  x: number;
  y: number;
  w: number;
  h: number;
  /** 相对密度（默认 1） */
  weight?: number;
}

export type Env = 'desk' | 'present';

/** 打包的点：每个点 6 个数 [x, y, 散开方向 dx, 散开方向 dy, 透明度, 种子]（局部坐标） */
export const STRIDE = 6;

export interface Cloud {
  pts: Float32Array;
  count: number;
  w: number;
  h: number;
}

export const GLOBAL_MAX = 36_000;

/** 单次显现的点数：面积 × 密度 × 设备像素比修正，限制在 [MIN, MAX]。 */
export function pointBudget(w: number, h: number, dpr: number, env: Env): number {
  const area = Math.max(0, w) * Math.max(0, h);
  const density = env === 'desk' ? 0.075 : 0.09; // 每平方 CSS 像素的点数（投屏略密，投影上更清楚）
  const d = Math.min(2, Math.max(1, dpr || 1));
  const n = Math.round(area * density * (0.75 + 0.25 * d));
  return Math.max(1200, Math.min(env === 'desk' ? 14_000 : 16_000, n));
}

/** 多个显现同时进行时按比例压缩，保证总数不超过 GLOBAL_MAX。 */
export function shareBudget(wanted: readonly number[], max = GLOBAL_MAX): number[] {
  const total = wanted.reduce((a, b) => a + b, 0);
  if (total <= max) return [...wanted];
  const k = max / total;
  return wanted.map((n) => Math.floor(n * k));
}

export function rng(seed = 1): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mass(s: Shape): number {
  const wgt = s.weight ?? 1;
  if (s.kind === 'edge') return 2 * (s.w + s.h) * 1.6 * wgt; // 外框：按周长
  if (s.kind === 'text') return s.w * s.h * 1.0 * wgt;
  return s.w * s.h * 0.22 * wgt; // 面：稀一些，只给出体积感
}

/**
 * 按形状撒点。点数按各形状的「质量」分配；文字行用横向噪声做疏密变化（像一行字的笔画），
 * 约 6% 的点组成稀疏的细竖条纹（参考图里的竖线），全部点带一个散开方向（以竖向为主，形成拉丝感）。
 */
export function sampleShapes(shapes: readonly Shape[], w: number, h: number, budget: number, rand: () => number): Cloud {
  const n = Math.max(0, Math.floor(budget));
  const pts = new Float32Array(n * STRIDE);
  const valid = shapes.filter((s) => s.w > 0 && s.h > 0 && Number.isFinite(s.x + s.y + s.w + s.h));
  const masses = valid.map(mass);
  const total = masses.reduce((a, b) => a + b, 0);
  const streakN = total > 0 ? Math.floor(n * 0.06) : 0;
  const body = n - streakN;
  let k = 0;
  const push = (x: number, y: number, a: number) => {
    if (k >= n) return;
    const o = k * STRIDE;
    // 散开方向：竖向为主（拉丝），横向少量
    const dy = (rand() < 0.5 ? -1 : 1) * (0.4 + rand() * 0.6);
    const dx = (rand() * 2 - 1) * 0.35;
    pts[o] = Math.min(w, Math.max(0, x));
    pts[o + 1] = Math.min(h, Math.max(0, y));
    pts[o + 2] = dx;
    pts[o + 3] = dy;
    pts[o + 4] = a;
    pts[o + 5] = rand();
    k++;
  };
  if (total > 0) {
    // 累积分布 + 二分：每个点按质量选形状
    const cdf: number[] = [];
    let acc = 0;
    for (const m of masses) cdf.push((acc += m));
    for (let i = 0; i < body; i++) {
      const r = rand() * acc;
      let lo = 0;
      let hi = cdf.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cdf[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      const s = valid[lo];
      if (s.kind === 'edge') {
        // 沿周长取点，略向内侧散开 1px 内
        let t = rand() * 2 * (s.w + s.h);
        let x: number;
        let y: number;
        if (t < s.w) [x, y] = [s.x + t, s.y];
        else if ((t -= s.w) < s.h) [x, y] = [s.x + s.w, s.y + t];
        else if ((t -= s.h) < s.w) [x, y] = [s.x + s.w - t, s.y + s.h];
        else [x, y] = [s.x, s.y + s.h - (t - s.w)];
        push(x + (rand() - 0.5) * 1.2, y + (rand() - 0.5) * 1.2, 0.55 + rand() * 0.45);
      } else if (s.kind === 'text') {
        // 文字行：横向疏密（模拟笔画分布），竖向集中在行中部
        let x = s.x + rand() * s.w;
        const band = Math.sin((x - s.x) * 0.9) * 0.5 + Math.sin((x - s.x) * 0.23 + 1.7) * 0.5;
        if (band < -0.35 && rand() < 0.6) x = s.x + rand() * s.w;
        const y = s.y + s.h * (0.2 + 0.6 * (rand() + rand()) * 0.5);
        push(x, y, 0.45 + rand() * 0.5);
      } else {
        push(s.x + rand() * s.w, s.y + rand() * s.h, 0.12 + rand() * 0.3);
      }
    }
    // 细竖条纹：少数几列，贯穿卡片高度，很淡
    const cols = Math.max(2, Math.round(w / 46));
    const xs = Array.from({ length: cols }, () => rand() * w);
    for (let i = 0; i < streakN; i++) push(xs[i % cols] + (rand() - 0.5) * 0.6, rand() * h, 0.12 + rand() * 0.16);
  }
  return { pts: k === n ? pts : pts.slice(0, k * STRIDE), count: k, w, h };
}

/**
 * 从像素掩膜撒点（AI 图：渲染好的画布）。data 是 RGBA；较暗、不透明的像素按「墨量」被选中的概率更高。
 * 先做一次粗网格抽样建立候选，避免对大图逐像素循环太久。
 */
export function sampleMask(data: Uint8ClampedArray, pw: number, ph: number, outW: number, outH: number, budget: number, rand: () => number): Cloud {
  const step = Math.max(1, Math.floor(Math.sqrt((pw * ph) / 60000)));
  const cand: number[] = [];
  const ink: number[] = [];
  for (let y = 0; y < ph; y += step)
    for (let x = 0; x < pw; x += step) {
      const o = (y * pw + x) * 4;
      const a = data[o + 3] / 255;
      const lum = (data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114) / 255;
      const v = a * (1 - lum);
      if (v > 0.08) {
        cand.push(x, y);
        ink.push(v);
      }
    }
  const shapes: Shape[] = [];
  const sx = outW / pw;
  const sy = outH / ph;
  for (let i = 0; i < ink.length; i++) shapes.push({ kind: 'fill', x: cand[2 * i] * sx, y: cand[2 * i + 1] * sy, w: Math.max(0.6, step * sx), h: Math.max(0.6, step * sy), weight: ink[i] * 8 });
  shapes.push({ kind: 'edge', x: 0, y: 0, w: outW, h: outH, weight: 0.25 });
  return sampleShapes(shapes, outW, outH, budget, rand);
}

// ---------------- 时间线 ----------------
export interface Timeline {
  /** 总时长（毫秒） */
  duration: number;
  /** 散开半径（局部坐标）：开始时点离目标多远 */
  spread: number;
  /** 点的显示尺寸（CSS 像素） */
  size: number;
  /** 点的基础不透明度 */
  ink: number;
  /** 是否画点（减少动态效果时为 false） */
  points: boolean;
}

export function timelineFor(env: Env, reduced: boolean): Timeline {
  if (reduced) return { duration: 220, spread: 0, size: 0, ink: 0, points: false };
  if (env === 'desk') return { duration: 820, spread: 26, size: 0.8, ink: 0.85, points: true };
  // 投屏：更短，点略粗略浓（投影上能看清）
  return { duration: 600, spread: 20, size: 1.05, ink: 0.95, points: true };
}

export interface Phase {
  /** 0..1 散开程度（1 = 最散，0 = 已收拢到形状上） */
  scatter: number;
  /** 点层整体不透明度 */
  cloud: number;
  /** 真实卡片的不透明度（交叉淡入） */
  card: number;
  /** 颗粒抖动幅度（CSS 像素） */
  grain: number;
  done: boolean;
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};

/**
 * 时刻 ms 的状态：
 * 0–15%  点云淡入（散开状态）；
 * 0–70%  收拢（ease-out），颗粒抖动随之减小；
 * 55–100% 真卡片淡入、点云淡出（交叉）。
 */
export function phaseAt(ms: number, tl: Timeline): Phase {
  const t = tl.duration > 0 ? Math.min(1, Math.max(0, ms / tl.duration)) : 1;
  if (!tl.points) return { scatter: 0, cloud: 0, card: smooth(0, 1, t), grain: 0, done: t >= 1 };
  const gather = easeOut(Math.min(1, t / 0.7));
  return {
    scatter: 1 - gather,
    cloud: smooth(0, 0.15, t) * (1 - smooth(0.62, 1, t)),
    card: smooth(0.55, 1, t),
    grain: 0.15 + 0.85 * (1 - gather),
    done: t >= 1,
  };
}

/** 第 i 个点在该状态下的局部位置（不分配内存：写入 out）。frame 用来让颗粒每帧轻微抖动。 */
export function pointAt(c: Cloud, i: number, ph: Phase, tl: Timeline, frame: number, out: { x: number; y: number; a: number }) {
  const o = i * STRIDE;
  const seed = c.pts[o + 5];
  const reach = tl.spread * (0.35 + seed * 0.65) * ph.scatter;
  const jx = (fract(Math.sin((seed * 12.9898 + frame * 0.618) * 43758.5453)) - 0.5) * ph.grain;
  const jy = (fract(Math.sin((seed * 78.233 + frame * 0.414) * 24634.6345)) - 0.5) * ph.grain;
  out.x = c.pts[o] + c.pts[o + 2] * reach + jx;
  out.y = c.pts[o + 1] + c.pts[o + 3] * reach * 2.2 + jy;
  out.a = c.pts[o + 4] * tl.ink * ph.cloud;
}

const fract = (v: number) => v - Math.floor(v);

/** 动画是否需要继续：有进行中的显现、标签页可见。 */
export function shouldAnimate(active: number, hidden: boolean): boolean {
  return active > 0 && !hidden;
}
