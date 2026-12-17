// 组卷的纯逻辑：分值解析与汇总、分节排序、快照、规范化。无 DOM / 存储依赖，便于单独校验。
import { normalizeTypography } from './typography';
import { stepScoreTotal } from '../subjects/subjects';
import { QUESTION_TYPES, type Question, type QuestionType } from '../ai/types';
import { FIGURE_POSITIONS, type ExamItem, type ExamPaper } from './types';
import { figureHashPart, sanitizeQuestionFigures } from '../figures/model';
import { normalizeLayout } from '../export/paperFormat';

export const SCORE_MAX = 100;
export const DURATION_MAX = 600;
export const ANSWER_LINE_CHOICES = [0, 2, 4, 6, 8, 12, 16, 24] as const;
export const DEFAULT_FIELDS = '班级 姓名 学号';

const FULLWIDTH = /[０-９．]/g;
function halfWidth(s: string) {
  return s.replace(FULLWIDTH, (c) => (c === '．' ? '.' : String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
}

export type ScoreParse = { ok: true; value: number | null } | { ok: false; message: string };

/** 解析分值输入：空 → null；0–100，最多 1 位小数（多余位四舍五入）；其他一律拒绝，绝不返回 NaN。 */
export function parseScore(input: string): ScoreParse {
  const s = halfWidth(input).trim().replace(/分$/, '').trim();
  if (s === '') return { ok: true, value: null };
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(s)) return { ok: false, message: '分值只能是数字' };
  const n = Number(s);
  if (!Number.isFinite(n)) return { ok: false, message: '分值无效' };
  const v = Math.round(n * 10) / 10;
  if (v < 0 || v > SCORE_MAX) return { ok: false, message: `分值需在 0–${SCORE_MAX} 之间` };
  return { ok: true, value: v };
}

/** 防御：存储中读出的分值若不合法，按「未设分」处理。 */
export function cleanScore(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > SCORE_MAX) return null;
  return Math.round(v * 10) / 10;
}

/** 以十分位整数求和，避免浮点误差。 */
export function sumScores(scores: (number | null)[]): number {
  let tenths = 0;
  for (const s of scores) {
    const c = cleanScore(s);
    if (c != null) tenths += Math.round(c * 10);
  }
  return tenths / 10;
}

export function formatScore(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return '';
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

export function parseDuration(input: string): { ok: true; value: number | null } | { ok: false; message: string } {
  const s = halfWidth(input).trim().replace(/分钟$/, '').trim();
  if (s === '') return { ok: true, value: null };
  if (!/^\d+$/.test(s)) return { ok: false, message: '时长请填整数分钟' };
  const n = Number(s);
  if (n < 1 || n > DURATION_MAX) return { ok: false, message: `时长需在 1–${DURATION_MAX} 分钟之间` };
  return { ok: true, value: n };
}

export function paperTotals(p: ExamPaper) {
  const unscored = p.items.filter((it) => cleanScore(it.score) == null).length;
  return { total: sumScores(p.items.map((it) => it.score)), unscored, count: p.items.length };
}

export const typeRank = (t: QuestionType) => {
  const i = QUESTION_TYPES.indexOf(t);
  return i < 0 ? QUESTION_TYPES.length : i;
};

/** 按题型稳定排序（同题型内保持原顺序）。 */
export function sortByType(items: ExamItem[]): ExamItem[] {
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => typeRank(a.it.question.type) - typeRank(b.it.question.type) || a.i - b.i)
    .map((x) => x.it);
}

export interface Section {
  type: QuestionType | null;
  items: ExamItem[];
  /** 本节第一题的全卷题号（从 1 开始） */
  startNo: number;
}

/** 显示用分节；未分节时整卷为一节（type = null）。 */
export function sections(p: ExamPaper): Section[] {
  if (!p.groupByType) return p.items.length ? [{ type: null, items: p.items, startNo: 1 }] : [];
  const out: Section[] = [];
  let no = 1;
  for (const it of p.items) {
    const last = out[out.length - 1];
    if (last && last.type === it.question.type) last.items.push(it);
    else out.push({ type: it.question.type, items: [it], startNo: no });
    no++;
  }
  return out;
}

const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
export const sectionOrdinal = (i: number) => CN[i] ?? String(i + 1);

/** 本节所有小题都有分值且完全相同时，返回统一分值；否则返回 null。 */
export function sectionUniformScore(s: Section): number | null {
  if (!s.items.length) return null;
  const first = cleanScore(s.items[0].score);
  if (first == null) return null;
  for (let i = 1; i < s.items.length; i++) {
    if (cleanScore(s.items[i].score) !== first) return null;
  }
  return first;
}

export function sectionTitle(s: Section, i: number): string {
  const total = sumScores(s.items.map((it) => it.score));
  const allScored = s.items.every((it) => cleanScore(it.score) != null);
  const uniform = sectionUniformScore(s);
  const name = s.type ? `${s.type}题` : '试题';
  if (allScored && uniform != null && s.type && s.type !== '解答') {
    return `${sectionOrdinal(i)}、${name}（本大题共 ${s.items.length} 小题，每小题 ${formatScore(uniform)} 分，共 ${formatScore(total)} 分）`;
  }
  return `${sectionOrdinal(i)}、${name}（本大题共 ${s.items.length} 小题${allScored ? `，共 ${formatScore(total)} 分` : ''}）`;
}

/** 新加入的题插到所在题型一节的末尾（分节时），否则追加到最后。 */
export function insertItem(p: ExamPaper, item: ExamItem): ExamItem[] {
  if (!p.groupByType) return [...p.items, item];
  const r = typeRank(item.question.type);
  let at = p.items.length;
  for (let i = 0; i < p.items.length; i++) {
    if (typeRank(p.items[i].question.type) > r) {
      at = i;
      break;
    }
  }
  return [...p.items.slice(0, at), item, ...p.items.slice(at)];
}

/** 上移/下移；分节时只在同一题型内移动。返回 null 表示不可移动。 */
export function moveItem(p: ExamPaper, id: string, dir: -1 | 1): ExamItem[] | null {
  const i = p.items.findIndex((it) => it.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= p.items.length) return null;
  if (p.groupByType && p.items[i].question.type !== p.items[j].question.type) return null;
  const next = p.items.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** 题目内容哈希（FNV-1a 32 位，仅用于比较是否改动）。 */
export function questionHash(q: Question): string {
  // 题图参与比较（换图也算改动）；没有题图的旧题哈希与以前完全相同，不会误报「白板已改动」
  const fig = figureHashPart(q);
  const s = JSON.stringify(fig ? [q.type, q.stem, q.options, q.answer, q.explanation, fig] : [q.type, q.stem, q.options, q.answer, q.explanation]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function sameContent(a: Question, b: Question) {
  return questionHash(a) === questionHash(b);
}

export function cloneQuestion(q: Question): Question {
  return JSON.parse(JSON.stringify(q)) as Question;
}

/** 学生版答题空白默认行数：大题按题型（解答 / 计算 / 实验探究 8 行，实验 / 推断 6 行），客观题 0。 */
export function defaultAnswerLines(t: QuestionType) {
  return ANSWER_LINES_BY_TYPE[t] ?? 0;
}
const ANSWER_LINES_BY_TYPE: Partial<Record<QuestionType, number>> = { 解答: 8, 计算: 8, 实验探究: 8, 实验: 6, 推断: 6 };

/** 加入试卷时的默认分值：解析里有分步给分「（n分）」就用各步之和，否则不设。 */
export function defaultScore(q: Pick<Question, 'explanation'>): number | null {
  const t = stepScoreTotal(q.explanation);
  return t !== null && t > 0 && t <= 100 ? t : null;
}

/** 规范化旧数据/坏数据，缺失字段补默认值，非法分值置空。 */
export function normalizePaper(raw: unknown): ExamPaper | null {
  const p = raw as Partial<ExamPaper> | null;
  if (!p || typeof p !== 'object' || typeof p.id !== 'string') return null;
  const now = Date.now();
  const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
  const items: ExamItem[] = Array.isArray(p.items)
    ? p.items
        .filter((it): it is ExamItem => !!it && typeof it === 'object' && !!it.question && typeof it.question.stem === 'string')
        .map((it) => ({
          ...it,
          id: str(it.id) || `it_${Math.random().toString(16).slice(2)}`,
          question: sanitizeQuestionFigures({
            ...it.question,
            options: Array.isArray(it.question.options) ? it.question.options : [],
            answer: str(it.question.answer),
            explanation: str(it.question.explanation),
            checks: Array.isArray(it.question.checks) ? it.question.checks : [],
            sourceRegionIds: Array.isArray(it.question.sourceRegionIds) ? it.question.sourceRegionIds : [],
            knowledgePoints: Array.isArray(it.question.knowledgePoints) ? it.question.knowledgePoints : [],
          }),
          reviewed: it.demo ? false : !!it.reviewed,
          demo: !!it.demo,
          tutorial: !!it.tutorial,
          score: cleanScore(it.score),
          answerLines: ANSWER_LINE_CHOICES.includes(it.answerLines as never) ? it.answerLines : defaultAnswerLines(it.question.type),
          figurePosition: it.figurePosition && FIGURE_POSITIONS.includes(it.figurePosition) ? it.figurePosition : 'center',
          editedInPaper: !!it.editedInPaper,
          revision: typeof it.revision === 'number' ? it.revision : 0,
          source: it.source ?? { boardId: '', boardTitle: '', cardId: '', cardVersion: 0, questionHash: '', reviewed: false, takenAt: 0 },
          addedAt: typeof it.addedAt === 'number' ? it.addedAt : now,
          updatedAt: typeof it.updatedAt === 'number' ? it.updatedAt : now,
        }))
    : [];
  const groupByType = p.groupByType !== false;
  const dur = typeof p.durationMin === 'number' && Number.isInteger(p.durationMin) && p.durationMin >= 1 && p.durationMin <= DURATION_MAX ? p.durationMin : null;
  return {
    schema: 1,
    id: p.id,
    title: str(p.title, '未命名试卷'),
    subtitle: str(p.subtitle),
    durationMin: dur,
    instructions: str(p.instructions),
    fields: { enabled: p.fields?.enabled !== false, text: str(p.fields?.text, DEFAULT_FIELDS) },
    groupByType,
    layout: normalizeLayout(p.layout),
    teacherKnowledge: p.teacherKnowledge !== false,
    typography: normalizeTypography(p.typography),
    items: groupByType ? sortByType(items) : items,
    createdAt: typeof p.createdAt === 'number' ? p.createdAt : now,
    updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : now,
  };
}

/**
 * 安全的下载文件名：去掉路径分隔符、Windows 保留字符、控制字符、首尾点和空格，避免保留设备名，限制长度。
 */
export function safeFileName(s: string, fallback = '试卷', max = 60): string {
  let out = (s ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  out = Array.from(out).slice(0, max).join('').replace(/[.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(out)) out = `_${out}`;
  return out || fallback;
}
