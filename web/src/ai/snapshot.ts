// 受控栅格快照：白底、统一线宽、长边上限、只含选中元素、留边距、题卡不入快照。
// 同时按空间聚类给出带编号的区域（r1, r2…），识别结果的不确定项可据此定位回选区。
import type { BBox, BoardElement } from '../board/types';
import { elementBBox, elementsBBox, expandBBox, bboxIntersects, unionBBox } from '../board/geometry';
import { drawElement } from '../board/render';

export const SNAPSHOT_MAX_LONG = 1280;
const MAX_SCALE = 2;
const PAD_WORLD = 28;
const UNIFORM_PX = 3;
const MAX_REGIONS = 20;
export const LABEL_COLOR = '#2f6bd8';

export interface SnapshotRegion {
  id: string;
  /** 快照像素坐标 [x, y, w, h] */
  px: [number, number, number, number];
  world: BBox;
  elementIds: string[];
}

export interface Snapshot {
  width: number;
  height: number;
  /** 像素 = (世界 - origin) * scale */
  scale: number;
  origin: { x: number; y: number };
  worldBBox: BBox;
  elementIds: string[];
  regions: SnapshotRegion[];
  /** 不含编号与遮挡的干净底图 */
  base: HTMLCanvasElement;
}

/** 遮挡矩形，快照像素坐标 */
export interface MaskRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

/** 按包围盒邻近做并查集聚类，返回按阅读顺序排列的分组。 */
export function groupElements(els: BoardElement[]): BoardElement[][] {
  if (!els.length) return [];
  const boxes = els.map(elementBBox);
  const hs = boxes.map((b) => b.maxY - b.minY);
  let gap = Math.min(40, Math.max(10, median(hs) * 0.6));
  let groups: number[][] = [];
  for (let pass = 0; pass < 8; pass++) {
    const parent = els.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const ex = boxes.map((b) => expandBBox(b, gap / 2));
    for (let i = 0; i < els.length; i++)
      for (let j = i + 1; j < els.length; j++) if (bboxIntersects(ex[i], ex[j])) parent[find(i)] = find(j);
    const m = new Map<number, number[]>();
    els.forEach((_, i) => {
      const r = find(i);
      if (!m.has(r)) m.set(r, []);
      m.get(r)!.push(i);
    });
    groups = [...m.values()];
    if (groups.length <= MAX_REGIONS) break;
    gap *= 1.6;
  }
  const withBox = groups.map((g) => ({ g, b: g.map((i) => boxes[i]).reduce(unionBBox) }));
  // 阅读顺序：先按行（中心 y 相近视为同一行），再按 x
  const rowH = Math.max(20, median(withBox.map((x) => x.b.maxY - x.b.minY)));
  withBox.sort((a, b) => {
    const ay = (a.b.minY + a.b.maxY) / 2;
    const by = (b.b.minY + b.b.maxY) / 2;
    if (Math.abs(ay - by) > rowH * 0.5) return ay - by;
    return a.b.minX - b.b.minX;
  });
  return withBox.map((x) => x.g.map((i) => els[i]));
}

export function buildSnapshot(els: BoardElement[]): Snapshot {
  const bbox = expandBBox(elementsBBox(els), PAD_WORLD);
  const ww = Math.max(1, bbox.maxX - bbox.minX);
  const wh = Math.max(1, bbox.maxY - bbox.minY);
  const scale = Math.min(MAX_SCALE, SNAPSHOT_MAX_LONG / Math.max(ww, wh));
  const width = Math.max(1, Math.round(ww * scale));
  const height = Math.max(1, Math.round(wh * scale));
  const base = document.createElement('canvas');
  base.width = width;
  base.height = height;
  const ctx = base.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.setTransform(scale, 0, 0, scale, -bbox.minX * scale, -bbox.minY * scale);
  for (const el of els) drawElement(ctx, el, { uniformWidth: UNIFORM_PX / scale, monochrome: '#111111' });
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const regions: SnapshotRegion[] = groupElements(els).map((g, i) => {
    const w = elementsBBox(g);
    const x = (w.minX - bbox.minX) * scale;
    const y = (w.minY - bbox.minY) * scale;
    return {
      id: `r${i + 1}`,
      px: [Math.round(x), Math.round(y), Math.round((w.maxX - w.minX) * scale), Math.round((w.maxY - w.minY) * scale)],
      world: w,
      elementIds: g.map((e) => e.id),
    };
  });
  return { width, height, scale, origin: { x: bbox.minX, y: bbox.minY }, worldBBox: bbox, elementIds: els.map((e) => e.id), regions, base };
}

/** 合成实际发送的图：底图 + 区域编号 + 遮挡块。返回 canvas。 */
export function composeSnapshot(s: Snapshot, masks: MaskRect[], labels = true): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = s.width;
  c.height = s.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(s.base, 0, 0);
  if (labels) {
    ctx.save();
    ctx.font = '600 13px sans-serif';
    ctx.textBaseline = 'top';
    for (const r of s.regions) {
      const [x, y, w, h] = r.px;
      ctx.strokeStyle = 'rgba(47,107,216,0.45)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x - 4.5, y - 4.5, w + 9, h + 9);
      const tw = ctx.measureText(r.id).width + 8;
      const ly = Math.max(0, y - 22);
      ctx.fillStyle = LABEL_COLOR;
      ctx.fillRect(x - 5, ly, tw, 17);
      ctx.fillStyle = '#fff';
      ctx.fillText(r.id, x - 1, ly + 2);
    }
    ctx.restore();
  }
  ctx.fillStyle = '#9aa0a6';
  for (const m of masks) ctx.fillRect(m.x, m.y, m.w, m.h);
  return c;
}

export function canvasToDataUrl(c: HTMLCanvasElement): string {
  const png = c.toDataURL('image/png');
  if (png.length < 2_500_000) return png;
  return c.toDataURL('image/jpeg', 0.88);
}

/** 快照摘要值：SHA-256（安全上下文）或 FNV-1a 兜底，取 16 位十六进制。 */
export async function hashString(s: string): Promise<string> {
  if (globalThis.crypto?.subtle && globalThis.isSecureContext) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return Array.from(new Uint8Array(buf).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
