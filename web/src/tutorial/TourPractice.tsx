// 教程专用的临时试卷。使用本板演示题卡和内置样题，不读写真实试卷、题库或知识点库。
import { useState, type Dispatch, type SetStateAction } from 'react';
import { buildSeedBankQuestions } from '../bank/seed';
import { locateCard } from '../cards/locate';
import type { QuestionCard } from '../cards/types';
import { NumField } from '../exam/fields';
import { sumScores } from '../exam/paperOps';
import { SearchField } from '../ui/controls';
import { MathText } from '../ui/MathText';
import { ui } from '../ui/uiStore';

export const LESSONS = {
  exam: { step: 5, title: '组卷', hint: '点顶部「组卷」，把刚才的题卡加入演示卷。' },
  bank: { step: 6, title: '题库', hint: '点顶部「题库」，从已有题目中再选一道入卷。' },
  knowledge: { step: 7, title: '知识点', hint: '点顶部「知识点」，按考点找回白板上的题卡。' },
} as const;
export type Lesson = keyof typeof LESSONS;

interface PracticeItem {
  id: string;
  source: 'exam' | 'bank';
  stem: string;
  score: number | null;
}

export interface Practice {
  panel: Lesson | null;
  paper: PracticeItem[];
  located: number;
}

export const emptyPractice: Practice = { panel: null, paper: [], located: 0 };

export function nextLesson({ paper, located }: Practice): Lesson | null {
  if (!paper.some((it) => it.source === 'exam')) return 'exam';
  if (!paper.some((it) => it.source === 'bank')) return 'bank';
  return located ? null : 'knowledge';
}

export interface PracticeProps {
  practice: Practice;
  setPractice: Dispatch<SetStateAction<Practice>>;
}

export function TourPractice({ practice, setPractice, cards }: PracticeProps & { cards: QuestionCard[] }) {
  const { panel, paper } = practice;
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [bank] = useState(() => buildSeedBankQuestions().filter((it) => it.subject === 'math'));
  const next = nextLesson(practice);
  if (!panel || !next) return null;

  const add = (item: Omit<PracticeItem, 'score'>) => {
    setPractice((prev) => ({ ...prev, paper: [...prev.paper, { ...item, score: 5 }] }));
  };
  const matches = bank.filter(({ question, tags }) =>
    [question.stem, ...tags, ...question.knowledgePoints].some((text) => text.includes(query.trim())),
  );
  const points = [...new Set(cards.flatMap((card) => card.question.knowledgePoints))];
  const done = panel === 'knowledge' ? practice.located > 0 : paper.some((it) => it.source === panel);
  return (
    <div className="tour-practice">
      {panel === 'exam' && (
        <>
          <p>在「题源」点 ＋ 加入试卷。可以直接改分值，正式组卷时还能调整顺序、导出学生版和教师版。</p>
          {cards.map((card, index) => (
            <div className="tour-row" key={card.id}>
              <span>题卡 {index + 1} · {card.question.type}</span>
              {paper.some((it) => it.id === card.id) ? <span className="muted">已加入</span> : (
                <button className="btn-plain btn-sm" onClick={() => add({ id: card.id, stem: card.question.stem, source: 'exam' })}>＋ 加入试卷</button>
              )}
            </div>
          ))}
          {paper.map((it, index) => (
            <div className="tour-row tour-item" key={it.id}>
              <MathText text={`${index + 1}. ${it.stem}`} />
              <NumField value={it.score} unit="分" ariaLabel={`第 ${index + 1} 题分值`} notify={setError} onCommit={(score) => {
                setError('');
                setPractice((prev) => ({ ...prev, paper: prev.paper.map((row) => row.id === it.id ? { ...row, score } : row) }));
              }} />
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
        </>
      )}
      {panel === 'bank' && (
        <>
          <p>按题干或知识点搜索，点「入卷」补题。平时也可以右键题卡，选「收入题库」。</p>
          <SearchField ariaLabel="搜索题库" placeholder="试试搜索「勾股定理」" value={query} onChange={setQuery} />
          {matches.map(({ id, question }) => (
            <div className="tour-item" key={id}>
              <MathText text={question.stem} />
              <div className="tour-row">
                <button className="bank-tag" onClick={() => setQuery(question.knowledgePoints[0])}>{question.knowledgePoints[0]}</button>
                {paper.some((it) => it.id === id) ? <span className="muted">已入卷</span> : (
                  <button className="btn-plain btn-sm" onClick={() => add({ id, stem: question.stem, source: 'bank' })}>入卷</button>
                )}
              </div>
            </div>
          ))}
          {!matches.length && <p>没有匹配的样题，试试「勾股定理」或「二次函数」。</p>}
        </>
      )}
      {panel === 'knowledge' && (
        <>
          <p>「全局知识点」可跨板书使用。在「当前白板」点题卡数量，定位相关题目。也可以勾选多个考点，点「按已选出题」。</p>
          {points.map((point) => {
            const related = cards.filter((card) => card.question.knowledgePoints.includes(point));
            return (
              <div className="tour-row" key={point}>
                <strong>{point}</strong>
                <button className="kp-card-locate" onClick={() => {
                  locateCard(related[0]);
                  ui.setCardSel(related.map((card) => card.id));
                  setPractice((prev) => ({ ...prev, located: related.length }));
                }}>本板 {related.length} 道题卡 ▸</button>
              </div>
            );
          })}
        </>
      )}
      <div className="tour-summary">演示卷 · {paper.length} 题 · {sumScores(paper.map((it) => it.score))} 分</div>
      {done && <p className="tour-next">{LESSONS[next].hint}</p>}
    </div>
  );
}
