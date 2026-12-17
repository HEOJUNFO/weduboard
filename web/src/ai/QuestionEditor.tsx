import { useState } from 'react';
import type { Question, QuestionCheck } from './types';
import { MathText } from '../ui/MathText';

const CHECK_LABEL: Record<QuestionCheck['kind'], string> = {
  insufficient: '题设可能不充分',
  out_of_scope: '可能超纲',
  ambiguous: '表述可能有歧义',
  self_check_mismatch: '自检不一致',
  other: '提示',
};

export function Checks({ checks }: { checks: QuestionCheck[] }) {
  if (!checks.length) return null;
  return (
    <ul className="q-checks">
      {checks.map((c, i) => (
        <li key={i}>
          <b>{CHECK_LABEL[c.kind] ?? '提示'}</b>
          {c.message}
        </li>
      ))}
    </ul>
  );
}

interface Props {
  question: Question;
  onChange: (q: Question) => void;
  /** 默认只读预览，点「编辑」切换 */
  startEditing?: boolean;
}

/** 单题的预览 + 内联编辑。 */
export function QuestionEditor({ question: q, onChange, startEditing = false }: Props) {
  const [editing, setEditing] = useState(startEditing);
  const set = (patch: Partial<Question>) => onChange({ ...q, ...patch });

  if (!editing) {
    return (
      <div className="q-view">
        <MathText className="q-stem" text={q.stem} />
        {q.options.length > 0 && (
          <ol className="q-options">
            {q.options.map((o) => (
              <li key={o.label}>
                <span className="q-opt-label">{o.label}.</span>
                <MathText as="span" text={o.text} />
              </li>
            ))}
          </ol>
        )}
        <div className="q-answer">
          <span className="q-k">答案</span>
          <MathText as="span" text={q.answer} />
        </div>
        <div className="q-expl">
          <span className="q-k">解析</span>
          <MathText text={q.explanation} />
        </div>
        <Checks checks={q.checks} />
        <button className="link-btn" onClick={() => setEditing(true)}>
          编辑本题
        </button>
      </div>
    );
  }

  return (
    <div className="q-edit">
      <label>
        <span>题干（公式用 $…$）</span>
        <textarea rows={4} value={q.stem} onChange={(e) => set({ stem: e.target.value })} />
      </label>
      {q.options.map((o, i) => (
        <label key={i} className="q-edit-opt">
          <span>{o.label}</span>
          <input
            value={o.text}
            onChange={(e) => set({ options: q.options.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })}
          />
        </label>
      ))}
      <label>
        <span>答案</span>
        <input value={q.answer} onChange={(e) => set({ answer: e.target.value })} />
      </label>
      <label>
        <span>解析</span>
        <textarea rows={4} value={q.explanation} onChange={(e) => set({ explanation: e.target.value })} />
      </label>
      <Checks checks={q.checks} />
      <button className="link-btn" onClick={() => setEditing(false)}>
        完成编辑
      </button>
    </div>
  );
}
