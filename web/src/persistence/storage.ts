// 应用的数据层门面：与原 IndexedDB 版 db 同一套方法，但「正本」在服务器 SQLite（/api/data）。
//
// 写：先写本机镜像（IndexedDB，尽力而为）→ 放进待同步队列 outbox（IndexedDB 持久化；同一对象只保留最后一次）→ 立即尝试同步。
//     服务器连不上时写入照常「成功」，状态栏显示「N 项改动待同步」；恢复连接（定时重试 / 浏览器 online 事件）后按顺序补发。
//     本机镜像和队列都写不进去、服务器也连不上时才报错——这时内存里的内容还在，界面会明确提示不要关闭页面。
// 读：队列里有未同步的改动 → 以它为准；否则读服务器（并顺手刷新镜像）；服务器连不上 → 读镜像。
// 冲突：保存时带上「我上次看到的版本号」。服务器发现别处改过（409）→ 自动以「两份都保留」重发：
//     服务器把它那份另存为「…（冲突保留 时间）」，当前这份保留原 id，并提示老师。
// 图片：写入顺序先于引用它们的板书（调用方保证），队列按序补发，服务器上不会出现「板书在、图片缺」。
import { inferBoardSubject } from '../subjects/subjects';
import { useSyncExternalStore } from 'react';
import { db as local, type AssetRecord, type BoardSummary, type OutboxRecord } from './db';
import { DataApiError, getJson, isNotFound, isOffline, request, sendJson } from './api';
import type { Board } from '../board/store';
import type { ExamPaper } from '../exam/types';

export type { AssetRecord, BoardSummary } from './db';

// ---------------- 同步状态 ----------------
export interface SyncStatus {
  /** unknown：还没和服务器通过信；online：最近一次请求成功；offline：连不上；error：服务器拒绝（体验码、存储空间等） */
  mode: 'unknown' | 'online' | 'offline' | 'error';
  pending: number;
  message?: string;
  lastSyncAt?: number;
  /** 队列只在内存（本机 IndexedDB 也不可用）：关闭页面会丢失未同步的改动 */
  memoryOnly: boolean;
}

let status: SyncStatus = { mode: 'unknown', pending: 0, memoryOnly: false };
const statusListeners = new Set<() => void>();
function setStatus(patch: Partial<SyncStatus>) {
  const next = { ...status, ...patch };
  if (JSON.stringify(next) === JSON.stringify(status)) return;
  status = next;
  for (const l of statusListeners) l();
}
export const syncStatus = {
  get: () => status,
  subscribe(l: () => void) {
    statusListeners.add(l);
    return () => {
      statusListeners.delete(l);
    };
  },
};
export function useSyncStatus() {
  return useSyncExternalStore(syncStatus.subscribe, syncStatus.get);
}

export type StorageNotice = { kind: 'conflict'; what: 'board' | 'paper'; id: string; copyTitle: string } | { kind: 'dropped'; message: string } | { kind: 'synced'; count: number };
const noticeListeners = new Set<(n: StorageNotice) => void>();
export function onStorageNotice(fn: (n: StorageNotice) => void) {
  noticeListeners.add(fn);
  return () => {
    noticeListeners.delete(fn);
  };
}
const notice = (n: StorageNotice) => noticeListeners.forEach((f) => f(n));

const hasWindow = typeof window !== 'undefined';
let lastFail = 0;
const RETRY_MIN = 2000;
const RETRY_MAX = 30_000;
let retryDelay = RETRY_MIN;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function markOnline() {
  lastFail = 0;
  retryDelay = RETRY_MIN;
  if (status.mode !== 'online') setStatus({ mode: 'online', message: undefined });
}
function markOffline(msg?: string) {
  lastFail = Date.now();
  setStatus({ mode: 'offline', message: msg ?? '服务器暂时连不上' });
  scheduleRetry();
}
/** 刚失败过的几秒内不再等服务器（直接读本机镜像），避免每次读都卡在超时上。 */
const shouldTryServer = () => status.mode !== 'offline' || Date.now() - lastFail > 4000;

function scheduleRetry() {
  if (!hasWindow || retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flush().then(() => {
      if (status.mode === 'offline') {
        retryDelay = Math.min(RETRY_MAX, retryDelay * 2);
        scheduleRetry();
      }
    });
  }, retryDelay);
}
if (hasWindow) {
  window.addEventListener('online', () => {
    retryDelay = RETRY_MIN;
    void flush();
  });
}

/** 立刻检查一次服务器（启动时、点「重试」时用）。 */
export async function probe(): Promise<'online' | 'offline' | 'auth' | 'error'> {
  try {
    await getJson('/status');
    markOnline();
    void flush();
    return 'online';
  } catch (e) {
    if (isOffline(e)) {
      markOffline((e as Error).message);
      return 'offline';
    }
    const auth = e instanceof DataApiError && e.status === 401;
    setStatus({ mode: 'error', message: (e as Error).message });
    return auth ? 'auth' : 'error';
  }
}

// ---------------- 版本号（乐观锁） ----------------
const revs = new Map<string, number>();
type WithRev<T> = T & { __rev?: number };
function stripRev<T>(v: T | undefined): T | undefined {
  if (!v || typeof v !== 'object') return v;
  const { __rev, ...rest } = v as WithRev<Record<string, unknown>>;
  void __rev;
  return rest as T;
}

// ---------------- 待同步队列 ----------------
let queue: Map<string, OutboxRecord> | null = null;
let seq = 0;
let loading: Promise<Map<string, OutboxRecord>> | null = null;
const failures = new Map<string, Error>();

async function loadQueue(): Promise<Map<string, OutboxRecord>> {
  if (queue) return queue;
  if (!loading)
    loading = (async () => {
      const q = new Map<string, OutboxRecord>();
      try {
        for (const r of await local.listOutbox()) {
          q.set(r.key, r);
          seq = Math.max(seq, r.seq);
        }
      } catch {
        /* 本机库不可用：只用内存队列 */
      }
      queue = q;
      setStatus({ pending: q.size });
      return q;
    })();
  return loading;
}

async function enqueue(op: Omit<OutboxRecord, 'seq' | 'at'>): Promise<OutboxRecord> {
  const q = await loadQueue();
  const rec: OutboxRecord = { ...op, seq: ++seq, at: Date.now() };
  q.set(rec.key, rec);
  failures.delete(rec.key);
  try {
    await local.putOutbox(rec);
  } catch {
    setStatus({ memoryOnly: true });
  }
  setStatus({ pending: q.size });
  return rec;
}

async function settle(rec: OutboxRecord) {
  const q = await loadQueue();
  if (q.get(rec.key) !== rec) return; // 发送期间又有新改动：保留新的
  q.delete(rec.key);
  try {
    await local.deleteOutbox(rec.key);
  } catch {
    /* 下次加载时重复发送一次也无害（写入是幂等的） */
  }
  setStatus({ pending: q.size });
}

const enc = encodeURIComponent;

async function sendDoc(what: 'boards' | 'papers', id: string, doc: unknown): Promise<void> {
  const key = `${what === 'boards' ? 'board' : 'paper'}:${id}`;
  const base = revs.get(key) ?? (doc as WithRev<object>).__rev ?? null;
  const clean = stripRev(doc);
  type R = { ok: true; revision: number; conflictCopy?: { id: string; title: string } };
  let r: R;
  try {
    r = await sendJson<R>(`/${what}/${enc(id)}`, 'PUT', { doc: clean, baseRevision: base });
  } catch (e) {
    if (!(e instanceof DataApiError && e.status === 409)) throw e;
    // 别处改过：两份都保留（服务器把它那份另存为副本，这份保留原 id）
    r = await sendJson<R>(`/${what}/${enc(id)}`, 'PUT', { doc: clean, baseRevision: base, onConflict: 'keep-both' });
  }
  revs.set(key, r.revision);
  if (r.conflictCopy) notice({ kind: 'conflict', what: what === 'boards' ? 'board' : 'paper', id, copyTitle: r.conflictCopy.title });
  // 镜像里记下最新版本号（离线重启后仍能做冲突检测）
  try {
    if (what === 'boards') await local.putBoard({ ...(clean as Board), __rev: r.revision } as Board);
    else await local.putPaper({ ...(clean as ExamPaper), __rev: r.revision } as ExamPaper);
  } catch {
    /* 镜像尽力而为 */
  }
}

async function send(op: OutboxRecord): Promise<void> {
  switch (op.kind) {
    case 'board':
      return sendDoc('boards', op.id, op.payload);
    case 'paper':
      return sendDoc('papers', op.id, op.payload);
    case 'board-del':
    case 'paper-del':
    case 'asset-del':
      try {
        await sendJson(`/${op.kind === 'board-del' ? 'boards' : op.kind === 'paper-del' ? 'papers' : 'assets'}/${enc(op.id)}`, 'DELETE');
      } catch (e) {
        if (!isNotFound(e)) throw e;
      }
      return;
    case 'meta':
      await sendJson(`/meta/${enc(op.id)}`, 'PUT', { value: op.payload ?? null });
      return;
    case 'snapshot':
      await sendJson(`/snapshots/${enc(op.id)}`, 'PUT', { data: op.payload });
      return;
    case 'asset': {
      const a = op.payload as AssetRecord;
      const body = a.blob instanceof Blob ? a.blob : new Blob([a.blob], { type: a.mime });
      await request(`/assets/${enc(a.id)}?w=${a.width}&h=${a.height}&createdAt=${a.createdAt}`, { method: 'PUT', body, contentType: a.mime });
      return;
    }
  }
}

let flushing: Promise<void> | null = null;
/** 按顺序补发队列。连不上就停下（稍后重试）；服务器拒绝某一条（4xx）就丢掉那条并提示，继续后面的。 */
export function flush(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    const q = await loadQueue();
    let sent = 0;
    for (let round = 0; round < 50; round++) {
      const ops = [...q.values()].sort((a, b) => a.seq - b.seq);
      if (!ops.length) break;
      let progressed = false;
      for (const op of ops) {
        if (q.get(op.key) !== op) continue;
        try {
          await send(op);
          await settle(op);
          sent++;
          progressed = true;
          markOnline();
        } catch (e) {
          if (isOffline(e)) {
            markOffline((e as Error).message);
            return;
          }
          if (e instanceof DataApiError && (e.status === 401 || e.status === 507)) {
            setStatus({ mode: 'error', message: e.message });
            return;
          }
          // 服务器明确拒绝（数据无效等）：这条永远发不出去，丢掉并提示（本机镜像里仍有一份）
          failures.set(op.key, e as Error);
          await settle(op);
          notice({ kind: 'dropped', message: `一项改动未能同步到服务器：${(e as Error).message}（本机仍保留一份）` });
          progressed = true;
        }
      }
      if (!progressed) break;
    }
    if (sent) {
      setStatus({ lastSyncAt: Date.now() });
      if (status.mode === 'online' && sent > 1) notice({ kind: 'synced', count: sent });
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** 写一条：镜像 → 队列 → 立即同步。离线时照常成功（排队）；只有本机也存不下时才报错。 */
async function write(op: Omit<OutboxRecord, 'seq' | 'at'>, mirror: () => Promise<unknown>): Promise<void> {
  let mirrored = true;
  try {
    await mirror();
  } catch {
    mirrored = false;
  }
  const rec = await enqueue(op);
  if (shouldTryServer()) await flush();
  else scheduleRetry();
  const q = await loadQueue();
  const fail = failures.get(rec.key);
  if (fail) {
    failures.delete(rec.key);
    throw fail;
  }
  if (q.get(rec.key) === rec && !mirrored && status.memoryOnly && status.mode !== 'online')
    throw new Error('服务器连不上，本机缓存也写不进去：改动暂存在内存中，请不要关闭页面，恢复连接后会自动保存');
}

/** 在线读取：失败时（连不上）返回 undefined 并标记离线；其他错误照常抛出。 */
async function tryServer<T>(fn: () => Promise<T>): Promise<{ ok: true; v: T } | { ok: false }> {
  if (!shouldTryServer()) return { ok: false };
  try {
    const v = await fn();
    markOnline();
    return { ok: true, v };
  } catch (e) {
    if (isOffline(e)) {
      markOffline((e as Error).message);
      return { ok: false };
    }
    throw e;
  }
}

async function pending(key: string): Promise<OutboxRecord | undefined> {
  return (await loadQueue()).get(key);
}

function summaryOf(b: Partial<Board>): BoardSummary {
  return {
    id: String(b.id),
    title: typeof b.title === 'string' ? b.title : '（无标题）',
    updatedAt: typeof b.updatedAt === 'number' ? b.updatedAt : 0,
    elementCount: Array.isArray(b.elements) ? b.elements.length : 0,
    cardCount: Array.isArray(b.cards) ? b.cards.length : 0,
    subject: inferBoardSubject(b),
  };
}

/** 把队列里尚未同步的板书/试卷改动叠加到列表上。 */
async function overlay<T extends { id: string }>(list: T[], kind: 'board' | 'paper', map: (payload: unknown) => T): Promise<T[]> {
  const q = await loadQueue();
  const byId = new Map(list.map((x) => [x.id, x]));
  for (const op of q.values()) {
    if (op.kind === kind) byId.set(op.id, map(op.payload));
    else if (op.kind === `${kind}-del`) byId.delete(op.id);
  }
  return [...byId.values()];
}

// ---------------- 门面 ----------------
export const db = {
  async getBoard(id: string): Promise<Board | undefined> {
    const p = await pending(`board:${id}`);
    if (p) return p.kind === 'board' ? (stripRev(p.payload) as Board) : undefined;
    try {
      const r = await tryServer(() => getJson<{ board: Board; revision: number }>(`/boards/${enc(id)}`));
      if (r.ok) {
        revs.set(`board:${id}`, r.v.revision);
        void local.putBoard({ ...r.v.board, __rev: r.v.revision } as Board).catch(() => undefined);
        return r.v.board;
      }
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
    const m = (await local.getBoard(id)) as WithRev<Board> | undefined;
    if (m?.__rev != null && !revs.has(`board:${id}`)) revs.set(`board:${id}`, m.__rev);
    return stripRev(m);
  },
  putBoard(b: Board): Promise<void> {
    const { tutorial: _t, ...clean } = b;
    void _t;
    const rev = revs.get(`board:${b.id}`);
    return write({ key: `board:${b.id}`, kind: 'board', id: b.id, payload: clean }, () => local.putBoard({ ...clean, ...(rev != null ? { __rev: rev } : {}) } as Board));
  },
  deleteBoard(id: string): Promise<void> {
    return write({ key: `board:${id}`, kind: 'board-del', id }, () => local.deleteBoard(id));
  },
  async listBoards(): Promise<BoardSummary[]> {
    const r = await tryServer(() => getJson<{ boards: BoardSummary[] }>('/boards'));
    const base = r.ok ? r.v.boards : await local.listBoards();
    return (await overlay(base, 'board', (p) => summaryOf(p as Board))).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async allBoards(): Promise<unknown[]> {
    const r = await tryServer(() => getJson<{ boards: Board[] }>('/boards/full'));
    const base = (r.ok ? r.v.boards : ((await local.allBoards()) as Board[]).map((b) => stripRev(b) as Board)).filter((b) => b && typeof b.id === 'string');
    return overlay(base, 'board', (p) => stripRev(p) as Board);
  },
  async getMeta<T>(key: string): Promise<T | undefined> {
    const p = await pending(`meta:${key}`);
    if (p) return (p.payload ?? undefined) as T | undefined;
    const r = await tryServer(() => getJson<{ value: T | null }>(`/meta/${enc(key)}`));
    if (r.ok) return r.v.value ?? undefined;
    return local.getMeta<T>(key);
  },
  setMeta(key: string, v: unknown): Promise<void> {
    return write({ key: `meta:${key}`, kind: 'meta', id: key, payload: v }, () => local.setMeta(key, v));
  },
  async getSnapshot(hash: string): Promise<string | undefined> {
    const p = await pending(`snapshot:${hash}`);
    if (p) return p.payload as string;
    try {
      const r = await tryServer(() => getJson<{ data: string }>(`/snapshots/${enc(hash)}`));
      if (r.ok) return r.v.data;
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    return local.getSnapshot(hash);
  },
  putSnapshot(hash: string, dataUrl: string): Promise<void> {
    return write({ key: `snapshot:${hash}`, kind: 'snapshot', id: hash, payload: dataUrl }, () => local.putSnapshot(hash, dataUrl));
  },
  async getPaper(id: string): Promise<ExamPaper | undefined> {
    const p = await pending(`paper:${id}`);
    if (p) return p.kind === 'paper' ? (stripRev(p.payload) as ExamPaper) : undefined;
    try {
      const r = await tryServer(() => getJson<{ paper: ExamPaper; revision: number }>(`/papers/${enc(id)}`));
      if (r.ok) {
        revs.set(`paper:${id}`, r.v.revision);
        void local.putPaper({ ...r.v.paper, __rev: r.v.revision } as ExamPaper).catch(() => undefined);
        return r.v.paper;
      }
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
    const m = (await local.getPaper(id)) as WithRev<ExamPaper> | undefined;
    if (m?.__rev != null && !revs.has(`paper:${id}`)) revs.set(`paper:${id}`, m.__rev);
    return stripRev(m);
  },
  putPaper(p: ExamPaper): Promise<void> {
    const rev = revs.get(`paper:${p.id}`);
    return write({ key: `paper:${p.id}`, kind: 'paper', id: p.id, payload: p }, () => local.putPaper({ ...p, ...(rev != null ? { __rev: rev } : {}) } as ExamPaper));
  },
  deletePaper(id: string): Promise<void> {
    return write({ key: `paper:${id}`, kind: 'paper-del', id }, () => local.deletePaper(id));
  },
  async listPapers(): Promise<unknown[]> {
    const r = await tryServer(() => getJson<{ papers: ExamPaper[] }>('/papers'));
    const base = (r.ok ? r.v.papers : ((await local.listPapers()) as ExamPaper[]).map((x) => stripRev(x) as ExamPaper)).filter((x) => x && typeof x.id === 'string');
    return overlay(base, 'paper', (p) => stripRev(p) as ExamPaper);
  },
  async getAsset(id: string): Promise<AssetRecord | undefined> {
    const p = await pending(`asset:${id}`);
    if (p) return p.kind === 'asset' ? (p.payload as AssetRecord) : undefined;
    try {
      const r = await tryServer(async () => {
        const res = await request(`/assets/${enc(id)}`);
        const blob = await res.blob();
        const h = (k: string) => Number(res.headers.get(k)) || 0;
        const rec: AssetRecord = { id, blob, mime: blob.type || res.headers.get('content-type') || 'image/png', width: h('x-asset-width'), height: h('x-asset-height'), bytes: blob.size, createdAt: h('x-asset-created') || Date.now() };
        return rec;
      });
      if (r.ok) {
        void local.putAsset(r.v).catch(() => undefined);
        return r.v;
      }
    } catch (e) {
      if (!isNotFound(e)) throw e;
      // 服务器没有（例如导入尚未完成）：本机镜像里有就用
    }
    return local.getAsset(id);
  },
  putAsset(a: AssetRecord): Promise<void> {
    return write({ key: `asset:${a.id}`, kind: 'asset', id: a.id, payload: a }, () => local.putAsset(a));
  },
  async listAssetKeys(): Promise<string[]> {
    const r = await tryServer(() => getJson<{ ids: string[] }>('/assets'));
    const base = new Set<string>(r.ok ? r.v.ids : ((await local.listAssetKeys()).filter((k) => typeof k === 'string') as string[]));
    for (const op of (await loadQueue()).values()) {
      if (op.kind === 'asset') base.add(op.id);
      else if (op.kind === 'asset-del') base.delete(op.id);
    }
    return [...base];
  },
  deleteAsset(id: string): Promise<void> {
    return write({ key: `asset:${id}`, kind: 'asset-del', id }, () => local.deleteAsset(id));
  },
  /** 服务器上这块板书的历史版本（需要在线）。 */
  async boardHistory(id: string): Promise<{ id: number; revision: number; title: string; savedAt: number; reason: string }[]> {
    return (await getJson<{ history: { id: number; revision: number; title: string; savedAt: number; reason: string }[] }>(`/boards/${enc(id)}/history`)).history;
  },
  async historyBoard(id: string, hid: number): Promise<Board> {
    return (await getJson<{ board: Board }>(`/boards/${enc(id)}/history/${hid}`)).board;
  },
  /** 清空服务器与本机缓存中的全部数据（需要在线，避免离线时只清了本机、服务器上还在）。 */
  async clearAll(): Promise<void> {
    await sendJson('/all', 'DELETE', undefined, { 'X-Confirm': 'clear-all' });
    const q = await loadQueue();
    q.clear();
    setStatus({ pending: 0 });
    await local.clearAll().catch(() => undefined);
  },
};

/** 测试用：重置模块状态。 */
export function _resetStorageForTest() {
  queue = null;
  loading = null;
  seq = 0;
  revs.clear();
  failures.clear();
  lastFail = 0;
  status = { mode: 'unknown', pending: 0, memoryOnly: false };
}
