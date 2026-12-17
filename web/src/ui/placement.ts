// 浮层定位（纯函数，check:ux 验证）：下拉框、右键菜单、组合输入框共用。始终完整落在视口内。

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const M = 8;

/**
 * 锚在触发器下方（放不下就翻到上方；上下都放不下就选空间大的一侧并限制高度）。
 * 水平方向与触发器左对齐，超出右边界则左移，最小留 8px 边距。
 */
export function placeBelow(anchor: Box, pop: { width: number; height: number }, vw: number, vh: number, gap = 4): Box & { maxHeight: number; flipped: boolean } {
  const width = Math.min(pop.width, vw - 2 * M);
  let left = Math.min(Math.max(M, anchor.left), vw - width - M);
  if (!Number.isFinite(left)) left = M;
  const below = vh - (anchor.top + anchor.height) - gap - M;
  const above = anchor.top - gap - M;
  const fitsBelow = pop.height <= below;
  const flipped = !fitsBelow && above > below;
  const maxHeight = Math.max(80, Math.floor(flipped ? above : below));
  const height = Math.min(pop.height, maxHeight);
  const top = flipped ? anchor.top - gap - height : anchor.top + anchor.height + gap;
  return { left, top: Math.max(M, top), width, height, maxHeight, flipped };
}

/** 右键菜单：放在指针右下；超出右/下边界时翻到左/上；仍超出则贴边。 */
export function placeAtPoint(x: number, y: number, pop: { width: number; height: number }, vw: number, vh: number): { left: number; top: number; maxHeight: number } {
  const w = Math.min(pop.width, vw - 2 * M);
  const h = Math.min(pop.height, vh - 2 * M);
  let left = x + w + M > vw ? x - w : x;
  let top = y + h + M > vh ? y - h : y;
  left = Math.min(Math.max(M, left), vw - w - M);
  top = Math.min(Math.max(M, top), vh - h - M);
  return { left, top, maxHeight: vh - 2 * M };
}
