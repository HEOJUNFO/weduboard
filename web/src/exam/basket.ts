// 试卷篮（纯逻辑）：白板题卡与「当前试卷」的关系——是否已加入、在卷中的题号、能否加入。
// paperStore 的 checkAdd 也用这里的实现，保证白板、组卷工作台两处规则完全一致。
import type { ExamPaper } from './types';

interface CardLike {
  id: string;
  question: { stem: string };
  demo?: boolean;
  tutorial?: boolean;
}
interface BoardLike {
  id: string;
  tutorial?: boolean;
}

export type AddCheck = { kind: 'ok' } | { kind: 'already'; no: number } | { kind: 'sameStem'; no: number } | { kind: 'blocked'; reason: string };

/** 加入前检查：教程临时板拒绝；同一题卡拒绝重复；题干相同的另一张题卡需确认。题号按显示顺序（从 1 开始）。 */
export function checkAddPure(paper: Pick<ExamPaper, 'items'>, card: CardLike, board: BoardLike): AddCheck {
  if (board.tutorial) return { kind: 'blocked', reason: '演示教程的临时白板不能组卷，请退出教程后再试' };
  const at = paper.items.findIndex((it) => it.source.boardId === board.id && it.source.cardId === card.id);
  if (at >= 0) return { kind: 'already', no: at + 1 };
  const idx = paper.items.findIndex((it) => it.question.stem.trim() === card.question.stem.trim());
  if (idx >= 0) return { kind: 'sameStem', no: idx + 1 };
  return { kind: 'ok' };
}

/** 当前板书上每张题卡在试卷中的题号（未加入的不在表中）。题号 = items 顺序（分节时 items 已按题型排好）。 */
export function paperNumbers(paper: Pick<ExamPaper, 'items'> | null | undefined, boardId: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!paper) return out;
  paper.items.forEach((it, i) => {
    if (it.source.boardId === boardId && !out.has(it.source.cardId)) out.set(it.source.cardId, i + 1);
  });
  return out;
}

/** 工具条徽标文字：0 题不显示，超过 99 显示 99+。 */
export function basketBadge(count: number): string {
  if (!count || count < 0) return '';
  return count > 99 ? '99+' : String(count);
}
