// PNG 导出：真实画布渲染（与屏幕同样的笔锋），白底；整板导出时题卡以「不含答案」形式绘入。
// 整板 PNG 所见即所得：被收起分支里的题卡不导出，收起的题卡下方画「+N 道子题已收起」标记。
import { store } from '../board/store';
import { drawElement } from '../board/render';
import { elementsBBox, expandBBox, isEmptyBBox, unionBBox } from '../board/geometry';
import type { BBox } from '../board/types';
import { questionBlock, offscreen, fontsReady, imagesReady } from './questionHtml';
import { downloadBlob, safeName, stamp } from './download';
import { ensureAssets } from '../images/assets';
import { exportFigureIds } from '../figures/model';
import { loadFigureUrls } from '../figures/figureAssets';
import { buildIndex, collapseInfo } from '../cards/tree';

const MAX_SIDE = 8000;
const FOLD_TAG_H = 22;

/** 收起标记：右对齐在题卡下方的小标签（世界坐标） */
function drawFoldTag(ctx: CanvasRenderingContext2D, right: number, top: number, n: number) {
  const text = `+${n} 道子题已收起`;
  ctx.save();
  ctx.font = '600 12px "PingFang SC","Microsoft YaHei",sans-serif';
  const w = ctx.measureText(text).width + 18;
  const x = right - w;
  ctx.fillStyle = '#eef2fb';
  ctx.strokeStyle = '#9fb2e6';
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, top, w, FOLD_TAG_H, FOLD_TAG_H / 2);
  else ctx.rect(x, top, w, FOLD_TAG_H);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#2b59c3';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 9, top + FOLD_TAG_H / 2);
  ctx.restore();
}

export async function exportPng(opts: { elementIds?: string[]; includeCards: boolean }) {
  const els = opts.elementIds ? store.getElements(opts.elementIds) : store.board.elements;
  const all = store.board.cards;
  const fold = collapseInfo(buildIndex(all));
  const number = new Map(all.map((c, i) => [c.id, i]));
  const cards = opts.includeCards ? all.filter((c) => !fold.hidden.has(c.id)) : [];
  if (!els.length && !cards.length) throw new Error('没有可导出的内容');
  // 插图必须真实绘入，不能导出成「加载中」占位
  const missing = await ensureAssets(els);
  if (missing.length) throw new Error(`有 ${missing.length} 张图片未能从本机读取，已取消导出（避免导出缺图的结果）`);

  // 先渲染题卡，得到真实高度
  const cardImgs: { x: number; y: number; w: number; h: number; canvas: HTMLCanvasElement; folded: number }[] = [];
  if (cards.length) {
    const { default: html2canvas } = await import('html2canvas');
    await fontsReady();
    // 题卡以「不含答案」形式绘入：只取题图，不取解析图；缺图的题卡画「待补图」框
    const { urls } = await loadFigureUrls(cards.flatMap((c) => exportFigureIds(c.question, 'student')));
    for (const c of cards) {
      const i = number.get(c.id) ?? 0; // 题号与白板一致（隐藏的题卡不重新编号）
      const { root, dispose } = offscreen(c.w);
      try {
        root.style.padding = '12px 14px';
        root.style.border = '1px solid #d6d5d0';
        root.style.borderRadius = '12px';
        root.style.boxSizing = 'border-box';
        root.append(questionBlock(c.question, { index: i, withAnswer: false, demo: c.demo, tutorial: c.tutorial, figures: urls }));
        await imagesReady(root);
        const canvas = await html2canvas(root, { scale: 2, backgroundColor: '#ffffff', logging: false });
        cardImgs.push({ x: c.x, y: c.y, w: c.w, h: root.offsetHeight, canvas, folded: fold.hiddenCount.get(c.id) ?? 0 });
      } finally {
        dispose();
      }
    }
  }

  let bbox: BBox = els.length ? elementsBBox(els) : { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const ci of cardImgs) bbox = unionBBox(bbox, { minX: ci.x, minY: ci.y, maxX: ci.x + ci.w, maxY: ci.y + ci.h + (ci.folded ? FOLD_TAG_H + 6 : 0) });
  if (isEmptyBBox(bbox)) throw new Error('没有可导出的内容');
  bbox = expandBBox(bbox, 32);
  const ww = bbox.maxX - bbox.minX;
  const wh = bbox.maxY - bbox.minY;
  const scale = Math.min(2, MAX_SIDE / Math.max(ww, wh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(ww * scale);
  canvas.height = Math.ceil(wh * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, -bbox.minX * scale, -bbox.minY * scale);
  for (const el of els) drawElement(ctx, el);
  for (const ci of cardImgs) {
    ctx.drawImage(ci.canvas, ci.x, ci.y, ci.w, ci.h);
    if (ci.folded) drawFoldTag(ctx, ci.x + ci.w, ci.y + ci.h + 6, ci.folded);
  }

  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('浏览器无法生成 PNG（画布可能过大）');
  downloadBlob(blob, `${safeName(store.board.title)}-${opts.elementIds ? '选区' : '整板'}-${stamp()}.png`);
}
