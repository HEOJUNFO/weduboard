// 题图资源：把老师确认的裁剪结果编码为 PNG，存入现有 assets 库（与白板插图同一套机制）。
// 题卡/试卷只保存 FigureRef（assetId + 摘要 + 裁剪框），不保存图片数据。
// 全程只在本机处理，不发送到任何服务。
import type { FigureRef } from '../ai/types';
import { uid } from '../lib/id';
import { makeAssetId } from '../images/imageFormat';
import { forgetAsset, persistAsset, readAssetBlob, registerAsset } from '../images/assets';
import { persistAllowed } from '../persistence/autosave';

/** 题图长边上限：PDF 与投屏足够清晰，也不让本机存储膨胀 */
export const FIGURE_MAX_SIDE = 1280;

async function digest(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle && globalThis.isSecureContext) {
    const buf = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
    return Array.from(new Uint8Array(buf).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 16777619) >>> 0;
    h2 = Math.imul(h2 ^ bytes[i], 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** 从源画布裁出 [x,y,w,h]（源像素），长边压到 FIGURE_MAX_SIDE，白底。 */
export function cropCanvas(src: CanvasImageSource & { width: number; height: number }, crop: [number, number, number, number]): HTMLCanvasElement {
  const [x, y, w, h] = crop;
  const k = Math.min(1, FIGURE_MAX_SIDE / Math.max(w, h));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w * k));
  out.height = Math.max(1, Math.round(h * k));
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, x, y, w, h, 0, 0, out.width, out.height);
  return out;
}

/** 把生图模型返回的 data URL 绘制到规范尺寸的白底 Canvas 上（长边上限 FIGURE_MAX_SIDE）。 */
export async function dataUrlToCanvas(dataUrl: string): Promise<HTMLCanvasElement> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法解码生图模型返回的图片'));
    el.src = dataUrl;
  });
  const w = Math.max(1, img.naturalWidth || img.width);
  const h = Math.max(1, img.naturalHeight || img.height);
  const k = Math.min(1, FIGURE_MAX_SIDE / Math.max(w, h));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w * k));
  out.height = Math.max(1, Math.round(h * k));
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, out.width, out.height);
  return out;
}

/**
 * 把裁剪结果存为资源并返回引用。能写库时立即写；临时画布（数据库不可用）时先只在内存，
 * 随板书保存时一并写入（autosave 会先写题卡引用的资源，再写板书）。
 */
export async function createFigureAsset(canvas: HTMLCanvasElement, meta: Pick<FigureRef, 'origin' | 'crop' | 'originRef' | 'reuse'>): Promise<FigureRef> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('浏览器无法生成题图（画布可能过大）');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const sha = await digest(bytes);
  const id = makeAssetId(uid());
  registerAsset({ id, blob, mime: 'image/png', width: canvas.width, height: canvas.height, bytes: blob.size, createdAt: Date.now() }, canvas);
  if (persistAllowed()) {
    try {
      await persistAsset(id);
    } catch (e) {
      forgetAsset(id);
      throw e;
    }
  }
  const ref: FigureRef = { assetId: id, sha, width: canvas.width, height: canvas.height, origin: meta.origin, attachedAt: Date.now() };
  if (meta.crop) ref.crop = meta.crop.map((v) => Math.round(v)) as FigureRef['crop'];
  if (meta.originRef) ref.originRef = meta.originRef;
  if (meta.reuse) ref.reuse = meta.reuse;
  return ref;
}

/** 复用已有题图（父题图）：同一资源、新的引用元数据。图片不复制，GC 按引用计数保留。 */
export function reuseFigureRef(src: FigureRef, meta: Pick<FigureRef, 'origin' | 'originRef' | 'reuse'>): FigureRef {
  return { ...src, origin: meta.origin, originRef: meta.originRef, reuse: meta.reuse, attachedAt: Date.now() };
}

/** 读出资源为 data URL（只用于本机导出 PDF / 预览发送内容），读不到返回 null。 */
export async function assetDataUrl(id: string): Promise<string | null> {
  const r = await readAssetBlob(id).catch(() => null);
  if (!r) return null;
  return new Promise((resolve) => {
    const fr = new FileReader();
    fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : null);
    fr.onerror = () => resolve(null);
    fr.readAsDataURL(r.blob);
  });
}

/** 批量读取导出所需的题图；返回 id → data URL 与读不到的 id。 */
export async function loadFigureUrls(ids: Iterable<string>): Promise<{ urls: Map<string, string>; failed: string[] }> {
  const urls = new Map<string, string>();
  const failed: string[] = [];
  for (const id of new Set(ids)) {
    const u = await assetDataUrl(id);
    if (u) urls.set(id, u);
    else failed.push(id);
  }
  return { urls, failed };
}
