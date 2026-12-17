// 草稿题卡（纯逻辑，不依赖 DOM / 网络 / 存储，可在 Node 下验证）。
// 生成的题先以「草稿」流式落在白板上选区（或父题）右侧：可保留（转成正式题卡，状态不变：未核对即「待审核」）、
// 换一道、丢弃。草稿只在内存中：不进撤销栈、不写自动保存，刷新即消失。
import type { BBox } from '../board/types';
import type { Question } from './types';

export interface DraftItem {
  key: string;
  question: Question;
  /** 老师在草稿上勾选了「我已核对答案」；保留后原样带到题卡上 */
  reviewed: boolean;
  /** 换一道进行中 */
  busy: boolean;
  error?: string;
  /** 世界坐标（落位时一次算好，之后不随新草稿移动） */
  x: number;
  y: number;
}

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const DRAFT_WIDTH = 380;
export const DRAFT_GAP = 20;
/** 草稿列与锚点（选区 / 父题）之间的水平间距 */
export const DRAFT_OFFSET = 56;
/** 批次条高度（草稿列下方） */
export const BATCH_BAR_H = 56;

/** 草稿卡片高度估计（只显示题干、选项与折叠的答案行）。 */
export function estimateDraftHeight(q: Pick<Question, 'stem' | 'options'> & { figure?: Question['figure'] }): number {
  const lines = (s: string) => Math.ceil(s.length / 22) + (s.match(/\n/g)?.length ?? 0);
  const fig = q.figure?.image ? 200 : q.figure?.required ? 44 : 0;
  return 112 + lines(q.stem) * 24 + q.options.length * 30 + fig;
}

const hit = (a: Rect, b: Rect) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

/**
 * 草稿列的左上角：在锚点右侧找一列不与已有题卡/草稿重叠的位置（与 makeCards 的避让规则一致）。
 * `reserveH` 是整列预计占用的高度（按将要生成的题数估计），保证流式出现的后续草稿也不压住已有题卡。
 */
export function draftColumnOrigin(anchor: BBox, reserveH: number, obstacles: readonly Rect[], width = DRAFT_WIDTH): { x: number; y: number } {
  let x = anchor.maxX + DRAFT_OFFSET;
  for (let tries = 0; tries < 12; tries++) {
    if (!obstacles.some((o) => hit({ minX: x, minY: anchor.minY, maxX: x + width, maxY: anchor.minY + reserveH }, o))) break;
    x += width + 32;
  }
  return { x, y: anchor.minY };
}

/** 下一张草稿的落点：接在同列最后一张下方。 */
export function nextDraftSlot(origin: { x: number; y: number }, drafts: readonly Pick<DraftItem, 'x' | 'y' | 'question'>[]): { x: number; y: number } {
  if (!drafts.length) return { ...origin };
  const last = drafts.reduce((a, b) => (b.y > a.y ? b : a));
  return { x: origin.x, y: last.y + estimateDraftHeight(last.question) + DRAFT_GAP };
}

/** 整批草稿（含批次条）的包围盒，用于画批次框与定位。 */
export function batchBounds(drafts: readonly Pick<DraftItem, 'x' | 'y' | 'question'>[], pendingSlots = 0, width = DRAFT_WIDTH): Rect | null {
  if (!drafts.length && !pendingSlots) return null;
  const minX = Math.min(...drafts.map((d) => d.x));
  const minY = Math.min(...drafts.map((d) => d.y));
  const maxY = Math.max(...drafts.map((d) => d.y + estimateDraftHeight(d.question)));
  return { minX, minY, maxX: minX + width, maxY: maxY + pendingSlots * (120 + DRAFT_GAP) };
}

export interface BatchSummary {
  total: number;
  reviewed: number;
  pending: number;
  warnings: number;
  needFigure: number;
}

export function batchSummary(drafts: readonly Pick<DraftItem, 'reviewed' | 'question'>[]): BatchSummary {
  const reviewed = drafts.filter((d) => d.reviewed).length;
  return {
    total: drafts.length,
    reviewed,
    pending: drafts.length - reviewed,
    warnings: drafts.reduce((s, d) => s + (d.question.checks?.length ?? 0), 0),
    needFigure: drafts.filter((d) => d.question.figure?.required && !d.question.figure.image).length,
  };
}

/**
 * 保留：选中的草稿（默认全部）转成题卡输入。审核状态原样保留——没勾「我已核对答案」的就是「待审核」，
 * 这与旧流程「未勾选就贴回」完全一致；演示/教程题即使勾选也由调用方按规则处理。
 */
export function keepPlan<T extends Pick<DraftItem, 'key' | 'question' | 'reviewed' | 'x' | 'y' | 'busy'>>(drafts: readonly T[], keys?: readonly string[]) {
  const want = keys ? new Set(keys) : null;
  const keep = drafts.filter((d) => (!want || want.has(d.key)) && !d.busy);
  const kept = new Set(keep.map((d) => d.key));
  return {
    keep,
    cards: keep.map((d) => ({ question: d.question, reviewed: d.reviewed, x: d.x, y: d.y })),
    rest: drafts.filter((d) => !kept.has(d.key)),
  };
}

/** 丢弃一张草稿（换一道进行中的不能丢弃，避免结果回来时找不到位置）。 */
export function discardDraft<T extends Pick<DraftItem, 'key' | 'busy'>>(drafts: readonly T[], key: string): T[] {
  return drafts.filter((d) => d.key !== key || d.busy);
}

/** 「全部标为已核对」：只改未在换题中的草稿；调用方必须先让老师二次确认。 */
export function markAllReviewed<T extends Pick<DraftItem, 'reviewed' | 'busy'>>(drafts: readonly T[]): T[] {
  return drafts.map((d) => (d.busy || d.reviewed ? d : { ...d, reviewed: true }));
}

/** 换一道得到新题：替换内容，位置不变，审核状态撤销（新题必须重新核对）。 */
export function replaceDraft<T extends DraftItem>(drafts: readonly T[], key: string, q: Question | null, error?: string): T[] {
  return drafts.map((d) => (d.key !== key ? d : q ? { ...d, question: q, reviewed: false, busy: false, error: undefined } : { ...d, busy: false, error: error ?? '未生成新题' }));
}

/** 审核队列：按草稿顺序切到上一张 / 下一张（不循环）。 */
export function stepKey(keys: readonly string[], cur: string | null, dir: 1 | -1): string | null {
  if (!keys.length) return null;
  const i = cur ? keys.indexOf(cur) : -1;
  if (i < 0) return keys[dir > 0 ? 0 : keys.length - 1];
  const j = i + dir;
  return j < 0 || j >= keys.length ? keys[i] : keys[j];
}
