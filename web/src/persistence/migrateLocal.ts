// 一次性迁移：把这个浏览器 IndexedDB 里的旧数据（板书、题卡与版本、试卷、图片、快照、上次打开的板书/试卷）导入服务器 SQLite。
// - 每个浏览器只导入一次（本机 meta 记 serverImport）；服务器连不上就推迟到下次启动，不影响使用。
// - 先传图片（服务器已有的跳过），再一次性提交其余数据：服务器在一个事务里合并（同 id 取较新的），全部成功才算完成。
// - 导入 id 在发送前就记在本机：网络中断后重试不会重复计入（服务器按 importId 去重）。
// - 原 IndexedDB 数据一律不删除：导入成功后它继续作为离线镜像；失败则原样保留，下次启动再试。
import type { AssetRecord } from './db';
import { getJson, request, sendJson } from './api';

export const IMPORT_FLAG = 'serverImport';
const IMPORT_ID = 'serverImportId';
const META_KEYS = ['lastBoardId', 'lastPaperId'];
const ASSET_CHUNK = 200;

export interface LocalSource {
  allBoards(): Promise<unknown[]>;
  listPapers(): Promise<unknown[]>;
  getMeta<T>(key: string): Promise<T | undefined>;
  setMeta(key: string, v: unknown): Promise<void>;
  listSnapshots(): Promise<[string, string][]>;
  listAssetKeys(): Promise<IDBValidKey[]>;
  getAsset(id: string): Promise<AssetRecord | undefined>;
}

export interface ImportSummaryLite {
  replayed: boolean;
  boards: { added: number; updated: number; kept: number; invalid: number };
  papers: { added: number; updated: number; kept: number; invalid: number };
  meta: number;
  snapshots: number;
}

export interface ImportApi {
  existingAssets(ids: string[]): Promise<string[]>;
  putAsset(a: AssetRecord): Promise<void>;
  importBundle(b: { importId: string; device: string; boards: unknown[]; papers: unknown[]; meta: Record<string, unknown>; snapshots: { hash: string; data: string }[] }): Promise<ImportSummaryLite>;
}

export type ImportOutcome =
  | { kind: 'already' }
  | { kind: 'empty' }
  | { kind: 'deferred'; reason: string }
  | { kind: 'failed'; error: string }
  | { kind: 'done'; summary: ImportSummaryLite; assets: { uploaded: number; existing: number; unreadable: number } };

export const httpImportApi: ImportApi = {
  async existingAssets(ids) {
    return (await sendJson<{ ids: string[] }>('/assets/exists', 'POST', { ids })).ids;
  },
  async putAsset(a) {
    const body = a.blob instanceof Blob ? a.blob : new Blob([a.blob], { type: a.mime });
    await request(`/assets/${encodeURIComponent(a.id)}?w=${a.width}&h=${a.height}&createdAt=${a.createdAt}`, { method: 'PUT', body, contentType: a.mime, timeoutMs: 120_000 });
  },
  async importBundle(b) {
    return (await request('/import', { method: 'POST', json: b, timeoutMs: 300_000 })).json() as Promise<ImportSummaryLite>;
  },
};

/** 服务器是否可达（导入前探测；不可达就推迟）。 */
export async function serverReachable(): Promise<boolean> {
  try {
    await getJson('/status');
    return true;
  } catch {
    return false;
  }
}

const strip = (v: unknown) => {
  if (!v || typeof v !== 'object') return v;
  const { __rev, tutorial, ...rest } = v as Record<string, unknown>;
  void __rev;
  void tutorial;
  return rest;
};

export async function importLocalData(local: LocalSource, api: ImportApi, opts: { device?: string; reachable?: () => Promise<boolean>; onProgress?: (msg: string) => void } = {}): Promise<ImportOutcome> {
  let flag: unknown;
  try {
    flag = await local.getMeta(IMPORT_FLAG);
  } catch (e) {
    // 本机数据库都打不开：没有可导入的（或暂时读不到），不阻塞启动
    return { kind: 'deferred', reason: e instanceof Error ? e.message : String(e) };
  }
  if (flag && typeof flag === 'object' && (flag as { done?: boolean }).done) return { kind: 'already' };
  if (opts.reachable && !(await opts.reachable())) return { kind: 'deferred', reason: '服务器暂时连不上' };
  try {
    const boards = (await local.allBoards()).filter((b) => !!b && typeof b === 'object' && typeof (b as { id?: unknown }).id === 'string').map(strip);
    const papers = (await local.listPapers()).filter((p) => !!p && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string').map(strip);
    const assetIds = (await local.listAssetKeys()).filter((k): k is string => typeof k === 'string');
    const snapshots = (await local.listSnapshots()).map(([hash, data]) => ({ hash, data }));
    const meta: Record<string, unknown> = {};
    for (const k of META_KEYS) {
      const v = await local.getMeta(k);
      if (v !== undefined) meta[k] = v;
    }
    if (!boards.length && !papers.length && !assetIds.length) {
      await local.setMeta(IMPORT_FLAG, { done: true, at: Date.now(), empty: true });
      return { kind: 'empty' };
    }
    let importId = await local.getMeta<string>(IMPORT_ID);
    if (!importId) {
      importId = `imp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      await local.setMeta(IMPORT_ID, importId);
    }
    // 1. 图片：服务器已有的跳过
    const existing = new Set<string>();
    for (let i = 0; i < assetIds.length; i += ASSET_CHUNK) for (const id of await api.existingAssets(assetIds.slice(i, i + ASSET_CHUNK))) existing.add(id);
    let uploaded = 0;
    let unreadable = 0;
    const todo = assetIds.filter((id) => !existing.has(id));
    for (const [i, id] of todo.entries()) {
      opts.onProgress?.(`正在导入图片 ${i + 1}/${todo.length}…`);
      const rec = await local.getAsset(id);
      if (!rec) {
        unreadable++;
        continue;
      }
      await api.putAsset(rec);
      uploaded++;
    }
    // 2. 其余数据：服务器单个事务合并
    opts.onProgress?.(`正在导入 ${boards.length} 块板书、${papers.length} 份试卷…`);
    const summary = await api.importBundle({ importId, device: opts.device ?? '', boards, papers, meta, snapshots });
    await local.setMeta(IMPORT_FLAG, { done: true, at: Date.now(), importId, summary });
    return { kind: 'done', summary, assets: { uploaded, existing: existing.size, unreadable } };
  } catch (e) {
    return { kind: 'failed', error: e instanceof Error ? e.message : String(e) };
  }
}

/** 导入结果的提示文字（成功时）。 */
export function importNotice(o: Extract<ImportOutcome, { kind: 'done' }>): string {
  const b = o.summary.boards;
  const p = o.summary.papers;
  const nb = b.added + b.updated;
  const np = p.added + p.updated;
  return `已把这个浏览器里的旧数据导入服务器数据库：${nb} 块板书、${np} 份试卷、${o.assets.uploaded} 张图片${b.kept + p.kept ? `（${b.kept + p.kept} 项服务器上已有更新版本，保留服务器的）` : ''}。浏览器里的原数据保留未删除，作为离线缓存。`;
}
