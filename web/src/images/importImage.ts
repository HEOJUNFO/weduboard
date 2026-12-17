// 把老师选中的本地图片文件转换为可存储的插图资源（只在本机处理，不上传）。
// 1. 校验：文件大小、魔数格式（拒绝 SVG 等）、文件头像素尺寸
// 2. 解码：按 EXIF 方向转正（createImageBitmap imageOrientation: 'from-image'；<img> 回退时由浏览器默认 image-orientation 处理）
//    GIF 只取第一帧
// 3. 重新编码：长边压到 STORE_MAX_SIDE 以内；重新编码同时去掉了 EXIF（含 GPS 等隐私信息）与文件中夹带的其他数据
import {
  ImageImportError,
  MAX_STORED_BYTES,
  checkDimensions,
  checkFileSize,
  describeUnsupported,
  makeAssetId,
  preferredOutput,
  readDimensions,
  sniffKind,
  storeSize,
} from './imageFormat';
import type { AssetRecord } from '../persistence/storage';
import { uid } from '../lib/id';

const HEADER_BYTES = 512 * 1024;

function canvasToBlob(c: HTMLCanvasElement, type: string, q?: number): Promise<Blob | null> {
  return new Promise((r) => c.toBlob(r, type, q));
}

async function decodeFile(file: Blob): Promise<{ src: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bm = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { src: bm, width: bm.width, height: bm.height, close: () => bm.close() };
    } catch {
      /* 回退到 <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode'));
      img.src = url;
    });
    return { src: img, width: img.naturalWidth, height: img.naturalHeight, close: () => undefined };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 逐级减半缩小，避免一次大比例缩放产生锯齿/摩尔纹。 */
function downscale(src: CanvasImageSource, sw: number, sh: number, tw: number, th: number, opaque: boolean): HTMLCanvasElement {
  let cur: CanvasImageSource = src;
  let cw = sw;
  let ch = sh;
  while (cw / 2 >= tw * 1.05 && ch / 2 >= th * 1.05) {
    const nw = Math.round(cw / 2);
    const nh = Math.round(ch / 2);
    const c = document.createElement('canvas');
    c.width = nw;
    c.height = nh;
    const x = c.getContext('2d')!;
    x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, nw, nh);
    cur = c;
    cw = nw;
    ch = nh;
  }
  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  const ctx = out.getContext('2d')!;
  if (opaque) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, tw, th);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, tw, th);
  return out;
}

export interface PreparedImage {
  record: AssetRecord;
  /** 可直接绘制的图像（即压缩后的画布） */
  canvas: HTMLCanvasElement;
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  const name = file.name || '图片';
  const sizeErr = checkFileSize(name, file.size);
  if (sizeErr) throw new ImageImportError(sizeErr);
  const head = new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer());
  const kind = sniffKind(head);
  if (!kind) throw new ImageImportError(describeUnsupported(name, file.type, head));
  const dims = readDimensions(kind, head);
  if (dims) {
    const e = checkDimensions(name, dims);
    if (e) throw new ImageImportError(e);
  }

  let decoded: Awaited<ReturnType<typeof decodeFile>>;
  try {
    // 以 Blob 形式重新包装并标注真实类型：不信任文件自带的 MIME
    decoded = await decodeFile(new Blob([file], { type: `image/${kind}` }));
  } catch {
    throw new ImageImportError(`「${name}」无法读取，文件可能已损坏。`);
  }
  try {
    const dErr = checkDimensions(name, { width: decoded.width, height: decoded.height });
    if (dErr) throw new ImageImportError(dErr);
    const t = storeSize(decoded.width, decoded.height);
    let mime: string = preferredOutput(kind);
    let canvas = downscale(decoded.src, decoded.width, decoded.height, t.width, t.height, mime === 'image/jpeg');
    let blob = await canvasToBlob(canvas, mime, 0.9);
    if (blob && blob.size > MAX_STORED_BYTES * 0.5 && mime === 'image/png') {
      // 照片类 PNG 过大：改用 JPEG（透明区域铺白底，白板本身也是白底）
      canvas = downscale(decoded.src, decoded.width, decoded.height, t.width, t.height, true);
      const jpg = await canvasToBlob(canvas, 'image/jpeg', 0.9);
      if (jpg && jpg.size < blob.size) {
        blob = jpg;
        mime = 'image/jpeg';
      }
    }
    if (blob && blob.size > MAX_STORED_BYTES && mime === 'image/jpeg') blob = await canvasToBlob(canvas, 'image/jpeg', 0.78);
    if (!blob) throw new ImageImportError(`「${name}」处理失败：浏览器无法生成图片（可能内存不足）。`);
    if (blob.size > MAX_STORED_BYTES) throw new ImageImportError(`「${name}」压缩后仍超过 ${MAX_STORED_BYTES / 1024 / 1024} MB，请先缩小后再插入。`);
    return {
      record: { id: makeAssetId(uid()), blob, mime, width: t.width, height: t.height, bytes: blob.size, createdAt: Date.now() },
      canvas,
    };
  } finally {
    decoded.close();
  }
}

/** 从拖放/粘贴的数据中取出图片文件（忽略文字、链接等）。 */
export function imageFilesFrom(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  if (dt.items && dt.items.length) {
    for (const it of Array.from(dt.items)) {
      if (it.kind !== 'file') continue;
      const f = it.getAsFile();
      if (f) out.push(f);
    }
  } else {
    for (const f of Array.from(dt.files)) out.push(f);
  }
  return out;
}

export function hasFiles(dt: DataTransfer | null): boolean {
  return !!dt && Array.from(dt.types ?? []).includes('Files');
}
