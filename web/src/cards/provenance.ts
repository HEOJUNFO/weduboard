// 出处连线（纯函数，check:ux 验证）：来源锚框、连线起止点、箭头、来源字母、题目谱系。
// 视觉约定（见 ux.css）：
// - 来源锚框：来源笔迹外圈的圆角框 + 标签「原题 A · 3 题」，一眼看出题从哪里来；
// - 第一层（原题 → 题卡）：实线、带箭头，从锚框边缘的端口出发；
// - 更深层（父题 → 子题）：细一档的虚线、带小箭头；
// - 悬停 / 选中某张题卡：它的整条谱系（来源、祖先、子孙）加深，其余连线淡化。
export interface Pt {
  x: number;
  y: number;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 连线落在题卡上的纵向位置（题卡标题行） */
export const CARD_PORT_Y = 24;
/** 锚框在来源笔迹外的留白 */
export const ANCHOR_PAD = 12;

/** 锚框的出线端口：目标在右边就从右边中点出，在左边就从左边中点出。 */
export function anchorPort(anchor: Box, target: Box): { p: Pt; side: 'left' | 'right' } {
  const right = target.x + target.w / 2 >= anchor.x + anchor.w / 2;
  return { p: { x: right ? anchor.x + anchor.w : anchor.x, y: anchor.y + anchor.h / 2 }, side: right ? 'right' : 'left' };
}

/** 题卡上的入线点：从左边进（目标在右）或从右边进（目标在左），落在标题行。 */
export function cardPort(card: Box, side: 'left' | 'right'): Pt {
  return { x: side === 'right' ? card.x : card.x + card.w, y: card.y + CARD_PORT_Y };
}

export interface LinkPath {
  d: string;
  /** 箭头三角形（世界坐标的三个点，"x,y x,y x,y"） */
  arrow: string;
  from: Pt;
  to: Pt;
}

/**
 * 三次贝塞尔：两端水平切线（从端口水平引出、水平进入题卡），控制点距离随水平距离变化，
 * 箭头尖端正好落在题卡边上（线在箭头底边处截止，不穿过箭头）。arrowLen 用屏幕像素 / 缩放换算后的世界长度。
 */
/** 连线的三次贝塞尔控制点。 */
export function linkCurve(from: Pt, to: Pt, side: 'left' | 'right', arrowLen = 9): { from: Pt; c1: Pt; c2: Pt; end: Pt } {
  const dir = side === 'right' ? 1 : -1;
  const end = { x: to.x - dir * arrowLen, y: to.y };
  const dx = Math.max(24, Math.abs(end.x - from.x) * 0.5);
  return { from, c1: { x: from.x + dir * dx, y: from.y }, c2: { x: end.x - dir * dx, y: end.y }, end };
}

export function linkPath(from: Pt, to: Pt, side: 'left' | 'right', arrowLen = 9): LinkPath {
  const { c1, c2, end } = linkCurve(from, to, side, arrowLen);
  const f = (n: number) => Math.round(n * 10) / 10;
  const d = `M${f(from.x)},${f(from.y)} C${f(c1.x)},${f(c1.y)} ${f(c2.x)},${f(c2.y)} ${f(end.x)},${f(end.y)}`;
  const half = arrowLen * 0.55;
  const arrow = `${f(to.x)},${f(to.y)} ${f(end.x)},${f(end.y - half)} ${f(end.x)},${f(end.y + half)}`;
  return { d, arrow, from, to };
}

/** 来源标识：同一组来源笔迹（元素 id 集合）对应同一个键。 */
export const sourceKeyOf = (ids: readonly string[] | undefined) => (ids?.length ? [...ids].sort().join('|') : '');

/** 来源字母 A、B、C…（第 27 个起 AA…），按各来源最早一张题卡的创建时间排序，结果稳定。 */
export function sourceLetters(cards: readonly { source?: { elementIds: string[] }; createdAt?: number }[]): Map<string, string> {
  const first = new Map<string, number>();
  for (const c of cards) {
    const k = sourceKeyOf(c.source?.elementIds);
    if (!k) continue;
    const t = c.createdAt ?? 0;
    if (!first.has(k) || t < first.get(k)!) first.set(k, t);
  }
  const keys = [...first.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([k]) => k);
  return new Map(keys.map((k, i) => [k, letter(i)]));
}

export function letter(i: number): string {
  let n = i;
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** 一张题卡的整条谱系：自身 + 全部祖先 + 全部子孙（防环）。 */
export function lineage(id: string, parentOf: (id: string) => string | undefined, childrenOf: (id: string) => readonly string[]): Set<string> {
  const out = new Set<string>([id]);
  let p = parentOf(id);
  while (p && !out.has(p)) {
    out.add(p);
    p = parentOf(p);
  }
  const st = [...childrenOf(id)];
  while (st.length) {
    const c = st.pop()!;
    if (out.has(c)) continue;
    out.add(c);
    st.push(...childrenOf(c));
  }
  return out;
}

/** 锚框：来源包围盒外扩。 */
export function anchorBox(b: { minX: number; minY: number; maxX: number; maxY: number }, padBy = ANCHOR_PAD): Box {
  return { x: b.minX - padBy, y: b.minY - padBy, w: b.maxX - b.minX + 2 * padBy, h: b.maxY - b.minY + 2 * padBy };
}

export interface MergedLink {
  /** 每个来源到汇合点的支线（无箭头） */
  feeders: string[];
  /** 汇合点 → 题卡的主线（带箭头） */
  trunk: LinkPath;
  merge: Pt;
}

/**
 * 多来源（综合题）的连线：各来源从朝向题卡的一侧引出，先汇合到题卡前方的一个点，再以一条带箭头的主线进入题卡。
 * 只有一个来源时退化为普通连线（feeders 为空，merge = 起点）。
 */
export function mergedLink(sources: readonly Box[], target: Box, arrowLen = 9): MergedLink | null {
  if (!sources.length) return null;
  const cx = sources.reduce((a, b) => a + b.x + b.w / 2, 0) / sources.length;
  const side: 'left' | 'right' = target.x + target.w / 2 >= cx ? 'right' : 'left';
  const to = cardPort(target, side);
  const portOf = (b: Box): Pt => ({ x: side === 'right' ? b.x + b.w : b.x, y: b.y + Math.min(b.h / 2, 40) });
  if (sources.length === 1) {
    const from = portOf(sources[0]);
    return { feeders: [], trunk: linkPath(from, to, side, arrowLen), merge: from };
  }
  const dir = side === 'right' ? 1 : -1;
  const ports = sources.map(portOf);
  // 汇合点：在最靠近题卡的来源端口与题卡之间，离题卡 40%，但至少留 28 让主线可见
  const edge = side === 'right' ? Math.max(...ports.map((p) => p.x)) : Math.min(...ports.map((p) => p.x));
  const gap = Math.abs(to.x - edge);
  const back = Math.max(28, Math.min(120, gap * 0.4));
  const merge = { x: to.x - dir * back, y: to.y };
  const f = (n: number) => Math.round(n * 10) / 10;
  const feeders = ports.map((p) => {
    const c = linkCurve(p, merge, side, 0);
    return `M${f(p.x)},${f(p.y)} C${f(c.c1.x)},${f(c.c1.y)} ${f(c.c2.x)},${f(c.c2.y)} ${f(merge.x)},${f(merge.y)}`;
  });
  return { feeders, trunk: linkPath(merge, to, side, arrowLen), merge };
}
