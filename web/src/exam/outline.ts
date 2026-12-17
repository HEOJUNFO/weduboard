// 组卷工作台的纯逻辑：大纲拖拽排序（分节时只能在节内）、节内统一设分、问题汇总、题源分组与筛选。
// 不依赖 DOM / 存储，可在 Node 下验证（check:ux）。
import { normalizeKnowledgePoints } from '../ai/knowledge';
import type { QuestionType } from '../ai/types';
import type { ExamItem, ExamPaper } from './types';
import { cleanScore, sections } from './paperOps';
import { figureState } from '../figures/model';

export type ReorderResult = { ok: true; items: ExamItem[] } | { ok: false; reason: string };

/**
 * 把 id 移到「放在 targetId 之前/之后」（targetId 为空 = 放到最后）。
 * 分节时只能在同一题型节内移动：跨节返回原因（题型决定分节），不改动顺序。
 */
export function reorderItem(p: Pick<ExamPaper, 'items' | 'groupByType'>, id: string, targetId: string | null, place: 'before' | 'after' = 'before'): ReorderResult {
  const from = p.items.findIndex((it) => it.id === id);
  if (from < 0) return { ok: false, reason: '找不到这道题' };
  if (targetId === id) return { ok: true, items: p.items };
  const moving = p.items[from];
  const rest = p.items.filter((it) => it.id !== id);
  let at: number;
  if (targetId == null) {
    if (p.groupByType) {
      // 放到本节末尾
      const last = rest.map((it) => it.question.type).lastIndexOf(moving.question.type);
      at = last < 0 ? from : last + 1;
    } else at = rest.length;
  } else {
    const t = rest.findIndex((it) => it.id === targetId);
    if (t < 0) return { ok: false, reason: '找不到目标位置' };
    if (p.groupByType && rest[t].question.type !== moving.question.type)
      return { ok: false, reason: `按题型分节时，「${moving.question.type}」题只能在本节内移动（关闭「按题型分节」后可自由排序）` };
    at = place === 'before' ? t : t + 1;
  }
  const items = [...rest.slice(0, at), moving, ...rest.slice(at)];
  return { ok: true, items };
}

/** 本节（type = null 表示不分节时的整卷）每题统一设分。 */
export function setSectionScore(p: Pick<ExamPaper, 'items' | 'groupByType'>, type: QuestionType | null, score: number | null): ExamItem[] {
  const v = score == null ? null : cleanScore(score);
  return p.items.map((it) => (type == null || it.question.type === type ? { ...it, score: v } : it));
}

export type IssueKind = 'pending' | 'figure' | 'unscored' | 'demo' | 'changed';

export interface PaperIssue {
  kind: IssueKind;
  text: string;
  itemIds: string[];
  /** 显示题号 */
  nos: number[];
}

/**
 * 问题栏：待审核、待补图、未设分、演示题、白板已改动（changed 由调用方传入：itemId → 白板题卡已改动）。
 * 按严重程度排序，空的不列。
 */
export function paperIssues(p: Pick<ExamPaper, 'items'>, changed: ReadonlySet<string> = new Set()): PaperIssue[] {
  const pick = (kind: IssueKind, pred: (it: ExamItem) => boolean, text: (n: number) => string): PaperIssue | null => {
    const hits = p.items.map((it, i) => ({ it, no: i + 1 })).filter((x) => pred(x.it));
    return hits.length ? { kind, text: text(hits.length), itemIds: hits.map((h) => h.it.id), nos: hits.map((h) => h.no) } : null;
  };
  return [
    pick('pending', (it) => !it.reviewed, (n) => `${n} 题待审核`),
    pick('figure', (it) => figureState(it.question) === 'missing', (n) => `${n} 题待补图`),
    pick('demo', (it) => it.demo || it.tutorial, (n) => `${n} 道演示题`),
    pick('changed', (it) => changed.has(it.id), (n) => `${n} 题白板已改动`),
    pick('unscored', (it) => cleanScore(it.score) == null, (n) => `${n} 题未设分`),
  ].filter((x): x is PaperIssue => !!x);
}

/** 显示题号（与 sections 一致）。 */
export function displayNumbers(p: ExamPaper): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of sections(p)) s.items.forEach((it, k) => m.set(it.id, s.startNo + k));
  return m;
}

// ---------------- 题源 ----------------

export interface SourceCard {
  id: string;
  parentId?: string;
  reviewed: boolean;
  demo?: boolean;
  tutorial?: boolean;
  createdAt?: number;
  question: { type: QuestionType; stem: string; figure?: { required?: boolean; image?: unknown }; knowledgePoints?: unknown };
}

export interface SourceFilter {
  status: 'all' | 'reviewed' | 'pending';
  type: QuestionType | 'all';
  withFigure: boolean;
  text: string;
  /** 知识点筛选（'' = 全部；忽略大小写与空格） */
  kp?: string;
}

export const DEFAULT_SOURCE_FILTER: SourceFilter = { status: 'all', type: 'all', withFigure: false, text: '', kp: '' };

const kpKey = (s: string) => s.toLowerCase().replace(/\s+/g, '');

/** 题目是否含某个知识点（kp 为空 = 都算）。 */
export function hasKnowledgePoint(q: { knowledgePoints?: unknown }, kp: string | undefined): boolean {
  if (!kp?.trim()) return true;
  const k = kpKey(kp);
  return normalizeKnowledgePoints(q.knowledgePoints).some((p) => kpKey(p) === k);
}

/** 题源 / 试卷里出现的知识点及题数（多到少，同数按拼音），用于筛选下拉。 */
export function knowledgeFacets(qs: readonly { knowledgePoints?: unknown }[]): { point: string; count: number }[] {
  const m = new Map<string, { point: string; count: number }>();
  for (const q of qs)
    for (const p of normalizeKnowledgePoints(q.knowledgePoints)) {
      const k = kpKey(p);
      const cur = m.get(k);
      if (cur) cur.count++;
      else m.set(k, { point: p, count: 1 });
    }
  return [...m.values()].sort((a, b) => b.count - a.count || a.point.localeCompare(b.point, 'zh'));
}

export function matchesFilter(c: SourceCard, f: SourceFilter): boolean {
  if (f.status === 'reviewed' && !c.reviewed) return false;
  if (f.status === 'pending' && c.reviewed) return false;
  if (f.type !== 'all' && c.question.type !== f.type) return false;
  if (f.withFigure && !c.question.figure?.image) return false;
  const t = f.text.trim();
  if (t && !c.question.stem.includes(t)) return false;
  if (!hasKnowledgePoint(c.question, f.kp)) return false;
  return true;
}

export interface SourceRow<C extends SourceCard = SourceCard> {
  card: C;
  /** 题卡在板书中的编号（与白板一致，从 1 开始） */
  no: number;
  depth: number;
  /** 子孙中命中筛选的数量（用于折叠行的提示） */
  childCount: number;
  /** 本行自身是否命中筛选（祖先行可能只是为了保留结构而显示） */
  match: boolean;
}

/**
 * 题源按题目树分组：根题在前，子题缩进跟在父题下（迭代，不递归）。
 * 筛选时保留命中题的祖先行（灰显），让「母题 + 变式」结构始终可见；折叠的节点不展开子孙。
 */
export function sourceRows<C extends SourceCard>(cards: readonly C[], f: SourceFilter, collapsed: ReadonlySet<string> = new Set()): SourceRow<C>[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const no = new Map(cards.map((c, i) => [c.id, i + 1]));
  const kids = new Map<string, C[]>();
  const roots: C[] = [];
  for (const c of cards) {
    if (c.parentId && byId.has(c.parentId) && c.parentId !== c.id) {
      const arr = kids.get(c.parentId) ?? [];
      arr.push(c);
      kids.set(c.parentId, arr);
    } else roots.push(c);
  }
  // 自下而上算「子树内是否有命中」
  const hitIn = new Map<string, number>();
  const order: { c: C; depth: number }[] = [];
  const stack: { c: C; depth: number }[] = roots.map((c) => ({ c, depth: 0 })).reverse();
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur.c.id)) continue;
    seen.add(cur.c.id);
    order.push(cur);
    const ch = kids.get(cur.c.id) ?? [];
    for (let i = ch.length - 1; i >= 0; i--) stack.push({ c: ch[i], depth: cur.depth + 1 });
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const { c } = order[i];
    const own = matchesFilter(c, f) ? 1 : 0;
    const sub = (kids.get(c.id) ?? []).reduce((s, k) => s + (hitIn.get(k.id) ?? 0), 0);
    hitIn.set(c.id, own + sub);
  }
  const out: SourceRow<C>[] = [];
  let skipDepth = -1;
  for (const { c, depth } of order) {
    if (skipDepth >= 0) {
      if (depth > skipDepth) continue;
      skipDepth = -1;
    }
    if (!(hitIn.get(c.id) ?? 0)) continue;
    const match = matchesFilter(c, f);
    out.push({ card: c, no: no.get(c.id) ?? 0, depth, childCount: (hitIn.get(c.id) ?? 0) - (match ? 1 : 0), match });
    if (collapsed.has(c.id)) skipDepth = depth;
  }
  return out;
}

/** 「全部加入筛选结果」：命中筛选、尚未在卷中的题卡（按白板编号顺序）。 */
export function addableFromRows<C extends SourceCard>(rows: readonly SourceRow<C>[], inPaper: ReadonlySet<string>): C[] {
  return rows.filter((r) => r.match && !inPaper.has(r.card.id)).map((r) => r.card);
}

/** 移到本节最前 / 最后（不分节时 = 整卷最前 / 最后）。已经在那里时返回原数组。 */
export function moveToEdge(p: Pick<ExamPaper, 'items' | 'groupByType'>, id: string, edge: 'first' | 'last'): ExamItem[] {
  const it = p.items.find((x) => x.id === id);
  if (!it) return p.items;
  const peers = p.groupByType ? p.items.filter((x) => x.question.type === it.question.type) : p.items;
  const target = edge === 'first' ? peers[0] : peers[peers.length - 1];
  if (!target || target.id === id) return p.items;
  const r = reorderItem(p, id, target.id, edge === 'first' ? 'before' : 'after');
  return r.ok ? r.items : p.items;
}

/** 某道题能否上移 / 下移（分节时只在节内）。 */
export function canMove(p: Pick<ExamPaper, 'items' | 'groupByType'>, id: string, dir: -1 | 1): boolean {
  const i = p.items.findIndex((x) => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= p.items.length) return false;
  return !p.groupByType || p.items[i].question.type === p.items[j].question.type;
}
