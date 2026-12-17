// 知识点：规范化、内置目录与建议排序与后端共用同一份源码（server/src/shared/knowledge.ts）。
export * from '../../../server/src/shared/knowledge.js';
import { normalizeKnowledgePoints } from '../../../server/src/shared/knowledge.js';

/** 板书上所有题卡的知识点（可重复，用于按次数排序建议）。 */
export function boardKnowledge(cards: readonly { question: { knowledgePoints?: unknown } }[]): string[] {
  return cards.flatMap((c) => normalizeKnowledgePoints(c.question.knowledgePoints, 8));
}

/** 「补全知识点」的分批：按学科 + 年级分组（同一批共用学科年级），每批 ≤ size 题。没有知识点的题卡才参与。 */
export function knowledgeBatches<C extends { id: string; demo?: boolean; tutorial?: boolean; question: { knowledgePoints?: unknown }; gen?: { params?: { subject?: string; grade?: string } }; source?: { params?: { subject?: string; grade?: string } } }>(
  cards: readonly C[],
  size = 20,
): { subject: string; grade: string; cards: C[] }[] {
  const groups = new Map<string, { subject: string; grade: string; cards: C[] }>();
  const out: { subject: string; grade: string; cards: C[] }[] = [];
  for (const c of cards) {
    if (c.demo || c.tutorial || normalizeKnowledgePoints(c.question.knowledgePoints).length) continue;
    const p = c.gen?.params ?? c.source?.params;
    const subject = (p?.subject || '数学').slice(0, 20);
    const grade = (p?.grade || '').slice(0, 20);
    const k = `${subject}|${grade}`;
    let g = groups.get(k);
    if (!g || g.cards.length >= size) {
      g = { subject, grade, cards: [] };
      groups.set(k, g);
      out.push(g);
    }
    g.cards.push(c);
  }
  return out;
}

/** 标签行折叠：按顺序放，最多 max 个，且总字数（每个另计 2 字的内边距）不超过 budget；至少放 1 个。 */
export function kpVisible(points: readonly string[], max = 3, budget = 22): { shown: string[]; hidden: number } {
  const shown: string[] = [];
  let used = 0;
  for (const p of points) {
    const cost = [...p].length + 2;
    if (shown.length >= max || (shown.length && used + cost > budget)) break;
    shown.push(p);
    used += cost;
  }
  return { shown, hidden: points.length - shown.length };
}
