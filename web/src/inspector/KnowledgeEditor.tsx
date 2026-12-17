// 检查器里的知识点编辑：标签（点文字改名、✕ 删除）、添加（建议来自本板、其他白板与内置目录）、AI「补全知识点」。
import { useState } from 'react';
import { ComboInput } from '../ui/controls';
import { Icon } from '../ui/icons';
import { cleanKnowledgePoint, MAX_KP, normalizeKnowledgePoints } from '../ai/knowledge';
import { useKnowledgeSuggest } from '../ai/useKnowledgeSuggest';

interface Props {
  points: readonly string[];
  onChange: (next: string[]) => void;
  subject?: string;
  grade?: string;
  /** 「补全知识点」（AI）；不传 = 不显示 */
  onInfer?: () => void;
  inferBusy?: boolean;
  inferDisabled?: string;
  /** 「按这些知识点出题」 */
  onGenerate?: (points: string[]) => void;
  readOnly?: boolean;
}

export function KnowledgeEditor({ points, onChange, subject, grade, onInfer, inferBusy, inferDisabled, onGenerate, readOnly }: Props) {
  const [input, setInput] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const sugg = useKnowledgeSuggest(input, points, { subject, grade, limit: 10 });
  const full = points.length >= MAX_KP;
  const add = (v: string) => {
    const c = cleanKnowledgePoint(v);
    if (!c) return;
    onChange(normalizeKnowledgePoints([...points, c]));
    setInput('');
  };
  const rename = (i: number) => {
    const c = cleanKnowledgePoint(editText);
    setEditing(null);
    if (!c || c === points[i]) return;
    const next = [...points];
    next[i] = c;
    onChange(normalizeKnowledgePoints(next));
  };
  return (
    <div className="insp-sec kp-editor">
      <h4>
        知识点 <span className="muted small">{points.length ? `${points.length} / ${MAX_KP}` : '还没有'}</span>
        <span className="spacer" />
        {onGenerate && points.length > 0 && (
          <button className="link-btn" onClick={() => onGenerate([...points])} title="不需要板书原题：按这些知识点直接出新题">
            按这些知识点出题…
          </button>
        )}
      </h4>
      <div className="kp-edit-list" role="list">
        {points.map((p, i) =>
          editing === i ? (
            <input
              key={`e${i}`}
              className="ui-input kp-rename"
              autoFocus
              value={editText}
              maxLength={20}
              aria-label={`重命名知识点 ${p}`}
              onChange={(e) => setEditText(e.target.value)}
              onBlur={() => rename(i)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') rename(i);
                else if (e.key === 'Escape') {
                  e.stopPropagation();
                  setEditing(null);
                }
              }}
            />
          ) : (
            <span key={p} role="listitem" className="kp-chip kp-edit-chip">
              <button className="kp-chip-text" disabled={readOnly} title="点击改名" onClick={() => (setEditing(i), setEditText(p))}>
                {p}
              </button>
              {!readOnly && (
                <button className="kp-chip-x" aria-label={`删除知识点 ${p}`} title="删除" onClick={() => onChange(points.filter((_, j) => j !== i))}>
                  <Icon name="close" size={11} />
                </button>
              )}
            </span>
          ),
        )}
      </div>
      {!readOnly && (
        <div className="kp-add">
          <ComboInput
            value={input}
            onChange={setInput}
            onSubmit={add}
            suggestions={full ? [] : sugg}
            ariaLabel="添加知识点"
            placeholder={full ? `最多 ${MAX_KP} 个（先删一个再加）` : '添加知识点：输入或从建议里选，回车确认'}
            maxLength={20}
            size="sm"
          />
          {onInfer && (
            <button className="btn-ghost btn-sm" disabled={inferBusy || !!inferDisabled} title={inferDisabled ?? 'AI 根据题干推断本题考查的知识点（1–4 个），之后可以再改'} onClick={onInfer}>
              {inferBusy ? <span className="spinner" /> : <Icon name="spark" size={13} />} 补全知识点
            </button>
          )}
        </div>
      )}
    </div>
  );
}
