import { DEFAULT_SUBJECT, type SubjectId } from '../subjects/subjects';
import type { BoardElement, Highlight, Viewport } from './types';
import type { QuestionCard } from '../cards/types';
import { uid } from '../lib/id';

export interface Board {
  schema: 1;
  id: string;
  title: string;
  elements: BoardElement[];
  cards: QuestionCard[];
  viewport: Viewport;
  createdAt: number;
  updatedAt: number;
  /** 学科（数学 / 物理 / 化学…）：决定出题默认参数、识别与命题提示、知识点目录、作图图元。旧板书按题卡推断，默认数学 */
  subject: SubjectId;
  /** 演示教程的临时白板：只在内存中，不自动保存、不会成为启动时打开的板书 */
  tutorial?: boolean;
}

/** 当前会话的完整快照（含撤销/重做历史），用于进入教程前后原样切换。 */
export interface BoardSession {
  board: Board;
  selection: ReadonlySet<string>;
  undo: unknown[];
  redo: unknown[];
}

export function newBoard(title = '未命名板书', subject: SubjectId = DEFAULT_SUBJECT): Board {
  const now = Date.now();
  return {
    schema: 1,
    id: uid('b_'),
    title,
    subject,
    elements: [],
    cards: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    createdAt: now,
    updatedAt: now,
  };
}

/** 画布操作（可逆）。题卡不在此栈中，题卡有自己的内容版本。 */
type Op =
  | { t: 'add'; els: BoardElement[] }
  | { t: 'remove'; els: BoardElement[]; indices: number[] }
  | { t: 'update'; before: BoardElement[]; after: BoardElement[] }
  /** 叠放顺序：前后两份完整 id 顺序 */
  | { t: 'order'; before: string[]; after: string[] }
  /** 一步替换：删掉 removed（记住原位置），加入 added（例如「手绘转图 · 替换草图」，撤销一次即恢复草图） */
  | { t: 'swap'; removed: BoardElement[]; indices: number[]; added: BoardElement[] };

export type ChangeKind = 'elements' | 'cards' | 'viewport' | 'selection' | 'overlay' | 'meta' | 'load';

const HISTORY_LIMIT = 300;

export class BoardStore {
  board: Board = newBoard();
  selection: ReadonlySet<string> = new Set();
  highlights: readonly Highlight[] = [];
  /** 每次变化自增，供 useSyncExternalStore 使用 */
  version = 0;
  private undoStack: Op[] = [];
  private redoStack: Op[] = [];
  private listeners = new Set<(k: ChangeKind) => void>();

  subscribe = (fn: (k: ChangeKind) => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getVersion = () => this.version;

  private emit(k: ChangeKind) {
    this.version++;
    if (k === 'elements' || k === 'cards' || k === 'meta') this.board = { ...this.board, updatedAt: Date.now() };
    for (const fn of this.listeners) fn(k);
  }

  load(board: Board) {
    this.board = board;
    this.selection = new Set();
    this.highlights = [];
    this.undoStack = [];
    this.redoStack = [];
    this.emit('load');
  }

  exportSession(): BoardSession {
    return { board: this.board, selection: this.selection, undo: [...this.undoStack], redo: [...this.redoStack] };
  }

  importSession(s: BoardSession) {
    this.board = s.board;
    this.selection = s.selection;
    this.highlights = [];
    this.undoStack = s.undo as Op[];
    this.redoStack = s.redo as Op[];
    this.emit('load');
  }

  // ---------- 视口 ----------
  setViewport(vp: Viewport) {
    this.board = { ...this.board, viewport: vp };
    this.emit('viewport');
  }

  setTitle(title: string) {
    this.board = { ...this.board, title };
    this.emit('meta');
  }

  setSubject(subject: SubjectId) {
    if (subject === this.board.subject) return;
    this.board = { ...this.board, subject };
    this.emit('meta');
  }

  // ---------- 元素 ----------
  getElement(id: string): BoardElement | undefined {
    return this.board.elements.find((e) => e.id === id);
  }

  getElements(ids: Iterable<string>): BoardElement[] {
    const set = new Set(ids);
    return this.board.elements.filter((e) => set.has(e.id));
  }

  private apply(op: Op, dir: 1 | -1) {
    if (op.t === 'order') {
      const byId = new Map(this.board.elements.map((e) => [e.id, e]));
      const order = dir === 1 ? op.after : op.before;
      const seen = new Set<string>();
      const next: BoardElement[] = [];
      for (const id of order) {
        const e = byId.get(id);
        if (e) {
          next.push(e);
          seen.add(id);
        }
      }
      // 防御：顺序表之外的元素（理论上没有）追加在最后
      for (const e of this.board.elements) if (!seen.has(e.id)) next.push(e);
      this.board = { ...this.board, elements: next };
      return;
    }
    if (op.t === 'swap') {
      if (dir === 1) {
        const rm = new Set(op.removed.map((e) => e.id));
        this.board = { ...this.board, elements: [...this.board.elements.filter((e) => !rm.has(e.id)), ...op.added] };
      } else {
        const add = new Set(op.added.map((e) => e.id));
        const next = this.board.elements.filter((e) => !add.has(e.id));
        const pairs = op.removed.map((e, i) => [op.indices[i], e] as const).sort((a, b) => a[0] - b[0]);
        for (const [idx, e] of pairs) next.splice(Math.min(idx, next.length), 0, e);
        this.board = { ...this.board, elements: next };
      }
      const gone = new Set((dir === 1 ? op.removed : op.added).map((e) => e.id));
      if ([...this.selection].some((id) => gone.has(id))) this.selection = new Set([...this.selection].filter((id) => !gone.has(id)));
      return;
    }
    let els = this.board.elements;
    const kind: Op['t'] = dir === 1 ? op.t : op.t === 'add' ? 'remove' : op.t === 'remove' ? 'add' : 'update';
    if (op.t === 'update') {
      const repl = new Map((dir === 1 ? op.after : op.before).map((e) => [e.id, e]));
      els = els.map((e) => repl.get(e.id) ?? e);
    } else if (kind === 'add') {
      if (op.t === 'remove') {
        // 撤销删除：按原位置插回，保持叠放顺序
        const next = els.slice();
        const pairs = op.els.map((e, i) => [op.indices[i], e] as const).sort((a, b) => a[0] - b[0]);
        for (const [idx, e] of pairs) next.splice(Math.min(idx, next.length), 0, e);
        els = next;
      } else {
        els = [...els, ...op.els];
      }
    } else {
      const ids = new Set(op.els.map((e) => e.id));
      els = els.filter((e) => !ids.has(e.id));
      if (this.selection.size) {
        const sel = new Set([...this.selection].filter((id) => !ids.has(id)));
        if (sel.size !== this.selection.size) this.selection = sel;
      }
    }
    this.board = { ...this.board, elements: els };
  }

  private push(op: Op) {
    this.undoStack.push(op);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }

  commitAdd(els: BoardElement[]) {
    if (!els.length) return;
    const op: Op = { t: 'add', els };
    this.apply(op, 1);
    this.push(op);
    this.emit('elements');
  }

  commitRemove(ids: Iterable<string>) {
    const set = new Set(ids);
    const els: BoardElement[] = [];
    const indices: number[] = [];
    this.board.elements.forEach((e, i) => {
      if (set.has(e.id)) {
        els.push(e);
        indices.push(i);
      }
    });
    if (!els.length) return;
    const op: Op = { t: 'remove', els, indices };
    this.apply(op, 1);
    this.push(op);
    this.emit('elements');
  }

  commitUpdate(after: BoardElement[]) {
    const byId = new Map(this.board.elements.map((e) => [e.id, e]));
    const before = after.map((e) => byId.get(e.id)).filter((e): e is BoardElement => !!e);
    if (!before.length) return;
    const op: Op = { t: 'update', before, after: after.filter((e) => byId.has(e.id)) };
    this.apply(op, 1);
    this.push(op);
    this.emit('elements');
  }

  /** 删掉一组元素并加入另一组（一个撤销步骤）。 */
  commitSwap(removeIds: Iterable<string>, added: BoardElement[]) {
    const set = new Set(removeIds);
    const removed: BoardElement[] = [];
    const indices: number[] = [];
    this.board.elements.forEach((e, i) => {
      if (set.has(e.id)) {
        removed.push(e);
        indices.push(i);
      }
    });
    if (!removed.length && !added.length) return;
    const op: Op = { t: 'swap', removed, indices, added };
    this.apply(op, 1);
    this.push(op);
    this.emit('elements');
  }

  /** 改变叠放顺序（可撤销）。 */
  commitOrder(next: BoardElement[]) {
    const before = this.board.elements.map((e) => e.id);
    const after = next.map((e) => e.id);
    if (before.join('\u0001') === after.join('\u0001')) return;
    const op: Op = { t: 'order', before, after };
    this.apply(op, 1);
    this.push(op);
    this.emit('elements');
  }

  /** 当前会话可能用到的元素（板书 + 撤销/重做历史），用于判断图片资源是否仍被引用。 */
  sessionElements(): BoardElement[] {
    const out: BoardElement[] = [...this.board.elements];
    for (const op of [...this.undoStack, ...this.redoStack]) {
      if (op.t === 'update') out.push(...op.before, ...op.after);
      else if (op.t === 'order') continue;
      else if (op.t === 'swap') out.push(...op.removed, ...op.added);
      else out.push(...op.els);
    }
    return out;
  }

  canUndo() {
    return this.undoStack.length > 0;
  }
  canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    const op = this.undoStack.pop();
    if (!op) return;
    this.apply(op, -1);
    this.redoStack.push(op);
    this.emit('elements');
  }

  redo() {
    const op = this.redoStack.pop();
    if (!op) return;
    this.apply(op, 1);
    this.undoStack.push(op);
    this.emit('elements');
  }

  // ---------- 选择 / 叠加提示 ----------
  setSelection(ids: Iterable<string>) {
    const next = new Set(ids);
    if (next.size === 0 && this.selection.size === 0) return;
    this.selection = next;
    this.emit('selection');
  }

  setHighlights(hs: readonly Highlight[]) {
    if (hs.length === 0 && this.highlights.length === 0) return;
    this.highlights = hs;
    this.emit('overlay');
  }

  // ---------- 题卡（不进撤销栈） ----------
  addCards(cards: QuestionCard[]) {
    if (!cards.length) return;
    this.board = { ...this.board, cards: [...this.board.cards, ...cards] };
    this.emit('cards');
  }

  updateCard(id: string, patch: Partial<QuestionCard> | ((c: QuestionCard) => QuestionCard)) {
    this.board = {
      ...this.board,
      cards: this.board.cards.map((c) =>
        c.id === id ? (typeof patch === 'function' ? patch(c) : { ...c, ...patch, updatedAt: Date.now() }) : c,
      ),
    };
    this.emit('cards');
  }

  /** 整体替换题卡（删除题目树节点时一次性改写父子关系） */
  replaceCards(cards: QuestionCard[]) {
    this.board = { ...this.board, cards };
    this.emit('cards');
  }

  removeCard(id: string) {
    this.board = { ...this.board, cards: this.board.cards.filter((c) => c.id !== id) };
    this.emit('cards');
  }

  getCard(id: string) {
    return this.board.cards.find((c) => c.id === id);
  }
}

export const store = new BoardStore();
