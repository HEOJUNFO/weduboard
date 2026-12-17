import type { BBox, Vec, Viewport } from './types';

// 约定：screen = (world - viewport.xy) * zoom
//       world  = screen / zoom + viewport.xy
// 「screen」指相对画布元素左上角的 CSS 像素（已减去 getBoundingClientRect 的 left/top），
// devicePixelRatio 只在 renderer 设置 canvas 变换时参与，不进入数据。

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export function screenToWorld(vp: Viewport, p: Vec): Vec {
  return { x: p.x / vp.zoom + vp.x, y: p.y / vp.zoom + vp.y };
}

export function worldToScreen(vp: Viewport, p: Vec): Vec {
  return { x: (p.x - vp.x) * vp.zoom, y: (p.y - vp.y) * vp.zoom };
}

export function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** 以屏幕点为锚缩放：锚点下的世界坐标保持不动。 */
export function zoomAt(vp: Viewport, anchor: Vec, nextZoom: number): Viewport {
  const z = clampZoom(nextZoom);
  const w = screenToWorld(vp, anchor);
  return { x: w.x - anchor.x / z, y: w.y - anchor.y / z, zoom: z };
}

/** 按屏幕像素平移。 */
export function panBy(vp: Viewport, dxScreen: number, dyScreen: number): Viewport {
  return { ...vp, x: vp.x - dxScreen / vp.zoom, y: vp.y - dyScreen / vp.zoom };
}

/** 当前视口覆盖的世界坐标范围。 */
export function visibleWorld(vp: Viewport, cssW: number, cssH: number): BBox {
  return { minX: vp.x, minY: vp.y, maxX: vp.x + cssW / vp.zoom, maxY: vp.y + cssH / vp.zoom };
}

/** 让世界包围盒居中并完整显示。 */
export function fitBBox(b: BBox, cssW: number, cssH: number, padding = 60, maxZoom = 2): Viewport {
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const z = clampZoom(Math.min((cssW - padding * 2) / bw, (cssH - padding * 2) / bh, maxZoom));
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  return { x: cx - cssW / 2 / z, y: cy - cssH / 2 / z, zoom: z };
}
