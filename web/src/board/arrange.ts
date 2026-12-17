// 画布元素的排列与复制（纯函数，check:ux 验证）：置于顶层/底层、复制粘贴的克隆与偏移。
import type { BoardElement, BBox, Vec } from './types';
import { elementsBBox, translateElement } from './geometry';

/** 把 ids 中的元素整体移到最上层（front）或最下层（back），各自保持原有相对顺序。返回 null 表示无变化。 */
export function reorderElements(els: readonly BoardElement[], ids: Iterable<string>, where: 'front' | 'back'): BoardElement[] | null {
  const set = new Set(ids);
  const picked = els.filter((e) => set.has(e.id));
  if (!picked.length) return null;
  const rest = els.filter((e) => !set.has(e.id));
  const next = where === 'front' ? [...rest, ...picked] : [...picked, ...rest];
  return next.every((e, i) => e === els[i]) ? null : next;
}

/** 克隆一组元素：新 id、整体平移 (dx, dy)。图片沿用同一资源（资源按引用计数清理）。 */
export function cloneElements(els: readonly BoardElement[], dx: number, dy: number, newId: (kind: BoardElement['kind']) => string, now = Date.now()): BoardElement[] {
  return els.map((e) => ({ ...translateElement(structuredCloneSafe(e), dx, dy), id: newId(e.kind), createdAt: now }));
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** 粘贴的偏移：指定落点时把内容左上角放到落点；否则相对原位置错开 24 × 第 n 次。 */
export function pasteOffset(src: BBox, at: Vec | null, nth: number): { dx: number; dy: number } {
  if (at) return { dx: at.x - src.minX, dy: at.y - src.minY };
  const k = 24 * Math.max(1, nth);
  return { dx: k, dy: k };
}

export function bboxOf(els: readonly BoardElement[]): BBox {
  return elementsBBox(els);
}

/** 剪贴板标记：复制时写进系统剪贴板的文字，粘贴时据此判断「是不是刚从白板复制的」。 */
export const CLIP_MARK = 'weduboard:elements:';
export function isOurClip(text: string | null | undefined, token: string): boolean {
  return !!text && text === CLIP_MARK + token;
}
