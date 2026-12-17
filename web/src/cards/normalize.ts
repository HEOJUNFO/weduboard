// 读取旧数据/备份时规范化题卡（纯函数，绝不抛错）：
// - 题图字段只保留合法引用（不含 base64）；旧题卡没有题图字段，原样兼容
// - 结构明显损坏的题卡丢弃，不让整块板书打不开
import { normalizeKnowledgePoints } from '../ai/knowledge';
import type { QuestionCard } from './types';
import type { Question } from '../ai/types';
import { sanitizeFigureRef, sanitizeQuestionFigures } from '../figures/model';
import { repairTree } from './tree';

function normalizeQuestion(raw: unknown): Question | null {
  const q = raw as Partial<Question> | null;
  if (!q || typeof q !== 'object' || typeof q.stem !== 'string') return null;
  const base: Question = {
    ...(q as Question),
    options: Array.isArray(q.options) ? q.options : [],
    answer: typeof q.answer === 'string' ? q.answer : '',
    explanation: typeof q.explanation === 'string' ? q.explanation : '',
    checks: Array.isArray(q.checks) ? q.checks : [],
    sourceRegionIds: Array.isArray(q.sourceRegionIds) ? q.sourceRegionIds : [],
    knowledgePoints: normalizeKnowledgePoints(q.knowledgePoints, 6),
  };
  return sanitizeQuestionFigures(base);
}

export function normalizeCards(raw: unknown): QuestionCard[] {
  if (!Array.isArray(raw)) return [];
  const out: QuestionCard[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const c = r as Partial<QuestionCard> | null;
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || seen.has(c.id)) continue;
    const question = normalizeQuestion(c.question);
    if (!question) continue;
    seen.add(c.id);
    const versions = Array.isArray(c.versions)
      ? c.versions.flatMap((v) => {
          const vq = normalizeQuestion(v?.question);
          return vq ? [{ ...v, question: vq }] : [];
        })
      : [];
    let gen = c.gen && typeof c.gen === 'object' ? c.gen : undefined;
    if (gen?.from) {
      const f = gen.from;
      const ok = f && typeof f === 'object' && typeof f.cardId === 'string' && f.question && typeof f.question.stem === 'string';
      if (!ok) gen = { ...gen, from: undefined };
      else {
        const fig = sanitizeFigureRef(f.figure);
        gen = {
          ...gen,
          from: {
            ...f,
            figureConditions: typeof f.figureConditions === 'string' ? f.figureConditions : '',
            adoptedAssumptions: Array.isArray(f.adoptedAssumptions) ? f.adoptedAssumptions : [],
            rejectedAssumptions: Array.isArray(f.rejectedAssumptions) ? f.rejectedAssumptions : [],
            figure: fig,
          },
        };
        if (!fig) delete gen.from!.figure;
      }
    }
    const card: QuestionCard = {
      ...(c as QuestionCard),
      gen,
      x: Number.isFinite(c.x) ? (c.x as number) : 0,
      y: Number.isFinite(c.y) ? (c.y as number) : 0,
      w: Number.isFinite(c.w) && (c.w as number) > 0 ? (c.w as number) : 380,
      question,
      reviewed: !!c.reviewed,
      demo: !!c.demo,
      versions: versions.length ? versions : [{ question, at: typeof c.createdAt === 'number' ? c.createdAt : 0, reason: '生成' }],
    };
    // 收起状态只认 true；其他值（旧数据、脏数据）一律视为展开
    if (c.collapsed === true) card.collapsed = true;
    else delete card.collapsed;
    if (c.pinned === true) card.pinned = true;
    else delete card.pinned;
    out.push(card);
  }
  // 树关系修复：自环、环、悬空父引用断开为根（不删除任何题卡）
  return repairTree(out);
}

export { normalizeQuestion };
