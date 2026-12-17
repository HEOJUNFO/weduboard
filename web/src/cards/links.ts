// 题卡 ↔ 来源板书连线的几何（纯函数，可在 Node 下验证）。
// 两端都按「当前有效位置」计算：
// - 来源端：来源元素当前的包围盒，叠加拖动中的临时位移 / 缩放中的临时替身；
//   元素被移动并提交后，连线随之指向新位置（不再使用生成题卡时冻结的 bbox）。
// - 题卡端：题卡位置叠加拖动中的临时位移。
// 来源元素全部被删除时不画线（不渲染悬挂的废连线）。
import { isEmptyBBox, liveElementsBBox } from '../board/geometry';
import type { BoardElement } from '../board/types';
import type { LiveMoving } from '../board/live';

export interface LinkCard {
  id: string;
  x: number;
  y: number;
  w: number;
  source?: { elementIds: string[] };
}

export interface LinkLive {
  moving: LiveMoving | null;
  overrides?: ReadonlyMap<string, BoardElement>;
  cards?: ReadonlyMap<string, { dx: number; dy: number }>;
}

export interface LinkGeom {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  d: string;
}

/** 连线落在题卡上的纵向位置（题卡标题行附近） */
export const LINK_CARD_Y = 24;

export function linkGeometry(card: LinkCard, byId: ReadonlyMap<string, BoardElement>, lv: LinkLive): LinkGeom | null {
  const ids = card.source?.elementIds;
  if (!ids || !ids.length) return null;
  const els: BoardElement[] = [];
  for (const id of ids) {
    const el = byId.get(id);
    if (el) els.push(el);
  }
  if (!els.length) return null;
  const b = liveElementsBBox(els, lv.moving, lv.overrides);
  if (isEmptyBBox(b)) return null;
  const off = lv.cards?.get(card.id);
  const cx = card.x + (off?.dx ?? 0);
  const cy = card.y + (off?.dy ?? 0);
  // 题卡在来源左侧时，从来源左边连到题卡右边
  const leftSide = cx + card.w / 2 < (b.minX + b.maxX) / 2;
  const sx = leftSide ? b.minX : b.maxX;
  const sy = (b.minY + b.maxY) / 2;
  const tx = leftSide ? cx + card.w : cx;
  const ty = cy + LINK_CARD_Y;
  if (![sx, sy, tx, ty].every(Number.isFinite)) return null;
  const mx = (sx + tx) / 2;
  return { sx, sy, tx, ty, d: `M${sx},${sy} C${mx},${sy} ${mx},${ty} ${tx},${ty}` };
}

/**
 * 父题卡 → 子题卡的连线（题目树）。两端都叠加拖动中的临时位移，拖动任一张题卡时每帧随动。
 * 父题从右侧中部引出，落在子题标题行；子题在父题左侧时换边。
 */
export function treeLinkGeometry(parent: LinkCard, child: LinkCard, lv: Pick<LinkLive, 'cards'>): LinkGeom | null {
  if (parent.id === child.id) return null;
  const po = lv.cards?.get(parent.id);
  const co = lv.cards?.get(child.id);
  const px = parent.x + (po?.dx ?? 0);
  const py = parent.y + (po?.dy ?? 0);
  const cx = child.x + (co?.dx ?? 0);
  const cy = child.y + (co?.dy ?? 0);
  const leftSide = cx + child.w / 2 < px + parent.w / 2;
  const sx = leftSide ? px : px + parent.w;
  const sy = py + LINK_CARD_Y;
  const tx = leftSide ? cx + child.w : cx;
  const ty = cy + LINK_CARD_Y;
  if (![sx, sy, tx, ty].every(Number.isFinite)) return null;
  const mx = (sx + tx) / 2;
  return { sx, sy, tx, ty, d: `M${sx},${sy} C${mx},${sy} ${mx},${ty} ${tx},${ty}` };
}
