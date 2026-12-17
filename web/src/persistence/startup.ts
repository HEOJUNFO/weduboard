// 启动时决定打开哪块板书。纯逻辑，不依赖 React/DOM，可在 Node 下验证。
//
// 数据保护规则：
// - 读取失败（数据库被占用、超时、打不开）时只返回 'unavailable'，绝不写库、绝不改 lastBoardId；
//   界面进入「临时画布」模式，可以书写但不自动保存，直到重试读取成功。
// - lastBoardId 丢失或对应记录损坏时，回退到最近的一块有效板书，不覆盖损坏记录。
// - 只有本机确实一块有效板书都没有时，才新建并写入。
import { inferBoardSubject } from '../subjects/subjects';
import { newBoard, type Board } from '../board/store';
import { normalizeCards } from '../cards/normalize';

export const LAST_BOARD_KEY = 'lastBoardId';

export interface StartupDb {
  getMeta<T>(key: string): Promise<T | undefined>;
  setMeta(key: string, v: unknown): Promise<void>;
  getBoard(id: string): Promise<unknown>;
  allBoards(): Promise<unknown[]>;
  putBoard(b: Board): Promise<void>;
}

export type StartupResult =
  | { kind: 'restored'; board: Board; note?: string }
  | { kind: 'fresh'; board: Board }
  /** retryable：数据库暂时打不开（被占用/超时），稍后可能自动可读；false 表示数据本身无法解析 */
  | { kind: 'unavailable'; message: string; retryable: boolean };

/** 规范化旧数据/备份文件，缺失字段补默认值。 */
export function normalizeBoard(raw: unknown): Board {
  const b = raw as Partial<Board>;
  if (!b || typeof b !== 'object' || !Array.isArray(b.elements)) throw new Error('不是有效的 WeduBoard 板书数据');
  const base = newBoard();
  return {
    ...base,
    ...b,
    schema: 1,
    id: typeof b.id === 'string' ? b.id : base.id,
    title: typeof b.title === 'string' ? b.title : base.title,
    subject: inferBoardSubject(b),
    elements: b.elements,
    cards: normalizeCards(b.cards),
    viewport: b.viewport && typeof b.viewport.zoom === 'number' && Number.isFinite(b.viewport.zoom) && b.viewport.zoom > 0 ? b.viewport : base.viewport,
    updatedAt: typeof b.updatedAt === 'number' ? b.updatedAt : 0,
    // 演示教程临时板即使被意外存入，也按普通板书打开
    tutorial: undefined,
  };
}

function tryNormalize(raw: unknown): Board | null {
  try {
    const b = normalizeBoard(raw);
    // 存储中的记录必须有自己的 id，否则无法与原记录对应
    return raw && typeof (raw as Board).id === 'string' ? b : null;
  } catch {
    return null;
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isTransient = (e: unknown) => {
  const r = (e as { name?: string; reason?: string } | null)?.reason;
  return (e as Error | null)?.name === 'DbUnavailableError' && (r === 'blocked' || r === 'timeout');
};

export async function loadStartupBoard(db: StartupDb): Promise<StartupResult> {
  let lastId: string | undefined;
  let note: string | undefined;
  try {
    const v = await db.getMeta<unknown>(LAST_BOARD_KEY);
    lastId = typeof v === 'string' ? v : undefined;
    if (lastId) {
      const raw = await db.getBoard(lastId);
      const b = raw === undefined ? null : tryNormalize(raw);
      if (b) return { kind: 'restored', board: b };
      if (raw !== undefined) note = '上次打开的板书数据无法解析（原记录保留未改动），已打开最近的另一块板书';
    }
    // lastBoardId 缺失/失效：在已有板书中挑最近的有效一块
    const all = await db.allBoards();
    const valid = all.map(tryNormalize).filter((b): b is Board => !!b).sort((a, b) => b.updatedAt - a.updatedAt);
    if (valid.length) return { kind: 'restored', board: valid[0], note };
    if (all.length) {
      // 有记录但全部无法解析：不新建、不改指针，避免把老师的数据「顶掉」
      return { kind: 'unavailable', message: `本机有 ${all.length} 条板书记录但都无法解析，已保留原记录未改动`, retryable: false };
    }
  } catch (e) {
    return { kind: 'unavailable', message: errMsg(e), retryable: isTransient(e) };
  }
  // 本机确实没有板书：新建
  const nb = newBoard();
  try {
    await db.putBoard(nb);
    await db.setMeta(LAST_BOARD_KEY, nb.id);
  } catch (e) {
    return { kind: 'unavailable', message: errMsg(e), retryable: isTransient(e) };
  }
  return { kind: 'fresh', board: nb };
}

/** 板书是否有需要保留的内容。 */
export const hasContent = (b: Board) => b.elements.length > 0 || b.cards.length > 0;

/**
 * 临时画布上的内容另存为一块新板书（新 id），不改 lastBoardId、不覆盖任何已有记录。
 * 无内容时不写入，返回 null。
 */
export async function rescueTempBoard(db: Pick<StartupDb, 'putBoard'>, temp: Board, now = Date.now()): Promise<Board | null> {
  if (!hasContent(temp)) return null;
  const d = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const copy: Board = { ...newBoard(`临时画布（${hm}，数据库恢复前）`), elements: temp.elements, cards: temp.cards, viewport: temp.viewport, updatedAt: now };
  await db.putBoard(copy);
  return copy;
}

/**
 * 临时画布模式下，等数据库「最终可读」后再读一次原板书（对应实测：被占用的升级在占用方释放后才完成）。
 * - 只等待已有的底层 open 请求（whenOpen），不新增排队请求；本次读取不设总超时。
 * - stopped() 为 true（组件卸载、用户已手动切换/重试成功）时放弃，返回 null。
 * - 遇到不可重试的结果（数据无法解析、数据库打开出错）直接返回该结果。
 */
export async function waitForReadable(
  db: StartupDb,
  whenOpen: () => Promise<void>,
  stopped: () => boolean,
  { maxTries = 5, pauseMs = 1000 } = {},
): Promise<StartupResult | null> {
  let last: StartupResult | null = null;
  for (let i = 0; i < maxTries; i++) {
    try {
      await whenOpen();
    } catch (e) {
      return { kind: 'unavailable', message: errMsg(e), retryable: false };
    }
    if (stopped()) return null;
    last = await loadStartupBoard(db);
    if (stopped()) return null;
    if (last.kind !== 'unavailable' || !last.retryable) return last;
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  return last;
}

/**
 * 原数据迟到时如何处理当前临时画布：
 * - 'apply'：临时画布是空的（老师还没动笔）且不在教程中 → 直接打开原板书，不需要任何操作；
 * - 'prompt'：临时画布上已有内容或正在教程中 → 不自动切换（避免写到一半画面被换掉），
 *   提示「原板书已可打开」，由老师点按钮后先另存临时内容（新 id）再打开原板书。
 */
export function lateArrival(temp: Board): 'apply' | 'prompt' {
  return !temp.tutorial && !hasContent(temp) ? 'apply' : 'prompt';
}
