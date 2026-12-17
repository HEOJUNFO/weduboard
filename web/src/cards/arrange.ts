// 白板上的题卡排布：新题落位、内容变高后的自动让位、「整理布局」（一棵题目树 / 全部）与撤销整理。
// 纯算法在 layout.ts；这里只负责从板书里取出题卡、笔迹、草稿的框并把结果写回。
//
// 规则：
// - 新题（含生成中的占位）落位：避开所有可见题卡、草稿和笔迹（笔迹外扩 INK_PAD）。
// - 自动让位：只处理题卡之间的重叠（不因为老师在旁边写字就挪题卡）；老师拖动过的题卡（pinned）永不被自动移动。
// - 整理布局：老师主动要求时才做；会移动这棵树（或全部）里的所有题卡并清除 pinned，可「撤销整理」。
import { store } from '../board/store';
import { elementBBox, isEmptyBBox } from '../board/geometry';
import { live } from '../board/live';
import type { BBox } from '../board/types';
import { estimateCardHeight } from './cardOps';
import { hiddenCardIds } from './collapse';
import { measuredHeight } from './heights';
import { buildIndex, rootOf } from './tree';
import type { QuestionCard } from './types';
import { ANCHOR_GAP, INK_PAD, pad, placeColumn, reflow, tidyTree, type Box } from './layout';

export const toBox = (b: BBox): Box => ({ x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY });

export function cardHeight(c: QuestionCard): number {
  return measuredHeight(c.id) ?? estimateCardHeight(c.question);
}
export function cardBox(c: QuestionCard): Box {
  return { x: c.x, y: c.y, w: c.w, h: cardHeight(c) };
}

/** 笔迹 / 图片 / 文字的框（外扩），exclude 中的元素不算。 */
export function inkBoxes(exclude: ReadonlySet<string> = new Set()): Box[] {
  const out: Box[] = [];
  for (const el of store.board.elements) {
    if (exclude.has(el.id)) continue;
    const b = elementBBox(el);
    if (!isEmptyBBox(b)) out.push(pad(toBox(b), INK_PAD));
  }
  return out;
}

/** 可见题卡的框（被收起的子孙不算障碍）。 */
export function cardBoxes(exclude: ReadonlySet<string> = new Set()): Box[] {
  const hidden = hiddenCardIds();
  return store.board.cards.filter((c) => !exclude.has(c.id) && !hidden.has(c.id)).map(cardBox);
}

/** 新的一列（新题、生成中的占位）：避开题卡、笔迹与额外障碍（草稿）。 */
export function placeNew(anchor: BBox, heights: readonly number[], extra: readonly Box[] = [], opts: { sourceIds?: readonly string[] } = {}): Box[] {
  const obstacles = [...cardBoxes(), ...inkBoxes(new Set(opts.sourceIds ?? [])), ...extra];
  return placeColumn(toBox(anchor), heights, obstacles);
}

/**
 * 自动让位：题卡之间有重叠时，把可移动的（未被老师拖动过的）往下推。拖动进行中不处理。
 * 返回移动了几张。
 */
export function autoReflow(): number {
  if (live.cards.size || live.moving) return 0;
  const hidden = hiddenCardIds();
  const items = store.board.cards.filter((c) => !hidden.has(c.id)).map((c) => ({ ...cardBox(c), id: c.id, movable: !c.pinned }));
  const moves = reflow(items);
  if (!moves.size) return 0;
  store.replaceCards(store.board.cards.map((c) => (moves.has(c.id) ? { ...c, y: moves.get(c.id)!, updatedAt: Date.now() } : c)));
  return moves.size;
}

// ---------------- 整理布局 ----------------
type Snapshot = Map<string, { x: number; y: number; pinned?: boolean }>;
let lastTidy: { boardId: string; before: Snapshot } | null = null;

export const canUndoTidy = () => !!lastTidy && lastTidy.boardId === store.board.id;

const sourceKey = (c: QuestionCard) => (c.source?.elementIds.length ? [...c.source.elementIds].sort().join('|') : `card:${c.id}`);

interface Group {
  key: string;
  roots: QuestionCard[];
  anchor: BBox | null;
  sourceIds: string[];
}

function groupsOf(cards: readonly QuestionCard[]): Group[] {
  const idx = buildIndex(cards);
  const map = new Map<string, Group>();
  for (const r of cards.filter((c) => !c.parentId || !idx.byId.has(c.parentId))) {
    const key = sourceKey(r);
    const g = map.get(key) ?? { key, roots: [], anchor: null, sourceIds: r.source?.elementIds ?? [] };
    g.roots.push(r);
    map.set(key, g);
  }
  for (const g of map.values()) {
    g.roots.sort((a, b) => a.y - b.y || a.createdAt - b.createdAt);
    const els = store.getElements(g.sourceIds);
    if (els.length) {
      const b = els.map(elementBBox).reduce((a, x) => ({ minX: Math.min(a.minX, x.minX), minY: Math.min(a.minY, x.minY), maxX: Math.max(a.maxX, x.maxX), maxY: Math.max(a.maxY, x.maxY) }));
      g.anchor = b;
    }
  }
  return [...map.values()].sort((a, b) => (a.anchor?.minY ?? a.roots[0].y) - (b.anchor?.minY ?? b.roots[0].y));
}

function tidyGroups(groups: Group[]): number {
  const cards = store.board.cards;
  const idx = buildIndex(cards);
  const hidden = hiddenCardIds();
  const before: Snapshot = new Map();
  const next = new Map<string, Box>();
  const inGroups = new Set<string>();
  const collect = (id: string) => {
    const st = [id];
    while (st.length) {
      const x = st.pop()!;
      if (inGroups.has(x)) continue;
      inGroups.add(x);
      st.push(...(idx.children.get(x) ?? []));
    }
  };
  for (const g of groups) for (const r of g.roots) collect(r.id);
  // 树外的东西是障碍；已整理好的组也成为后续组的障碍
  const placed: Box[] = [];
  const outside = cards.filter((c) => !inGroups.has(c.id) && !hidden.has(c.id)).map(cardBox);
  for (const g of groups) {
    const origin = g.anchor ? { x: g.anchor.maxX + ANCHOR_GAP, y: g.anchor.minY } : { x: g.roots[0].x, y: g.roots[0].y };
    const obstacles = [...outside, ...placed, ...inkBoxes(new Set(g.sourceIds))];
    const pos = tidyTree(
      g.roots.map((r) => r.id),
      // 被收起的子孙不参与（保持原位，展开时再自动让位）
      (id) => (cards.find((c) => c.id === id)?.collapsed ? [] : (idx.children.get(id) ?? [])),
      (id) => {
        const c = idx.byId.get(id)!;
        return { w: c.w, h: cardHeight(c) };
      },
      origin,
      obstacles,
    );
    for (const [id, b] of pos) {
      next.set(id, b);
      placed.push(b);
    }
  }
  let moved = 0;
  for (const c of cards) {
    const b = next.get(c.id);
    if (!b) continue;
    before.set(c.id, { x: c.x, y: c.y, pinned: c.pinned });
    if (Math.abs(b.x - c.x) > 0.5 || Math.abs(b.y - c.y) > 0.5 || c.pinned) moved++;
  }
  if (!moved) return 0;
  lastTidy = { boardId: store.board.id, before };
  store.replaceCards(
    cards.map((c) => {
      const b = next.get(c.id);
      if (!b) return c;
      const { pinned: _p, ...rest } = c;
      void _p;
      return { ...rest, x: b.x, y: b.y, updatedAt: Date.now() };
    }),
  );
  return moved;
}

/** 整理这张题卡所在的题目树（连同同一来源的其他根题）。 */
export function tidyTreeOf(cardId: string): number {
  const cards = store.board.cards;
  const idx = buildIndex(cards);
  const root = rootOf(idx, cardId) ?? idx.byId.get(cardId);
  if (!root) return 0;
  const g = groupsOf(cards).find((x) => x.roots.some((r) => r.id === root.id));
  return g ? tidyGroups([g]) : 0;
}

/** 整理全部题卡：每个来源一组，按来源从上到下依次排。 */
export function tidyAll(): number {
  return tidyGroups(groupsOf(store.board.cards));
}

export function undoTidy(): number {
  if (!canUndoTidy()) return 0;
  const before = lastTidy!.before;
  lastTidy = null;
  store.replaceCards(
    store.board.cards.map((c) => {
      const b = before.get(c.id);
      if (!b) return c;
      const { pinned: _p, ...rest } = c;
      void _p;
      return { ...rest, x: b.x, y: b.y, ...(b.pinned ? { pinned: true } : {}) };
    }),
  );
  return before.size;
}
