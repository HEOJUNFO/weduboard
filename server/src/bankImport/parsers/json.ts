// JSON 题库文件解析（兼容 WeduBoard 导出包、题目数组或 { questions: [...] } 结构）。
import { normalizeKnowledgePoints } from '../../shared/knowledge.js';
import { QUESTION_TYPES, subjectOf, type QuestionType } from '../../shared/subjects.js';

export interface ParsedJsonQuestion {
  type: QuestionType;
  stem: string;
  options: { label: string; text: string }[];
  answer: string;
  answerFromSource: boolean;
  explanation: string;
  knowledgePoints: string[];
  difficulty: '基础' | '中等' | '提高';
  subject?: string;
  grade?: string;
  tags: string[];
  reviewed?: boolean;
  needsFigure: boolean;
}

const VALID_DIFF = new Set(['基础', '中等', '提高']);

export function parseJsonBankFile(
  rawText: string,
  defaults: { subject: string; grade: string; difficulty: string },
): ParsedJsonQuestion[] {
  const parsed = JSON.parse(rawText) as unknown;
  let arr: unknown[] = [];
  if (Array.isArray(parsed)) {
    arr = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.items)) arr = obj.items;
    else if (Array.isArray(obj.questions)) arr = obj.questions;
    else if (Array.isArray(obj.data)) arr = obj.data;
    else arr = [obj];
  }

  const out: ParsedJsonQuestion[] = [];
  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const o = entry as Record<string, unknown>;
    const q = (o.question && typeof o.question === 'object' ? o.question : o) as Record<string, unknown>;
    const stem = typeof q.stem === 'string' ? q.stem.trim() : typeof q.content === 'string' ? q.content.trim() : '';
    if (!stem) continue;

    const rawOptions = Array.isArray(q.options) ? q.options : [];
    const options: { label: string; text: string }[] = [];
    for (let i = 0; i < Math.min(6, rawOptions.length); i++) {
      const opt = rawOptions[i];
      if (typeof opt === 'string' && opt.trim()) {
        options.push({ label: String.fromCharCode(65 + i), text: opt.trim() });
      } else if (opt && typeof opt === 'object') {
        const oo = opt as { label?: unknown; text?: unknown };
        const txt = typeof oo.text === 'string' ? oo.text.trim() : '';
        if (!txt) continue;
        const lbl = typeof oo.label === 'string' && oo.label.trim() ? oo.label.trim().toUpperCase().replace(/[.．、]/g, '') : String.fromCharCode(65 + i);
        options.push({ label: lbl, text: txt });
      }
    }

    const rawType = typeof q.type === 'string' ? q.type : typeof o.type === 'string' ? o.type : '';
    const type: QuestionType = QUESTION_TYPES.includes(rawType as QuestionType)
      ? (rawType as QuestionType)
      : options.length >= 3
        ? '单选'
        : '解答';

    const rawAnswer = typeof q.answer === 'string' ? q.answer.trim() : '';
    const rawExplanation = typeof q.explanation === 'string' ? q.explanation.trim() : typeof q.analysis === 'string' ? q.analysis.trim() : '';
    const rawDiff = typeof o.difficulty === 'string' ? o.difficulty : typeof q.difficulty === 'string' ? q.difficulty : defaults.difficulty;
    const difficulty = (VALID_DIFF.has(rawDiff) ? rawDiff : VALID_DIFF.has(defaults.difficulty) ? defaults.difficulty : '中等') as '基础' | '中等' | '提高';

    const kps = normalizeKnowledgePoints(q.knowledgePoints ?? o.knowledgePoints, 4);
    const tags = Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => t.trim().slice(0, 20)) : [];

    out.push({
      type,
      stem,
      options: type === '单选' || type === '多选' ? options : [],
      answer: rawAnswer || '略',
      answerFromSource: Boolean(rawAnswer && rawAnswer !== '略'),
      explanation: rawExplanation || '略',
      knowledgePoints: kps,
      difficulty,
      subject: typeof o.subject === 'string' && o.subject.trim() ? subjectOf(o.subject) : undefined,
      grade: typeof o.grade === 'string' && o.grade.trim() ? o.grade.trim().slice(0, 20) : undefined,
      tags,
      reviewed: typeof o.reviewed === 'boolean' ? o.reviewed : undefined,
      needsFigure: Boolean(q.needsFigure),
    });
  }

  return out;
}
