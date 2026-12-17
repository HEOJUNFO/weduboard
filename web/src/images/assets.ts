// 插图资源的内存缓存与本地持久化。
//
// - 板书元素只引用 assetId；图片本体（压缩后的 Blob）存 IndexedDB assets 库。
// - 画布绘制需要同步可用的图像源：这里把 Blob 解码成 ImageBitmap（不支持时用 <img>，
//   object URL 在图片加载完成后立即 revoke，不长期持有）。
// - 「只在内存」的资源（临时画布、写库失败前）标记 persisted=false，自动保存或另存板书时先补写，
//   保证不会出现「板书存了、图片没存」。演示教程中不允许插图，因此演示板的图不会进入真实库。
import { db, type AssetRecord } from '../persistence/storage';
import { assetIdsOf, canCollectAsset } from './imageFormat';
import { cardsAssetIds, paperAssetIds } from '../figures/model';
import { listBankAssetIds } from '../bank/api';

export type Drawable = ImageBitmap | HTMLImageElement | HTMLCanvasElement;

interface Entry {
  state: 'loading' | 'ready' | 'missing' | 'error';
  source?: Drawable;
  /** 尚未写入 IndexedDB 时持有 Blob */
  record?: AssetRecord;
  persisted: boolean;
  promise?: Promise<void>;
}

const cache = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;

export const assetsVersion = () => version;
export function subscribeAssets(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function changed() {
  version++;
  for (const fn of listeners) fn();
}

function closeSource(s?: Drawable) {
  if (s && 'close' in s && typeof s.close === 'function') s.close();
}

/** 把 Blob 解码为可同步绘制的图像源。 */
export async function decodeBlob(blob: Blob): Promise<Drawable> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch {
      /* 某些浏览器不支持选项，回退到 <img> */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = url;
    });
    return img;
  } finally {
    // 已解码的 <img> 在 revoke 后仍可绘制
    URL.revokeObjectURL(url);
  }
}

const toBlob = (r: AssetRecord) => (r.blob instanceof Blob ? r.blob : new Blob([r.blob], { type: r.mime }));

function load(id: string): Entry {
  const e: Entry = { state: 'loading', persisted: true };
  cache.set(id, e);
  e.promise = (async () => {
    try {
      const rec = await db.getAsset(id);
      if (!rec) {
        e.state = 'missing';
        return;
      }
      e.source = await decodeBlob(toBlob(rec));
      e.state = 'ready';
    } catch {
      e.state = 'error';
      // 读失败（例如数据库暂时不可用）：允许稍后重试
      setTimeout(() => {
        if (cache.get(id) === e) cache.delete(id);
      }, 3000);
    } finally {
      if (cache.get(id) === e) changed();
    }
  })();
  return e;
}

/** 渲染时同步取图：未加载则触发加载并返回 null（加载完成后会通知重绘）。 */
export function getImageSource(id: string): { state: Entry['state']; source?: Drawable } {
  const e = cache.get(id) ?? load(id);
  return e;
}

/** 新插入的图片：直接放入缓存（尚未持久化）。 */
export function registerAsset(rec: AssetRecord, source: Drawable) {
  cache.set(rec.id, { state: 'ready', source, record: rec, persisted: false });
  changed();
}

export function forgetAsset(id: string) {
  const e = cache.get(id);
  if (!e) return;
  closeSource(e.source);
  cache.delete(id);
  changed();
}

/** 是否有尚未写入本机数据库的资源被板书引用。 */
export function hasUnsavedAssets(elements: readonly unknown[], cards?: readonly unknown[]): boolean {
  return [...assetIdsOf(elements), ...(cards ? cardsAssetIds(cards) : [])].some((id) => cache.get(id)?.persisted === false);
}

/** 把板书引用的「只在内存」的资源写入 IndexedDB。任一失败即抛错（调用方据此不保存板书）。 */
export async function persistBoardAssets(elements: readonly unknown[], cards?: readonly unknown[]): Promise<void> {
  for (const id of assetIdsOf(elements)) await persistAsset(id);
  // 题卡题图（含版本历史）同样先落盘：不会出现「题卡已存、题图丢失」
  if (cards) for (const id of cardsAssetIds(cards)) await persistAsset(id);
}

/** 写入一组只在内存中的资源（试卷保存前调用）。 */
export async function persistAssetIds(ids: Iterable<string>): Promise<void> {
  for (const id of ids) await persistAsset(id);
}

/** 是否持有该资源的内存记录（例如刚截取、尚未落盘的题图）。 */
export const isAssetInMemory = (id: string) => cache.get(id)?.persisted === false;

export async function persistAsset(id: string): Promise<void> {
  const e = cache.get(id);
  if (!e || e.persisted || !e.record) return;
  try {
    await db.putAsset(e.record);
  } catch (err) {
    if (err instanceof Error && err.name === 'DataCloneError' && e.record.blob instanceof Blob) {
      // 老浏览器不支持在 IndexedDB 中存 Blob：退化为 ArrayBuffer
      await db.putAsset({ ...e.record, blob: await e.record.blob.arrayBuffer() });
    } else throw new Error(storageErrorMessage(err));
  }
  e.persisted = true;
  e.record = undefined;
}

/** 等待一组资源加载完成；返回无法读取的资源 id。用于快照、导出前确保图片真实绘入。 */
export async function ensureAssets(elements: readonly unknown[]): Promise<string[]> {
  return ensureAssetIds(assetIdsOf(elements));
}

/** 按 id 等待资源加载完成；返回无法读取的 id。 */
export async function ensureAssetIds(list: readonly string[]): Promise<string[]> {
  const ids = [...new Set(list)];
  for (const id of ids) {
    let e = cache.get(id);
    if (e?.state === 'error') {
      cache.delete(id);
      e = undefined;
    }
    await (e ?? load(id)).promise;
  }
  return ids.filter((id) => cache.get(id)?.state !== 'ready');
}

/** 切换板书后释放不再被引用、且已持久化的解码图像（只在内存的资源绝不释放）。 */
export function pruneAssets(keep: Iterable<string>) {
  const k = new Set(keep);
  let n = 0;
  for (const [id, e] of cache) {
    if (k.has(id) || !e.persisted || e.state === 'loading') continue;
    closeSource(e.source);
    cache.delete(id);
    n++;
  }
  if (n) changed();
}

/** 读取资源本体（备份导出用）。 */
export async function readAssetBlob(id: string): Promise<{ blob: Blob; rec: Omit<AssetRecord, 'blob'> } | null> {
  const e = cache.get(id);
  const rec = e?.record ?? (await db.getAsset(id));
  if (!rec) return null;
  const { blob: _b, ...meta } = rec;
  void _b;
  return { blob: toBlob(rec), rec: meta };
}

/**
 * 删除本机数据库中不再被任何板书（元素、题卡题图及其版本历史）或试卷引用的资源。只在老师主动删除板书后调用。
 * keep：当前内存中仍可能用到的 id（当前板书、撤销/重做历史、教程前保存的会话）。
 * 为避免与「刚插入、板书还没来得及保存」竞争，内存缓存里的资源一律保留；
 * 其他标签页的内存与撤销历史这里看不到，因此无引用资源也要超过 ASSET_GC_MIN_AGE_MS 才删除。
 */
export async function collectGarbage(keep: Iterable<string>): Promise<number> {
  const k = new Set(keep);
  for (const id of cache.keys()) k.add(id);
  const boards = await db.allBoards();
  for (const b of boards) {
    const els = (b as { elements?: unknown }).elements;
    if (Array.isArray(els)) for (const id of assetIdsOf(els)) k.add(id);
    // 题卡题图 / 解析图 / 版本历史 / 生成时父题快照里的图
    for (const id of cardsAssetIds((b as { cards?: unknown }).cards)) k.add(id);
  }
  // 试卷是独立快照：组卷后即使白板题卡被删，试卷里的图也不能被清理
  for (const p of await db.listPapers()) for (const id of paperAssetIds(p)) k.add(id);
  // 题库是独立资产：删除板书时不能误删题库引用的题图/解析图
  try {
    for (const id of await listBankAssetIds()) k.add(id);
  } catch {
    /* 离线或无后端模拟环境忽略 */
  }
  let n = 0;
  for (const key of await db.listAssetKeys()) {
    if (typeof key === 'string' && canCollectAsset(key, k)) {
      await db.deleteAsset(key);
      n++;
    }
  }
  return n;
}

export function storageErrorMessage(e: unknown): string {
  const name = (e as { name?: string } | null)?.name ?? '';
  const msg = e instanceof Error ? e.message : String(e);
  if (name === 'QuotaExceededError' || /quota|空间不足/i.test(msg))
    return '本机浏览器存储空间不足，图片未能保存。请删除不用的板书或导出备份后清理，再重试；已有板书未受影响。';
  return `图片未能写入本机数据库：${msg}`;
}
