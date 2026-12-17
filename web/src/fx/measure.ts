// 从卡片真实渲染出来的版面取形状（给点云撒点用）：外框、每一行文字的行框、角标 / 按钮 / 图。
// 坐标换算到卡片局部（CSS 像素 = 世界单位，与画布缩放无关）。只读 DOM，不改动它。
import type { Shape } from './pointcloud';

const FILL_SEL = '.badge, .qcard-no, .draft-tag, .src-pill, .answer-fold, .q-k, button, .seg, .figure-box, canvas, img';
const EDGE_SEL = '.qcard-foot, .card-answer, .figure-box';
const MAX_SHAPES = 700;

export function measureShapes(node: HTMLElement): { shapes: Shape[]; w: number; h: number } {
  const w = node.offsetWidth;
  const h = node.offsetHeight;
  const box = node.getBoundingClientRect();
  // 画布缩放：屏幕上的宽度 / 版面宽度
  const z = w > 0 ? box.width / w : 1;
  const local = (r: DOMRect) => ({ x: (r.left - box.left) / z, y: (r.top - box.top) / z, w: r.width / z, h: r.height / z });
  const shapes: Shape[] = [{ kind: 'edge', x: 0, y: 0, w, h, weight: 1.2 }];
  // 文字行：逐个文本节点取行框（一行一个矩形，KaTeX 公式同样是文本节点）
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
    acceptNode: (t) => ((t.textContent ?? '').trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const range = document.createRange();
  for (let t = walker.nextNode(); t && shapes.length < MAX_SHAPES; t = walker.nextNode()) {
    range.selectNodeContents(t);
    for (const r of Array.from(range.getClientRects())) {
      if (r.width < 1 || r.height < 1) continue;
      const l = local(r);
      if (l.x > w || l.y > h || l.x + l.w < 0 || l.y + l.h < 0) continue;
      shapes.push({ kind: 'text', ...l, weight: 1 });
      if (shapes.length >= MAX_SHAPES) break;
    }
  }
  for (const el of Array.from(node.querySelectorAll<HTMLElement>(FILL_SEL))) {
    if (shapes.length >= MAX_SHAPES) break;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    shapes.push({ kind: 'fill', ...local(r), weight: el.matches('canvas, img, .figure-box') ? 2.2 : 1.4 });
  }
  for (const el of Array.from(node.querySelectorAll<HTMLElement>(EDGE_SEL))) {
    if (shapes.length >= MAX_SHAPES) break;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    shapes.push({ kind: 'edge', ...local(r), weight: 0.5 });
  }
  return { shapes, w, h };
}
