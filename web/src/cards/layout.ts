// 题卡布局（纯函数，check:ux 验证）：不重叠的落位、内容变高后的让位、一键「整理布局」。
//
// 坐标均为世界坐标。Box = { x, y, w, h }。
// - placeColumn：在锚点（选区 / 父题）右侧找一列放下 n 张卡（高度已知或预估），整列与所有障碍（题卡、草稿、笔迹）都不重叠。
//   候选位置按「代价」排序：同一列上下微调（|dy|）比换到更右边的列（每列 +COL_COST）便宜，所以优先贴近锚点。
// - reflow：某些卡变高后，把与之重叠的「可移动」卡往下推（级联），不可移动的卡（老师手动摆过的）与笔迹原地不动。
// - tidyTree：把一棵题目树排成「每层一列」的整齐树形：父题在其子树纵向范围的中间，子树之间不交叠；整块再避让树外的障碍。

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CARD_W = 380;
export const GAP_Y = 24;
export const COL_GAP = 72;
/** 锚点与第一列之间留出连线的空间 */
export const ANCHOR_GAP = 96;
/** 笔迹障碍外扩的边距 */
export const INK_PAD = 16;
/** 生成中占位卡的预估高度 */
export const SLOT_H = 236;

const COL_COST = 900;
const STEP = 32;
const MAX_SHIFT = 1600;
const MAX_COLS = 8;

export const hits = (a: Box, b: Box, pad = 0) => a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
export const pad = (b: Box, p: number): Box => ({ x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p });
export const unionBox = (bs: readonly Box[]): Box | null => {
  if (!bs.length) return null;
  const x = Math.min(...bs.map((b) => b.x));
  const y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
};

/** 一列卡片从 (x, y) 起竖直堆叠。 */
export function stack(x: number, y: number, heights: readonly number[], w = CARD_W, gap = GAP_Y): Box[] {
  const out: Box[] = [];
  let cy = y;
  for (const h of heights) {
    out.push({ x, y: cy, w, h });
    cy += h + gap;
  }
  return out;
}

function shifts(): number[] {
  const out = [0];
  for (let d = STEP; d <= MAX_SHIFT; d += STEP) out.push(d, -d);
  return out;
}
const SHIFTS = shifts();

/**
 * 在锚点右侧放一列。anchor 可以是选区包围盒（来源笔迹）或父题卡。
 * 返回与 heights 一一对应的位置。保证：结果之间不重叠，且与 obstacles 都不重叠（间距 GAP_Y）。
 */
export function placeColumn(anchor: Box, heights: readonly number[], obstacles: readonly Box[], o: { w?: number; gap?: number; side?: 'right' | 'left' } = {}): Box[] {
  const w = o.w ?? CARD_W;
  const gap = o.gap ?? GAP_Y;
  if (!heights.length) return [];
  const free = (col: Box[]) => col.every((b) => !obstacles.some((ob) => hits(b, ob, gap)));
  let best: { cost: number; col: Box[] } | null = null;
  for (let k = 0; k < MAX_COLS; k++) {
    const x = o.side === 'left' ? anchor.x - ANCHOR_GAP - w - k * (w + COL_GAP) : anchor.x + anchor.w + ANCHOR_GAP + k * (w + COL_GAP);
    const colCost = k * COL_COST;
    if (best && colCost >= best.cost) break;
    for (const dy of SHIFTS) {
      const cost = colCost + Math.abs(dy) + (dy < 0 ? STEP / 2 : 0);
      if (best && cost >= best.cost) continue;
      const col = stack(x, anchor.y + dy, heights, w, gap);
      if (free(col)) {
        best = { cost, col };
        break; // 这一列里 |dy| 已是最小
      }
    }
  }
  if (best) return best.col;
  // 实在挤不下：放到所有障碍的最右边
  const right = Math.max(anchor.x + anchor.w, ...obstacles.map((b) => b.x + b.w));
  return stack(right + COL_GAP, anchor.y, heights, w, gap);
}

export interface FlowItem extends Box {
  id: string;
  /** false = 老师手动摆过（或正在拖动），自动让位时不动它 */
  movable: boolean;
}

/**
 * 让位：按纵坐标从上到下处理可移动的卡；与已放好的东西（不可移动的卡、笔迹、先处理过的卡）重叠就往下推到其下方。
 * 只向下移动、只动可移动的卡；返回需要移动的卡的新 y。没有重叠时返回空表（不会无故挪动）。
 */
export function reflow(items: readonly FlowItem[], fixed: readonly Box[] = [], gap = GAP_Y): Map<string, number> {
  const placed: Box[] = [...fixed, ...items.filter((i) => !i.movable)];
  const moving = items.filter((i) => i.movable).sort((a, b) => a.y - b.y || a.x - b.x);
  const out = new Map<string, number>();
  for (const it of moving) {
    let y = it.y;
    for (let guard = 0; guard < 500; guard++) {
      const cur = { x: it.x, y, w: it.w, h: it.h };
      const blocker = placed.filter((p) => hits(cur, p, gap - 0.01)).sort((a, b) => b.y + b.h - (a.y + a.h))[0];
      if (!blocker) break;
      y = blocker.y + blocker.h + gap;
    }
    if (Math.abs(y - it.y) > 0.5) out.set(it.id, y);
    placed.push({ x: it.x, y, w: it.w, h: it.h });
  }
  return out;
}

export interface TreeNode {
  id: string;
  h: number;
  w?: number;
}

/**
 * 整理题目树：roots 是同一来源的根题（按顺序），children(id) 给出子题（按顺序）。
 * 第 L 层放在 origin.x + L·(w + COL_GAP)；每棵子树占一段互不重叠的纵向区间，父题居中于其子树区间。
 * obstacles 是树外的东西（其他题卡、笔迹）：整块先按原位放，碰到就整体上下平移（与 placeColumn 同样的代价规则）。
 */
export function tidyTree(
  roots: readonly string[],
  children: (id: string) => readonly string[],
  size: (id: string) => { w?: number; h: number },
  origin: { x: number; y: number },
  obstacles: readonly Box[] = [],
  o: { gap?: number; colGap?: number } = {},
): Map<string, Box> {
  const gap = o.gap ?? GAP_Y;
  const colGap = o.colGap ?? COL_GAP;
  const band = new Map<string, number>();
  const seen = new Set<string>();
  // 迭代后序：先算子树高度（防环：一个节点只访问一次）
  const order: string[] = [];
  const st = [...roots].reverse();
  while (st.length) {
    const id = st.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    for (const c of [...children(id)].reverse()) if (!seen.has(c)) st.push(c);
  }
  const kids = (id: string) => children(id).filter((c) => band.has(c) || seen.has(c));
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    const ks = kids(id).filter((c) => c !== id);
    const sub = ks.reduce((s, c, j) => s + (band.get(c) ?? size(c).h) + (j ? gap : 0), 0);
    band.set(id, Math.max(size(id).h, sub));
  }
  const pos = new Map<string, Box>();
  const placedIds = new Set<string>();
  const place = (id: string, level: number, top: number) => {
    // 迭代版本：用显式栈，避免超深树爆栈
    const stack2: { id: string; level: number; top: number }[] = [{ id, level, top }];
    while (stack2.length) {
      const n = stack2.pop()!;
      if (placedIds.has(n.id)) continue;
      placedIds.add(n.id);
      const s = size(n.id);
      const w = s.w ?? CARD_W;
      const b = band.get(n.id) ?? s.h;
      pos.set(n.id, { x: origin.x + n.level * (CARD_W + colGap), y: n.top + Math.max(0, (b - s.h) / 2), w, h: s.h });
      const ks = kids(n.id).filter((c) => !placedIds.has(c));
      const sub = ks.reduce((acc, c, j) => acc + (band.get(c) ?? size(c).h) + (j ? gap : 0), 0);
      let t = n.top + Math.max(0, (b - sub) / 2);
      const items: { id: string; level: number; top: number }[] = [];
      for (const c of ks) {
        items.push({ id: c, level: n.level + 1, top: t });
        t += (band.get(c) ?? size(c).h) + gap;
      }
      for (let i = items.length - 1; i >= 0; i--) stack2.push(items[i]);
    }
  };
  let top = origin.y;
  for (const r of roots) {
    if (placedIds.has(r)) continue;
    place(r, 0, top);
    top += (band.get(r) ?? size(r).h) + gap;
  }
  // 整块避让树外障碍：只做竖直平移
  if (obstacles.length) {
    const boxes = [...pos.values()];
    for (const dy of SHIFTS) {
      if (boxes.every((b) => !obstacles.some((ob) => hits({ ...b, y: b.y + dy }, ob, gap)))) {
        if (dy) for (const [id, b] of pos) pos.set(id, { ...b, y: b.y + dy });
        break;
      }
    }
  }
  return pos;
}

/** 检查一组框是否两两不重叠（测试与调试用）。 */
export function overlaps(boxes: readonly Box[], gap = 0): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (hits(boxes[i], boxes[j], gap - 0.01)) out.push([i, j]);
  return out;
}
