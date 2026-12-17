// 知识点的写入与「补全知识点」（调用 /api/knowledge）。
import { store } from '../board/store';
import { autoIngestKnowledge } from '../knowledge/knowledgeStore';
import { uid } from '../lib/id';
import { subjectOf } from '../subjects/subjects';
import { inferKnowledge } from './api';
import { showModelError } from '../ui/ModelErrorDialog';
import { boardKnowledge, knowledgeBatches, normalizeKnowledgePoints } from './knowledge';

/** 改题卡的知识点（元数据：不进版本历史，不改变审核状态）。 */
export function setCardKnowledge(id: string, points: readonly string[], opts?: { skipIngest?: boolean }) {
  const normalized = normalizeKnowledgePoints([...points]);
  store.updateCard(id, (c) => ({ ...c, question: { ...c.question, knowledgePoints: normalized }, updatedAt: Date.now() }));
  if (!opts?.skipIngest && normalized.length && !store.board.tutorial) {
    void autoIngestKnowledge({
      points: normalized,
      subject: store.board.subject,
      boardId: store.board.id,
      source: 'manual',
      force: true,
    });
  }
}

/** 还没有知识点的题卡数（演示、教程题不算）。 */
export function missingKnowledgeCount(): number {
  return knowledgeBatches(store.board.cards).reduce((a, b) => a + b.cards.length, 0);
}

let running: AbortController | null = null;
export const knowledgeFilling = () => !!running;

/** 补全知识点：ids 缺省 = 所有缺知识点的题卡。返回补上的题数。 */
export async function fillKnowledge(ids: readonly string[] | null, notify: (m: string, k?: 'info' | 'error') => void): Promise<number> {
  if (running) return 0;
  const pool = ids ? store.board.cards.filter((c) => ids.includes(c.id)) : store.board.cards;
  const batches = knowledgeBatches(pool);
  if (!batches.length) {
    notify('这些题卡都已经有知识点了');
    return 0;
  }
  const ac = new AbortController();
  running = ac;
  let done = 0;
  try {
    for (const b of batches) {
      const items = await inferKnowledge(
        {
          requestId: uid('kp'),
          subject: b.subject,
          grade: b.grade,
          known: [...new Set(boardKnowledge(store.board.cards))].slice(0, 60),
          questions: b.cards.map((c) => ({ id: c.id, type: c.question.type, stem: c.question.stem.slice(0, 3000), options: c.question.options.slice(0, 6) })),
        },
        ac.signal,
      );
      const batchPoints: string[] = [];
      for (const it of items) {
        const pts = normalizeKnowledgePoints(it.knowledgePoints);
        const c = store.getCard(it.id);
        // 推断期间老师自己填了：不覆盖
        if (!c || !pts.length || normalizeKnowledgePoints(c.question.knowledgePoints).length) continue;
        setCardKnowledge(it.id, pts, { skipIngest: true });
        batchPoints.push(...pts);
        done++;
      }
      if (batchPoints.length) {
        void autoIngestKnowledge({
          points: batchPoints,
          subject: subjectOf(b.subject),
          grade: b.grade,
          boardId: store.board.id,
          source: 'ai_infer',
        });
      }
    }
    notify(done ? `已为 ${done} 道题补全知识点（AI 推断，可在检查器里修改）` : '没有推断出知识点，请稍后再试');
  } catch (e) {
    showModelError({ task: '补全知识点', error: e });
  } finally {
    running = null;
  }
  return done;
}
