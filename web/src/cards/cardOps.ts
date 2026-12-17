import type { BBox } from '../board/types';
import type { Question } from '../ai/types';
import type { GenerationMeta, QuestionCard, SourceRef } from './types';
import { store } from '../board/store';
import { uid } from '../lib/id';

export const CARD_WIDTH = 380;

export function estimateCardHeight(q: Question): number {
  const lines = (s: string) => Math.ceil(s.length / 22) + (s.match(/\n/g)?.length ?? 0);
  const img = q.figure?.image;
  const fig = img ? Math.min(FIGURE_CARD_MAX_H, ((CARD_WIDTH - 32) * img.height) / Math.max(1, img.width)) + 12 : q.figure?.required ? 44 : 0;
  return 96 + lines(q.stem) * 24 + fig + q.options.length * 30 + lines(q.answer) * 22 + Math.min(10, lines(q.explanation)) * 22;
}

/** 题卡上题图的最大显示高度 */
export const FIGURE_CARD_MAX_H = 240;

function overlaps(a: BBox, cards: QuestionCard[]) {
  return cards.some((c) => {
    const b = { minX: c.x, minY: c.y, maxX: c.x + c.w, maxY: c.y + estimateCardHeight(c.question) };
    return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
  });
}

/** 在锚点右侧空白处纵向排列题卡，避开已有题卡。 */
export function makeCards(
  items: { question: Question; reviewed: boolean }[],
  anchor: BBox,
  opts: { source?: SourceRef; demo?: boolean; tutorial?: boolean; gen?: GenerationMeta; parentId?: string },
): QuestionCard[] {
  const existing = store.board.cards;
  const now = Date.now();
  let x = anchor.maxX + 56;
  const totalH = items.reduce((s, it) => s + estimateCardHeight(it.question) + 20, 0);
  for (let tries = 0; tries < 12; tries++) {
    if (!overlaps({ minX: x, minY: anchor.minY, maxX: x + CARD_WIDTH, maxY: anchor.minY + totalH }, existing)) break;
    x += CARD_WIDTH + 32;
  }
  let y = anchor.minY;
  return items.map((it) => {
    const card: QuestionCard = {
      id: uid('c_'),
      x,
      y,
      w: CARD_WIDTH,
      question: it.question,
      reviewed: it.reviewed,
      demo: !!opts.demo,
      ...(opts.tutorial ? { tutorial: true } : {}),
      versions: [{ question: it.question, at: now, reason: '生成' }],
      source: opts.source,
      ...(opts.parentId ? { parentId: opts.parentId } : {}),
      ...(opts.gen ? { gen: opts.gen } : {}),
      createdAt: now,
      updatedAt: now,
    };
    y += estimateCardHeight(it.question) + 20;
    return card;
  });
}

/** 修改题目内容并记录版本（保留最近 20 版）。 */
export function setCardQuestion(id: string, q: Question, reason: '编辑' | '重生成' | '回退' | '配图', reviewed?: boolean) {
  store.updateCard(id, (c) => ({
    ...c,
    question: q,
    reviewed: reviewed ?? c.reviewed,
    versions: [...c.versions, { question: q, at: Date.now(), reason }].slice(-20),
    updatedAt: Date.now(),
  }));
}

/** 来源板书是否被修改（元素被擦除或移动）。 */
export function sourceModified(c: QuestionCard): boolean {
  if (!c.source) return false;
  const els = store.getElements(c.source.elementIds);
  if (els.length !== c.source.elementIds.length) return true;
  return false;
}

/** 在指定位置创建题卡（草稿保留时：题卡就落在草稿原来的位置，所见即所得）。 */
export function makeCardsAt(
  items: { question: Question; reviewed: boolean; x: number; y: number }[],
  opts: { source?: SourceRef; demo?: boolean; tutorial?: boolean; gen?: GenerationMeta; parentId?: string; alsoFrom?: string[] },
): QuestionCard[] {
  const now = Date.now();
  return items.map((it) => ({
    id: uid('c_'),
    x: it.x,
    y: it.y,
    w: CARD_WIDTH,
    question: it.question,
    reviewed: !!opts.demo ? false : it.reviewed,
    demo: !!opts.demo,
    ...(opts.tutorial ? { tutorial: true } : {}),
    versions: [{ question: it.question, at: now, reason: '生成' as const }],
    source: opts.source,
    ...(opts.parentId ? { parentId: opts.parentId } : {}),
    ...(opts.alsoFrom?.length ? { alsoFrom: opts.alsoFrom } : {}),
    ...(opts.gen ? { gen: opts.gen } : {}),
    createdAt: now,
    updatedAt: now,
  }));
}

/** 题卡在白板上的矩形（世界坐标，按估计高度）。 */
export function cardRect(c: QuestionCard) {
  return { minX: c.x, minY: c.y, maxX: c.x + c.w, maxY: c.y + estimateCardHeight(c.question) };
}
