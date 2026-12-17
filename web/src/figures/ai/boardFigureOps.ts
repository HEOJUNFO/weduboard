// 白板 AI 图的落地操作：渲染 → 存成图片资源 → 放到白板（原题旁 / 草图旁 / 替换草图 / 替换旧图）。
// 纯逻辑（请求组装、校验、摆放算法、描述文字）在 boardFigure.ts。
import { store } from '../../board/store';
import { elementsBBox } from '../../board/geometry';
import type { ImageEl } from '../../board/types';
import { uid } from '../../lib/id';
import { cardBoxes, inkBoxes, toBox } from '../../cards/arrange';
import { createFigureAsset } from '../figureAssets';
import { renderFigureCanvas } from './render';
import type { FigureSpec } from './dsl';
import { displaySize, findSourceFigure, fitInto, placeBelow, placeBeside, type BoardFigureMeta } from './boardFigure';
import type { ConfirmedUnderstanding } from '../../ai/types';
import { sourceKeyOf } from '../../cards/provenance';
import { reveal } from '../../fx/RevealOverlay';

export function renderSpec(spec: FigureSpec): HTMLCanvasElement | string {
  try {
    return renderFigureCanvas(spec);
  } catch (e) {
    return `渲染失败：${e instanceof Error ? e.message : String(e)}`;
  }
}

async function toImageEl(canvas: HTMLCanvasElement, box: { x: number; y: number; w: number; h: number }, meta: BoardFigureMeta, originRef: string): Promise<ImageEl> {
  const ref = await createFigureAsset(canvas, { origin: 'ai', originRef });
  return { id: uid('i_'), kind: 'image', x: box.x, y: box.y, w: box.w, h: box.h, assetId: ref.assetId, naturalW: ref.width, naturalH: ref.height, createdAt: Date.now(), figure: meta };
}

/** 原题配图：已有就原位替换（保持左上角与宽度），没有就放到原题下方不重叠的位置。返回新元素 id。 */
export async function placeSourceFigure(sourceIds: string[], canvas: HTMLCanvasElement, meta: BoardFigureMeta): Promise<string | null> {
  const els = store.getElements(sourceIds);
  if (!els.length) return null;
  const old = findSourceFigure(store.board.elements, sourceIds);
  const size = displaySize(canvas.width, canvas.height);
  if (old) {
    const w = old.w;
    const h = (w * canvas.height) / canvas.width;
    const el = await toImageEl(canvas, { x: old.x, y: old.y, w, h }, meta, sourceKeyOf(sourceIds));
    store.commitSwap([old.id], [el]);
    reveal.figure(canvas, el);
    return el.id;
  }
  const anchor = toBox(elementsBBox(els));
  const box = placeBelow(anchor, size, [...cardBoxes(), ...inkBoxes(new Set(sourceIds))]);
  const el = await toImageEl(canvas, box, meta, sourceKeyOf(sourceIds));
  store.commitAdd([el]);
  reveal.figure(canvas, el);
  return el.id;
}

/** 手绘转图的三种去向：替换草图（一个撤销步骤）/ 放在旁边 / 覆盖一张已有的转图。 */
export async function placeSketchFigure(sketchIds: string[], canvas: HTMLCanvasElement, meta: BoardFigureMeta, how: 'replace' | 'beside' | 'update'): Promise<string | null> {
  const els = store.getElements(sketchIds);
  if (!els.length) return null;
  const box = toBox(elementsBBox(els));
  const size = displaySize(canvas.width, canvas.height, Math.max(240, Math.min(560, Math.max(box.w, box.h))));
  if (how === 'replace' || how === 'update') {
    const el = await toImageEl(canvas, fitInto(box, size), meta, 'sketch');
    store.commitSwap(sketchIds, [el]);
    store.setSelection([el.id]);
    reveal.figure(canvas, el);
    return el.id;
  }
  const at = placeBeside(box, size, [...cardBoxes(), ...inkBoxes(new Set(sketchIds))]);
  const el = await toImageEl(canvas, at, meta, 'sketch');
  store.commitAdd([el]);
  store.setSelection([el.id]);
  reveal.figure(canvas, el);
  return el.id;
}

/** 这段原题已确认的识别结果（取自它生成的任一张根题卡）。 */
export function confirmedOfSource(sourceIds: readonly string[]): ConfirmedUnderstanding | null {
  const key = sourceKeyOf(sourceIds);
  const c = store.board.cards.find((x) => x.source && sourceKeyOf(x.source.elementIds) === key);
  return c?.source?.confirmed ?? null;
}

export function removeBoardFigure(id: string) {
  store.commitRemove([id]);
}
