// 试卷状态与本地保存。与板书存储（board/store + autosave）完全分开：演示教程的临时白板不会读写这里。
import { useSyncExternalStore } from 'react';
import { db } from '../persistence/storage';
import { persistAssetIds } from '../images/assets';
import { paperAssetIds } from '../figures/model';
import { uid } from '../lib/id';
import { defaultLayout } from '../export/paperFormat';
import type { Board } from '../board/store';
import type { QuestionCard } from '../cards/types';
import type { Question } from '../ai/types';
import type { ExamItem, ExamPaper, PaperSummary } from './types';
import { checkAddPure, type AddCheck } from './basket';
import { cloneQuestion, defaultAnswerLines, defaultScore, DEFAULT_FIELDS, insertItem, normalizePaper, questionHash, sameContent, sortByType } from './paperOps';

const LAST_PAPER_KEY = 'lastPaperId';
const SAVE_DELAY = 500;

export type PaperSaveState = 'saved' | 'dirty' | 'saving' | 'error';

export interface PaperState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error?: string;
  papers: PaperSummary[];
  paper: ExamPaper | null;
  save: PaperSaveState;
  saveError?: string;
}

let state: PaperState = { status: 'idle', papers: [], paper: null, save: 'saved' };
const listeners = new Set<() => void>();
function set(patch: Partial<PaperState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function newPaper(title = '未命名试卷'): ExamPaper {
  const now = Date.now();
  return {
    schema: 1,
    id: uid('p_'),
    title,
    subtitle: '',
    durationMin: null,
    instructions: '',
    fields: { enabled: true, text: DEFAULT_FIELDS },
    groupByType: true,
    layout: defaultLayout(),
    items: [],
    createdAt: now,
    updatedAt: now,
  };
}

const summary = (p: ExamPaper): PaperSummary => ({ id: p.id, title: p.title, updatedAt: p.updatedAt, itemCount: p.items.length });

function upsertSummary(p: ExamPaper) {
  const others = state.papers.filter((s) => s.id !== p.id);
  return [summary(p), ...others].sort((a, b) => b.updatedAt - a.updatedAt);
}

// ---------- 保存 ----------
let timer: number | undefined;
let inflight: Promise<void> | null = null;
let pending = false;
/** 已删除的试卷：任何延迟写入都不得把它写回 */
const deleted = new Set<string>();

async function writeNow(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = undefined;
  }
  if (inflight) {
    pending = true;
    await inflight;
    return;
  }
  const p = state.paper;
  if (!p || state.save === 'saved' || deleted.has(p.id)) return;
  set({ save: 'saving' });
  inflight = (async () => {
    try {
      // 题图本体先落盘（例如刚在临时画布上截取的图），试卷 JSON 只存引用
      await persistAssetIds(paperAssetIds(p));
      await db.putPaper(p);
      // 写入期间又有新改动则保持 dirty
      set({ save: state.paper === p ? 'saved' : 'dirty', saveError: undefined });
    } catch (e) {
      set({ save: 'error', saveError: e instanceof Error ? e.message : String(e) });
    }
  })().finally(() => {
    inflight = null;
    if (pending || state.save === 'dirty') {
      pending = false;
      schedule();
    }
  });
  await inflight;
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = window.setTimeout(() => void writeNow(), SAVE_DELAY);
}

export async function flushPaper() {
  for (let i = 0; i < 3 && (timer || inflight || state.save === 'dirty'); i++) await writeNow();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => void writeNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void writeNow();
  });
}

// ---------- 读取 / 切换 ----------
async function loadList(): Promise<{ list: PaperSummary[]; all: ExamPaper[] }> {
  const raw = await db.listPapers();
  const all = raw.map(normalizePaper).filter((p): p is ExamPaper => !!p);
  return { list: all.map(summary).sort((a, b) => b.updatedAt - a.updatedAt), all };
}

export async function initPapers() {
  if (state.status === 'loading' || state.status === 'ready') return;
  set({ status: 'loading' });
  try {
    const { list, all } = await loadList();
    const lastId = await db.getMeta<string>(LAST_PAPER_KEY);
    const paper = all.find((p) => p.id === lastId) ?? all.find((p) => p.id === list[0]?.id) ?? null;
    set({ status: 'ready', papers: list, paper, save: 'saved', error: undefined });
  } catch (e) {
    set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

export async function openPaper(id: string) {
  await flushPaper();
  const raw = await db.getPaper(id);
  const p = normalizePaper(raw);
  if (!p) throw new Error('找不到该试卷');
  set({ paper: p, save: 'saved' });
  await db.setMeta(LAST_PAPER_KEY, id);
}

export async function createPaper(from?: ExamPaper) {
  await flushPaper();
  const now = Date.now();
  const p: ExamPaper = from
    ? {
        ...JSON.parse(JSON.stringify(from)),
        id: uid('p_'),
        title: `${from.title}（副本）`.slice(0, 60),
        items: from.items.map((it) => ({ ...JSON.parse(JSON.stringify(it)), id: uid('it_') })),
        createdAt: now,
        updatedAt: now,
      }
    : newPaper();
  await db.putPaper(p);
  await db.setMeta(LAST_PAPER_KEY, p.id);
  set({ paper: p, papers: upsertSummary(p), save: 'saved' });
}

export async function deletePaper(id: string) {
  if (timer && state.paper?.id === id) {
    clearTimeout(timer);
    timer = undefined;
  }
  deleted.add(id);
  if (inflight) await inflight;
  await db.deletePaper(id);
  const papers = state.papers.filter((s) => s.id !== id);
  if (state.paper?.id === id) {
    const next = papers[0] ? normalizePaper(await db.getPaper(papers[0].id)) : null;
    set({ papers, paper: next, save: 'saved' });
    if (next) await db.setMeta(LAST_PAPER_KEY, next.id);
  } else set({ papers });
}

/** 「清空本机全部数据」之后调用：丢弃内存中的试卷，不再写回。 */
export function resetPapers() {
  if (state.paper) deleted.add(state.paper.id);
  if (timer) clearTimeout(timer);
  timer = undefined;
  pending = false;
  set({ status: 'idle', papers: [], paper: null, save: 'saved', error: undefined });
}

// ---------- 修改 ----------
export function updatePaper(fn: (p: ExamPaper) => ExamPaper) {
  const cur = state.paper;
  if (!cur) return;
  const next = { ...fn(cur), updatedAt: Date.now() };
  set({ paper: next, papers: upsertSummary(next), save: 'dirty' });
  schedule();
}

export function updateItem(id: string, fn: (it: ExamItem) => ExamItem) {
  updatePaper((p) => ({ ...p, items: p.items.map((it) => (it.id === id ? { ...fn(it), updatedAt: Date.now() } : it)) }));
}

function sourceOf(card: QuestionCard, board: Board) {
  return {
    boardId: board.id,
    boardTitle: board.title,
    cardId: card.id,
    cardVersion: card.versions.length,
    questionHash: questionHash(card.question),
    reviewed: card.reviewed,
    takenAt: Date.now(),
  };
}

export function itemFromCard(card: QuestionCard, board: Board): ExamItem {
  const now = Date.now();
  return {
    id: uid('it_'),
    question: cloneQuestion(card.question),
    reviewed: card.demo ? false : card.reviewed,
    demo: !!card.demo,
    tutorial: !!card.tutorial,
    score: defaultScore(card.question),
    answerLines: defaultAnswerLines(card.question.type),
    editedInPaper: false,
    revision: 0,
    source: sourceOf(card, board),
    addedAt: now,
    updatedAt: now,
  };
}

export type { AddCheck } from './basket';

/** 加入前检查：教程临时板拒绝；同一题卡拒绝重复；题干相同的另一张题卡需确认（实现见 basket.ts，纯逻辑）。 */
export function checkAdd(paper: ExamPaper, card: QuestionCard, board: Board): AddCheck {
  return checkAddPure(paper, card, board);
}

export function itemFromBankQuestion(bq: import('../bank/types').BankQuestion): ExamItem {
  const now = Date.now();
  return {
    id: uid('it_'),
    question: cloneQuestion(bq.question),
    reviewed: !!bq.reviewed,
    demo: false,
    tutorial: false,
    score: defaultScore(bq.question),
    answerLines: defaultAnswerLines(bq.question.type),
    editedInPaper: false,
    revision: 0,
    source: {
      boardId: `bank:${bq.id}`,
      boardTitle: '题库',
      cardId: bq.id,
      cardVersion: 1,
      questionHash: questionHash(bq.question),
      reviewed: !!bq.reviewed,
      takenAt: now,
    },
    addedAt: now,
    updatedAt: now,
  };
}

export function itemFromQuestionDirect(q: Question, reviewed = false): ExamItem {
  const now = Date.now();
  return {
    id: uid('it_'),
    question: cloneQuestion(q),
    reviewed,
    demo: false,
    tutorial: false,
    score: defaultScore(q),
    answerLines: defaultAnswerLines(q.type),
    editedInPaper: false,
    revision: 0,
    source: {
      boardId: 'ai:smart-fill',
      boardTitle: 'AI 题库补题',
      cardId: uid('q_'),
      cardVersion: 1,
      questionHash: questionHash(q),
      reviewed,
      takenAt: now,
    },
    addedAt: now,
    updatedAt: now,
  };
}

export function addBankItems(items: import('../bank/types').BankQuestion[]) {
  updatePaper((p) => {
    let cur = p;
    for (const bq of items) {
      if (cur.items.some((it) => it.source.boardId === `bank:${bq.id}` && it.source.cardId === bq.id)) continue;
      cur = { ...cur, items: insertItem(cur, itemFromBankQuestion(bq)) };
    }
    return cur;
  });
}

export function addDirectQuestions(questions: Question[], reviewed = false) {
  updatePaper((p) => {
    let cur = p;
    for (const q of questions) {
      cur = { ...cur, items: insertItem(cur, itemFromQuestionDirect(q, reviewed)) };
    }
    return cur;
  });
}

export function addItems(cards: QuestionCard[], board: Board) {
  if (board.tutorial) return;
  updatePaper((p) => {
    let cur = p;
    for (const c of cards) {
      if (cur.items.some((it) => it.source.boardId === board.id && it.source.cardId === c.id)) continue;
      cur = { ...cur, items: insertItem(cur, itemFromCard(c, board)) };
    }
    return cur;
  });
}

export function removeItem(id: string) {
  updatePaper((p) => ({ ...p, items: p.items.filter((it) => it.id !== id) }));
}

/** 卷内编辑：内容有变化即撤销「已核对」。 */
export function editItemQuestion(id: string, q: Question) {
  updateItem(id, (it) => {
    if (sameContent(it.question, q)) return it;
    return { ...it, question: cloneQuestion(q), reviewed: false, editedInPaper: true, revision: it.revision + 1 };
  });
}

/** 从白板更新：用题卡当前内容与审核状态覆盖快照（分值、答题空白保留）。 */
export function refreshItemFromCard(id: string, card: QuestionCard, board: Board) {
  if (board.tutorial) return;
  updateItem(id, (it) => ({
    ...it,
    question: cloneQuestion(card.question),
    reviewed: card.demo ? false : card.reviewed,
    demo: !!card.demo,
    tutorial: !!card.tutorial,
    editedInPaper: false,
    source: sourceOf(card, board),
  }));
}

export function setGroupByType(on: boolean) {
  updatePaper((p) => ({ ...p, groupByType: on, items: on ? sortByType(p.items) : p.items }));
}

/** 白板题卡相对快照是否有改动（内容或审核状态）。 */
export function cardChanged(it: ExamItem, card: QuestionCard) {
  return questionHash(card.question) !== it.source.questionHash || card.reviewed !== it.source.reviewed;
}

export const paperStore = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};

export function usePaperState() {
  return useSyncExternalStore(paperStore.subscribe, paperStore.get);
}
