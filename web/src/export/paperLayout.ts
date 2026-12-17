// 试卷分页（纯函数）：按题目块排版到固定高度的页面上。
// - 放得下就整块放；放不下且块不超过一页 → 整块移到下一页（不横切题目）
// - 节标题（keepWithNext）不与下一题分离
// - 超过一页的块才切开：优先在 findBreak 给出的空白行处切，并为「续下页 / 接上页」标记预留高度

export interface LBlock {
  h: number;
  keepWithNext?: boolean;
}

export interface Placement {
  block: number;
  /** 块内源区间（CSS px） */
  y0: number;
  y1: number;
  /** 在页面内容区中的位置（CSS px） */
  top: number;
  /** 本片之前需画「接上页」标记（标记位于 top 之上） */
  contBefore: boolean;
  /** 本片之后需画「续下页」标记（标记位于片段下方） */
  contAfter: boolean;
}

export interface LayoutOpts {
  /** 续页标记高度 */
  contH: number;
  /** 超长块在当前页起排所需的最小剩余高度 */
  minSlice: number;
}

export function layoutPages(
  blocks: LBlock[],
  pageH: number,
  findBreak: (block: number, from: number, to: number) => number,
  opts: LayoutOpts = { contH: 22, minSlice: 200 },
): Placement[][] {
  const { contH } = opts;
  const pages: Placement[][] = [[]];
  let cursor = 0;
  const newPage = () => {
    pages.push([]);
    cursor = 0;
  };
  const place = (p: Placement) => pages[pages.length - 1].push(p);

  blocks.forEach((b, i) => {
    const h = Math.max(1, Number.isFinite(b.h) ? b.h : 1);
    const next = blocks[i + 1];
    const need = b.keepWithNext && next ? h + Math.min(Math.max(1, next.h), pageH * 0.25) : h;

    if (need <= pageH - cursor) {
      place({ block: i, y0: 0, y1: h, top: cursor, contBefore: false, contAfter: false });
      cursor += h;
      return;
    }
    if (h <= pageH) {
      if (cursor > 0) newPage();
      place({ block: i, y0: 0, y1: h, top: cursor, contBefore: false, contAfter: false });
      cursor += h;
      return;
    }

    // 超过一页：切开
    if (cursor > 0 && pageH - cursor < Math.max(opts.minSlice, pageH * 0.35)) newPage();
    let from = 0;
    for (let guard = 0; guard < 10000; guard++) {
      const topRes = from > 0 ? contH : 0;
      const avail = pageH - cursor - topRes;
      if (h - from <= avail) {
        place({ block: i, y0: from, y1: h, top: cursor + topRes, contBefore: from > 0, contAfter: false });
        cursor += topRes + (h - from);
        return;
      }
      const sliceMax = Math.max(1, avail - contH);
      let br = findBreak(i, from, from + sliceMax);
      if (!(Number.isFinite(br) && br > from + sliceMax * 0.3 && br <= from + sliceMax)) br = from + sliceMax;
      place({ block: i, y0: from, y1: br, top: cursor + topRes, contBefore: from > 0, contAfter: true });
      newPage();
      from = br;
    }
  });

  if (pages.length > 1 && pages[pages.length - 1].length === 0) pages.pop();
  return pages;
}
